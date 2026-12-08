/* OpenLMS DocViewer: renders a document and the AI faculty's annotations. */

const config = JSON.parse(document.getElementById('dv-config').textContent)
const csrf = document.querySelector('meta[name="csrf-token"]')?.content || ''
const $ = id => document.getElementById(id)
const els = {
  doc: $('dv-doc'),
  side: $('dv-side'),
  list: $('dv-list'),
  filters: $('dv-filters'),
  count: $('dv-count'),
  page: $('dv-page'),
  total: $('dv-total'),
  zoom: $('dv-zoom'),
}
const state = {
  pdf: null,
  pdfjs: null,
  pages: [],
  baseWidth: 816,
  scale: 1,
  fit: true,
  current: 1,
  annotations: [],
  selected: null,
  filter: 'all',
}
const LABELS = {
  point: 'Comment',
  highlight: 'Highlight',
  strikeout: 'Strikeout',
  area: 'Area',
  freetext: 'Text',
}

// Tiny DOM builder: h('div', {class: 'x', onclick}, child, 'text')
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'style') {
      for (const [prop, val] of Object.entries(v)) {
        if (val != null) el.style.setProperty(prop.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`), val)
      }
    }
    else el.setAttribute(k, v === true ? '' : v)
  }
  el.append(...children.flat().filter(c => c != null && c !== false))
  return el
}

async function api(url, {method = 'GET', body} = {}) {
  const init = {
    method,
    credentials: 'same-origin',
    headers: {Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-Token': csrf},
  }
  if (body) init.body = JSON.stringify(body)
  const resp = await fetch(url, init)
  const data = await resp.json().catch(() => ({}))
  if (!resp.ok) throw new Error(data.error || `Request failed (${resp.status})`)
  return data
}

/* Theme: follow the Canvas page we are embedded in (brand color, Better Canvas dark mode). */
function syncTheme() {
  try {
    const root = getComputedStyle(window.parent.document.documentElement)
    const map = {
      '--dv-brand': ['--bclinks', '--ic-brand-primary'],
      '--dv-bg': ['--bcbackground-0'],
      '--dv-surface': ['--bcbackground-1'],
      '--dv-raised': ['--bcbackground-2'],
      '--dv-border': ['--bcborders'],
      '--dv-text': ['--bctext-0'],
      '--dv-muted': ['--bctext-2'],
    }
    for (const [ours, theirs] of Object.entries(map)) {
      const value = theirs.map(v => root.getPropertyValue(v).trim()).find(Boolean)
      if (value) document.documentElement.style.setProperty(ours, value)
    }
    if (root.getPropertyValue('--bcbackground-0').trim())
      document.documentElement.dataset.theme = 'dark'
  } catch {
    // cross-origin parent (e.g. the MCP simulator): keep Canvas defaults
  }
}

/* -------- Geometry -------- */

const pct = v => `${(v * 100).toFixed(3)}%`
const place = (el, r) =>
  Object.assign(el.style, {
    left: pct(r.x),
    top: pct(r.y),
    width: pct(r.width),
    height: pct(r.height),
  })

// Text and Office files have no fixed layout: find the quoted text in the rendered page.
function rectsForQuote(pageEl, quote) {
  const surface = pageEl.querySelector('.dv-surface')
  if (!surface || !quote) return []
  const chars = []
  const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT)
  let haystack = ''
  while (walker.nextNode()) {
    const node = walker.currentNode
    for (let i = 0; i < node.data.length; i++) {
      if (/\s/.test(node.data[i])) continue
      haystack += node.data[i].toLowerCase()
      chars.push([node, i])
    }
  }
  const needle = quote.replace(/\s+/g, '').toLowerCase()
  const at = haystack.indexOf(needle)
  if (!needle || at < 0) return []
  const range = document.createRange()
  range.setStart(...chars[at])
  const [endNode, endOffset] = chars[at + needle.length - 1]
  range.setEnd(endNode, endOffset + 1)
  const box = pageEl.getBoundingClientRect()
  return [...range.getClientRects()]
    .filter(r => r.width > 1)
    .map(r => ({
      x: (r.left - box.left) / box.width,
      y: (r.top - box.top) / box.height,
      width: r.width / box.width,
      height: r.height / box.height,
    }))
}

function shapeOf(ann, pageEl) {
  const g = ann.geometry || {}
  let rects = Array.isArray(g.rects) ? g.rects : g.width ? [g] : []
  let point = g.x != null && !g.width ? {x: g.x, y: g.y} : null
  if (!rects.length && !point && g.selectedText) {
    rects = rectsForQuote(pageEl, g.selectedText)
    if (!rects.length) return null
    const first = rects[0]
    if (ann.annotation_type === 'point')
      point = {x: first.x + first.width + 0.01, y: first.y + first.height / 2}
    if (ann.annotation_type === 'freetext') point = {x: first.x, y: Math.max(0, first.y - 0.03)}
    if (ann.annotation_type === 'area') {
      const x = Math.min(...rects.map(r => r.x)),
        y = Math.min(...rects.map(r => r.y))
      rects = [
        {
          x: x - 0.01,
          y: y - 0.006,
          width: Math.max(...rects.map(r => r.x + r.width)) - x + 0.02,
          height: Math.max(...rects.map(r => r.y + r.height)) - y + 0.012,
        },
      ]
    }
  }
  return {rects, point}
}

/* -------- Annotations on pages -------- */

const topLevel = () => state.annotations.filter(a => a.annotation_type !== 'comment_reply')
const numberOf = id => topLevel().findIndex(a => a.id === id) + 1

function drawMarks(pageIndex) {
  const page = state.pages[pageIndex]
  if (!page) return
  const layer = page.el.querySelector('.dv-marks')
  layer.replaceChildren()
  for (const ann of topLevel().filter(a => a.page === pageIndex)) {
    const shape = shapeOf(ann, page.el)
    if (!shape) continue
    const color = ann.color || 'var(--dv-brand)'
    const cls = `dv-mark dv-${ann.annotation_type}${ann.id === state.selected ? ' is-selected' : ''}`
    const select = e => {
      e.stopPropagation()
      select_(ann.id, {scrollList: true})
    }
    const num = numberOf(ann.id)
    const title = ann.contents || LABELS[ann.annotation_type]

    if (ann.annotation_type === 'point' && shape.point) {
      layer.append(
        h(
          'button',
          {
            class: cls,
            title,
            'aria-label': `Comment ${num}`,
            style: {left: pct(shape.point.x), top: pct(shape.point.y), background: color},
            onclick: select,
          },
          String(num),
        ),
      )
    } else if (ann.annotation_type === 'freetext' && shape.point) {
      layer.append(
        h(
          'div',
          {
            class: cls,
            style: {left: pct(shape.point.x), top: pct(shape.point.y), color, borderColor: color},
            onclick: select,
          },
          ann.contents,
        ),
      )
    } else {
      shape.rects.forEach(r => {
        const el = h('div', {class: cls, title, style: {'--c': color}, onclick: select})
        place(el, r)
        layer.append(el)
      })
      const first = shape.rects[0]
      if (first)
        layer.append(
          h(
            'button',
            {
              class: 'dv-pin',
              'aria-label': `Feedback ${num}`,
              style: {
                left: pct(Math.min(first.x + first.width, 0.985)),
                top: pct(first.y),
                background: color,
              },
              onclick: select,
            },
            String(num),
          ),
        )
    }
  }
}

const drawAllMarks = () => state.pages.forEach((_, i) => drawMarks(i))

/* -------- Feedback sidebar -------- */

function initials(name) {
  return (name || '?')
    .split(/\s+/)
    .map(w => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
}

function when(iso) {
  return iso
    ? new Date(iso).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : ''
}

function header(ann) {
  return h(
    'div',
    {class: 'dv-who'},
    h('span', {class: 'dv-avatar', 'aria-hidden': 'true'}, initials(ann.author_name)),
    h('span', {class: 'dv-author'}, ann.author_name),
    h('time', {datetime: ann.created_at}, when(ann.created_at)),
    config.canReply && ann.can_delete && ann.annotation_type === 'comment_reply'
      ? h('button', {class: 'dv-link', onclick: () => removeReply(ann.id)}, 'Delete')
      : null,
  )
}

function renderList() {
  if (!els.list) return
  const all = topLevel()
  const categories = [...new Set(all.map(a => a.geometry?.category).filter(Boolean))]
  if (!categories.includes(state.filter)) state.filter = 'all'
  if (els.count) els.count.textContent = String(all.length)
  els.filters.replaceChildren(
    ...(categories.length > 1 ? ['all', ...categories] : []).map(cat =>
      h(
        'button',
        {
          class: `dv-filter${state.filter === cat ? ' on' : ''}`,
          'aria-pressed': String(state.filter === cat),
          onclick: () => {
            state.filter = cat
            renderList()
          },
        },
        cat === 'all' ? `All ${all.length}` : cat,
      ),
    ),
  )

  const shown =
    state.filter === 'all' ? all : all.filter(a => a.geometry?.category === state.filter)
  if (!shown.length) {
    els.list.replaceChildren(
      h(
        'p',
        {class: 'dv-empty'},
        'No feedback on this document yet. Comments from your AI faculty will show up here.',
      ),
    )
    fitPanel()
    return
  }
  els.list.replaceChildren(
    ...shown.map(ann => {
      const g = ann.geometry || {}
      const replies = state.annotations.filter(r => r.parent_id === ann.id)
      const color = ann.color || 'var(--dv-brand)'
      return h(
        'article',
        {
          class: `dv-card${ann.id === state.selected ? ' is-selected' : ''}`,
          'data-id': ann.id,
          style: {'--c': color},
          onclick: () => select_(ann.id, {scrollPage: true}),
        },
        h(
          'div',
          {class: 'dv-card-top'},
          h('span', {class: 'dv-num', style: {background: color}}, String(numberOf(ann.id))),
          h(
            'span',
            {class: 'dv-kind'},
            `${LABELS[ann.annotation_type] || ann.annotation_type} · Page ${ann.page + 1}`,
          ),
          g.category ? h('span', {class: `dv-pill dv-cat-${g.category}`}, g.category) : null,
        ),
        header(ann),
        g.rubric_criterion
          ? h('div', {class: 'dv-rubric'}, 'Rubric: ', h('strong', {}, g.rubric_criterion))
          : null,
        g.selectedText && ann.annotation_type !== 'freetext'
          ? h('blockquote', {}, g.selectedText)
          : null,
        ann.contents ? h('p', {class: 'dv-text'}, ann.contents) : null,
        replies.length || config.canReply
          ? h(
              'div',
              {class: 'dv-thread'},
              replies.map(r =>
                h('div', {class: 'dv-reply'}, header(r), h('p', {class: 'dv-text'}, r.contents)),
              ),
              config.canReply
                ? h(
                    'form',
                    {
                      class: 'dv-reply-form',
                      onclick: e => e.stopPropagation(),
                      onsubmit: e => reply(e, ann.id),
                    },
                    h('input', {
                      name: 'reply',
                      placeholder: 'Reply',
                      'aria-label': `Reply to comment ${numberOf(ann.id)}`,
                      autocomplete: 'off',
                    }),
                    h('button', {class: 'dv-btn', type: 'submit'}, 'Reply'),
                  )
                : null,
            )
          : null,
      )
    }),
  )
  fitPanel()
}

// Scroll only `box`, never the Canvas page around the iframe.
function reveal(box, el, offset = 0) {
  if (!box || !el) return
  const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top
  box.scrollTo({top: box.scrollTop + top - offset, behavior: 'smooth'})
}

function select_(id, {scrollPage = false, scrollList = false} = {}, fromPartner = false) {
  state.selected = id
  drawAllMarks()
  renderList()
  const ann = state.annotations.find(a => a.id === id)
  if (ann && scrollPage && state.pages[ann.page]) {
    const page = state.pages[ann.page].el
    const mark = page.querySelector('.dv-marks .is-selected')
    reveal(els.doc, mark || page, mark ? els.doc.clientHeight / 3 : 16)
  }
  if (scrollList) {
    toggleSidebar(true)
    reveal(els.list, els.list?.querySelector(`[data-id="${id}"]`), 12)
  }
  if (!fromPartner) for (const p of partners()) p.select(id, {scrollPage, scrollList})
}

/* -------- Split layout: document in the preview, feedback in Canvas's comment column -------- */

// The other viewer frames on this page showing the same session (same token path).
function partners() {
  const found = []
  const walk = win => {
    for (let i = 0; i < win.frames.length; i++) {
      try {
        const dv = win.frames[i].openlmsDocviewer
        if (win.frames[i] !== window && dv?.path === location.pathname) found.push(dv)
        walk(win.frames[i])
      } catch {
        // cross-origin frame
      }
    }
  }
  try {
    walk(window.top)
  } catch {
    // no reachable top window
  }
  return found
}

// An inline submission preview hands its feedback list to the comment column when Canvas offers one.
function mountExternalPanel() {
  try {
    if (!config.annotationsUrl || window.frameElement?.dataset.openlmsFeedback !== 'comments') return
    const slot = window.top.document.querySelector('[data-openlms-feedback-slot]')
    if (!slot) return
    const frame = slot.ownerDocument.createElement('iframe')
    Object.assign(frame, {src: `${location.pathname}?layout=panel`, title: 'Document feedback'})
    frame.setAttribute('style', 'display:block;width:100%;height:120px;border:0;background:transparent')
    slot.replaceChildren(frame)
    els.side?.remove()
    els.side = els.list = els.filters = null
    document.querySelector('[data-act="sidebar"]')?.remove()
  } catch {
    // cross-origin embed (e.g. the MCP simulator): keep the built-in sidebar
  }
}

// The panel frame grows with its cards, up to most of the window, then scrolls.
function fitPanel() {
  if (config.layout !== 'panel' || !window.frameElement || !els.side) return
  const head = els.side.querySelector('.dv-side-head').offsetHeight
  const max = Math.max(320, window.top.innerHeight * 0.75)
  window.frameElement.style.height = `${Math.min(max, head + els.list.scrollHeight + 2)}px`
}

async function loadAnnotations() {
  if (!config.annotationsUrl) return
  try {
    const {annotations} = await api(config.annotationsUrl)
    const changed =
      !state.loaded || JSON.stringify(annotations) !== JSON.stringify(state.annotations)
    state.loaded = true
    state.annotations = annotations
    if (changed) {
      drawAllMarks()
      renderList()
    }
  } catch (err) {
    console.warn('[docviewer] annotations', err)
  }
}

async function reply(event, parentId) {
  event.preventDefault()
  const input = event.target.elements.reply
  const contents = input.value.trim()
  if (!contents) return
  input.disabled = true
  try {
    const {annotation} = await api(config.annotationsUrl, {
      method: 'POST',
      body: {parent_id: parentId, contents},
    })
    state.annotations.push(annotation)
    renderList()
  } catch (err) {
    alert(err.message)
  } finally {
    input.disabled = false
  }
}

async function removeReply(id) {
  await api(`${config.annotationsUrl}/${id}`, {method: 'DELETE'})
  state.annotations = state.annotations.filter(a => a.id !== id)
  renderList()
}

/* -------- Document rendering -------- */

function pageShell(index, width, height) {
  const el = h(
    'div',
    {
      class: 'dv-page',
      'data-index': index,
      style: {width: `${width}px`, height: height ? `${height}px` : null},
    },
    h('div', {class: 'dv-marks'}),
  )
  el.addEventListener('click', () => {
    if (state.selected) select_(null)
    if (narrow()) toggleSidebar(false)
  })
  return el
}

async function renderPdfPage(page) {
  if (page.rendered) return
  page.rendered = true
  const pdfPage = await state.pdf.getPage(page.index + 1)
  const viewport = pdfPage.getViewport({scale: state.scale})
  const dpr = window.devicePixelRatio || 1
  const canvas = h('canvas', {
    width: Math.floor(viewport.width * dpr),
    height: Math.floor(viewport.height * dpr),
    'aria-hidden': 'true',
  })
  const ctx = canvas.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  await pdfPage.render({canvasContext: ctx, viewport}).promise
  page.el.querySelector('canvas')?.remove()
  page.el.prepend(canvas)
}

let lazy, tracker
function layoutPdf() {
  lazy?.disconnect()
  tracker?.disconnect()
  lazy = new IntersectionObserver(
    entries =>
      entries.forEach(e => e.isIntersecting && renderPdfPage(state.pages[e.target.dataset.index])),
    {root: els.doc, rootMargin: '800px 0px'},
  )
  tracker = new IntersectionObserver(
    entries => {
      const best = entries
        .filter(e => e.isIntersecting)
        .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0]
      if (best) setCurrent(Number(best.target.dataset.index) + 1)
    },
    {root: els.doc, threshold: [0.3, 0.6]},
  )
  els.doc.replaceChildren(
    ...state.pages.map(page => {
      page.rendered = false
      page.el = pageShell(page.index, page.width * state.scale, page.height * state.scale)
      lazy.observe(page.el)
      tracker.observe(page.el)
      return page.el
    }),
  )
  drawAllMarks()
}

/* Converted Office HTML lands on the Canvas origin, so keep only inert markup. */
function safeHtml(html) {
  const body = new DOMParser().parseFromString(html, 'text/html').body
  for (const el of body.querySelectorAll('script, iframe, object, embed, link, meta, base, form')) el.remove()
  for (const el of body.querySelectorAll('*')) {
    for (const {name, value} of Array.from(el.attributes)) {
      if (name.startsWith('on') || /^\s*javascript:/i.test(value)) el.removeAttribute(name)
    }
  }
  return [...body.childNodes]
}

async function renderText() {
  const resp = await fetch(config.contentUrl, {credentials: 'same-origin'})
  const body = await resp.text()
  const el = pageShell(0, state.baseWidth * state.scale)
  const surface = h('div', {
    class: config.renderer === 'office_html' ? 'dv-surface dv-office' : 'dv-surface dv-plain',
    style: {fontSize: `${14 * state.scale}px`},
  })
  if (config.renderer === 'office_html') surface.append(...safeHtml(body))
  else surface.textContent = body
  el.prepend(surface)
  state.pages = [{index: 0, el}]
  els.doc.replaceChildren(el)
  drawMarks(0)
}

function renderImage() {
  const img = h('img', {src: config.contentUrl, alt: config.name})
  img.onload = () => {
    state.baseWidth = img.naturalWidth || 800
    applyFit()
    const el = pageShell(0, state.baseWidth * state.scale)
    el.prepend(img)
    state.pages = [{index: 0, el}]
    els.doc.replaceChildren(el)
    drawMarks(0)
  }
}

function applyFit() {
  if (!state.fit) return
  const room = els.doc.clientWidth - 48
  state.scale = Math.max(0.5, Math.min(1.6, room / state.baseWidth))
  els.zoom.textContent = `${Math.round(state.scale * 100)}%`
}

async function render() {
  applyFit()
  els.zoom.textContent = `${Math.round(state.scale * 100)}%`
  if (config.renderer === 'pdf') layoutPdf()
  else if (config.renderer === 'text' || config.renderer === 'office_html') await renderText()
  else if (config.renderer === 'image') renderImage()
}

async function openDocument() {
  if (config.renderer === 'pdf') {
    state.pdfjs = await import(config.pdfjsUrl)
    state.pdfjs.GlobalWorkerOptions.workerSrc = config.pdfjsWorkerUrl
    state.pdf = await state.pdfjs.getDocument({url: config.contentUrl, withCredentials: true})
      .promise
    state.pages = await Promise.all(
      Array.from({length: state.pdf.numPages}, async (_, index) => {
        const vp = (await state.pdf.getPage(index + 1)).getViewport({scale: 1})
        return {index, width: vp.width, height: vp.height}
      }),
    )
    state.baseWidth = Math.max(...state.pages.map(p => p.width))
  } else if (!['image', 'text', 'office_html'].includes(config.renderer)) {
    els.doc.replaceChildren(
      h(
        'div',
        {class: 'dv-status'},
        h('h2', {}, 'No preview for this file type'),
        h('p', {}, config.name),
        h('a', {class: 'dv-btn dv-primary', href: config.downloadUrl}, 'Download'),
      ),
    )
    return
  }
  els.total.textContent = `/ ${Math.max(state.pages.length, 1)}`
  await render()
}

/* -------- Controls -------- */

function setCurrent(n) {
  state.current = n
  els.page.value = String(n)
}

function goTo(n) {
  const page = state.pages[Math.max(1, Math.min(state.pages.length, n)) - 1]
  reveal(els.doc, page?.el, 16)
}

function zoom(delta) {
  state.fit = delta === 0
  if (delta) state.scale = Math.max(0.5, Math.min(3, +(state.scale + delta).toFixed(2)))
  render()
}

function toggleSidebar(force) {
  if (!els.side) return
  const open = force ?? els.side.hidden
  els.side.hidden = !open
  document.querySelector('[data-act="sidebar"]')?.setAttribute('aria-pressed', String(open))
  document.querySelector('[data-act="sidebar"]')?.classList.toggle('on', open)
  if (state.fit && !narrow() && els.doc) render()
}

const actions = {
  prev: () => goTo(state.current - 1),
  next: () => goTo(state.current + 1),
  'zoom-in': () => zoom(0.15),
  'zoom-out': () => zoom(-0.15),
  fit: () => zoom(0),
  sidebar: () => toggleSidebar(),
  fullscreen: () =>
    (document.fullscreenElement
      ? document.exitFullscreen()
      : document.documentElement.requestFullscreen?.()
    )?.catch?.(() => {}),
}
document
  .querySelectorAll('[data-act]')
  .forEach(btn => btn.addEventListener('click', () => actions[btn.dataset.act]()))
els.page?.addEventListener('change', () => goTo(parseInt(els.page.value, 10) || 1))

let resizeTimer
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer)
  resizeTimer = setTimeout(() => (els.doc ? state.fit && render() : fitPanel()), 150)
})
// Agents annotate out of band: pick up new feedback while the learner is reading.
document.addEventListener(
  'visibilitychange',
  () => document.visibilityState === 'visible' && loadAnnotations(),
)
setInterval(() => document.visibilityState === 'visible' && loadAnnotations(), 20000)
window.addEventListener('message', e => {
  if (e.origin === window.location.origin && e.data?.type === 'openlms:reload_annotations')
    loadAnnotations()
})

window.openlmsDocviewer = {
  path: location.pathname,
  select: (id, opts) => select_(id, opts, true),
}
syncTheme()
const narrow = () => window.innerWidth <= 900
if (config.layout === 'panel') {
  await loadAnnotations()
  document.fonts?.ready.then(fitPanel)
} else {
  mountExternalPanel()
  if (els.side && narrow()) toggleSidebar(false)
  await openViewer()
  await loadAnnotations()
}

async function openViewer() {
  try {
    await openDocument()
  } catch (err) {
    console.error('[docviewer]', err)
    els.doc.replaceChildren(
      h(
        'div',
        {class: 'dv-status'},
        h('h2', {}, 'This document could not be displayed'),
        h('p', {}, err.message),
        h('a', {class: 'dv-btn dv-primary', href: config.downloadUrl}, 'Download'),
      ),
    )
  }
}
