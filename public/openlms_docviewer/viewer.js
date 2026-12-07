/* OpenLMS Local Inline Document Viewer & Interactive Annotation Engine */

const TOOL_DEFAULTS = {
  point: '#E11D48',
  highlight: '#FACC15',
  freetext: '#2563EB',
  strikeout: '#E11D48',
  ink: '#E11D48',
  area: '#16A34A',
};

const TOOL_LABELS = {
  point: 'Point',
  highlight: 'Highlight',
  freetext: 'Free Text',
  strikeout: 'Strikeout',
  ink: 'Draw',
  area: 'Area',
};

const config = JSON.parse(document.getElementById('openlms-docviewer-config').textContent);
const csrfToken = document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';

const state = {
  pdfDoc: null,
  numPages: 1,
  currentPage: 1,
  scale: 1.25,
  rotation: 0,
  tool: 'select',
  color: '#FACC15',
  annotations: [],
  selectedId: null,
  editingId: null,
  categoryFilter: 'all',
  sidebarOpen: true,
  pageEls: new Map(),
};

const els = {
  viewport: document.getElementById('dv-viewport'),
  sidebar: document.getElementById('dv-sidebar'),
  sidebarBody: document.getElementById('dv-sidebar-body'),
  sidebarCount: document.getElementById('dv-sidebar-count'),
  categoryFilters: document.getElementById('dv-category-filters'),
  refreshAnnotationsBtn: document.getElementById('dv-refresh-annotations'),
  pageInput: document.getElementById('dv-page-input'),
  pageTotal: document.getElementById('dv-page-total'),
  prevPage: document.getElementById('dv-prev-page'),
  nextPage: document.getElementById('dv-next-page'),
  zoomOut: document.getElementById('dv-zoom-out'),
  zoomIn: document.getElementById('dv-zoom-in'),
  zoomLabel: document.getElementById('dv-zoom-label'),
  rotateBtn: document.getElementById('dv-rotate'),
  toggleSidebarBtn: document.getElementById('dv-toggle-sidebar'),
  fullscreenBtn: document.getElementById('dv-fullscreen'),
  downloadBtn: document.getElementById('dv-download'),
  toast: document.getElementById('dv-toast'),
};

function showToast(message) {
  if (!els.toast) return;
  els.toast.textContent = message;
  els.toast.classList.add('visible');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => els.toast.classList.remove('visible'), 2400);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTime(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
}

async function apiRequest(url, options = {}) {
  const headers = {
    'Accept': 'application/json',
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
    ...options.headers,
  };
  const resp = await fetch(url, { credentials: 'same-origin', ...options, headers });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `Request failed (${resp.status})`);
  }
  return data;
}

/* -------------------- Toolbar & Tool State -------------------- */

function setTool(tool) {
  state.tool = tool;
  if (TOOL_DEFAULTS[tool]) {
    setColor(TOOL_DEFAULTS[tool], false);
  }
  document.querySelectorAll('[data-tool]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tool === tool);
  });
  state.pageEls.forEach(pageEl => {
    pageEl.className = `dv-page tool-${tool}`;
  });
}

function setColor(hex, recolorSelected = true) {
  state.color = hex;
  document.querySelectorAll('.dv-color-swatch').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.color.toLowerCase() === hex.toLowerCase());
  });
  if (recolorSelected && state.selectedId) {
    const ann = state.annotations.find(a => a.id === state.selectedId);
    if (ann && ann.can_edit && ann.annotation_type !== 'comment_reply') {
      updateAnnotation(ann.id, { color: hex });
    }
  }
}

function updateNavUI() {
  els.pageInput.value = String(state.currentPage);
  els.pageTotal.textContent = `/ ${state.numPages}`;
  els.prevPage.disabled = state.currentPage <= 1;
  els.nextPage.disabled = state.currentPage >= state.numPages;
  els.zoomLabel.textContent = `${Math.round(state.scale * 100)}%`;
}

function scrollToPage(pageNum) {
  const clamped = Math.max(1, Math.min(state.numPages, pageNum));
  state.currentPage = clamped;
  updateNavUI();
  const pageEl = state.pageEls.get(clamped - 1);
  if (pageEl) {
    pageEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

/* -------------------- Annotations CRUD -------------------- */

async function loadAnnotations() {
  if (!config.enableAnnotations) {
    state.annotations = [];
    renderAllAnnotationLayers();
    renderSidebar();
    return;
  }
  try {
    const data = await apiRequest(config.annotationsUrl);
    state.annotations = data.annotations || [];
    renderAllAnnotationLayers();
    renderSidebar();
  } catch (err) {
    console.error(err);
    showToast('Failed to load annotations');
  }
}

async function createAnnotation(payload, { openEditor = false } = {}) {
  try {
    const data = await apiRequest(config.annotationsUrl, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const ann = data.annotation;
    state.annotations.push(ann);
    if (ann.annotation_type !== 'comment_reply') {
      state.selectedId = ann.id;
      if (openEditor) {
        state.editingId = ann.id;
        ensureSidebarOpen();
      }
    }
    renderPageAnnotations(ann.page);
    renderSidebar();
    if (openEditor) {
      focusSidebarCard(ann.id);
    }
    return ann;
  } catch (err) {
    showToast(err.message || 'Could not save annotation');
    return null;
  }
}

async function updateAnnotation(id, attrs) {
  try {
    const data = await apiRequest(`${config.annotationsUrl}/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(attrs),
    });
    const updated = data.annotation;
    const idx = state.annotations.findIndex(a => a.id === id);
    if (idx >= 0) state.annotations[idx] = updated;
    if (state.editingId === id) state.editingId = null;
    renderPageAnnotations(updated.page);
    renderSidebar();
    return updated;
  } catch (err) {
    showToast(err.message || 'Could not update annotation');
    return null;
  }
}

async function deleteAnnotation(id) {
  try {
    const target = state.annotations.find(a => a.id === id);
    await apiRequest(`${config.annotationsUrl}/${id}`, { method: 'DELETE' });
    state.annotations = state.annotations.filter(a => a.id !== id && a.parent_id !== id);
    if (state.selectedId === id) state.selectedId = null;
    if (state.editingId === id) state.editingId = null;
    if (target) renderPageAnnotations(target.page);
    renderSidebar();
  } catch (err) {
    showToast(err.message || 'Could not delete annotation');
  }
}

function selectAnnotation(id, { scrollPage = false, scrollSidebar = true } = {}) {
  state.selectedId = id;
  const ann = state.annotations.find(a => a.id === id);
  renderAllAnnotationLayers();
  renderSidebar();
  if (ann && scrollPage) {
    scrollToPage(ann.page + 1);
  }
  if (ann && scrollSidebar) {
    ensureSidebarOpen();
    focusSidebarCard(id);
  }
}

function ensureSidebarOpen() {
  if (!state.sidebarOpen) {
    state.sidebarOpen = true;
    els.sidebar.classList.remove('collapsed');
    els.toggleSidebarBtn?.classList.add('active');
  }
}

function focusSidebarCard(id) {
  const card = els.sidebarBody.querySelector(`[data-card-id="${id}"]`);
  if (card) {
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    const textarea = card.querySelector('textarea');
    if (textarea) textarea.focus();
  }
}

function toDisplayPoint(pt, rotation = state.rotation) {
  const x = pt?.x || 0;
  const y = pt?.y || 0;
  switch (((rotation % 360) + 360) % 360) {
    case 90:
      return { x: 1 - y, y: x };
    case 180:
      return { x: 1 - x, y: 1 - y };
    case 270:
      return { x: y, y: 1 - x };
    default:
      return { x, y };
  }
}

function toCanonicalPoint(pt, rotation = state.rotation) {
  return toDisplayPoint(pt, (360 - (rotation % 360)) % 360);
}

function toDisplayRect(r, rotation = state.rotation) {
  const p1 = toDisplayPoint({ x: r?.x || 0, y: r?.y || 0 }, rotation);
  const p2 = toDisplayPoint(
    { x: (r?.x || 0) + (r?.width || 0), y: (r?.y || 0) + (r?.height || 0) },
    rotation,
  );
  const x = Math.min(p1.x, p2.x);
  const y = Math.min(p1.y, p2.y);
  return { x, y, width: Math.abs(p2.x - p1.x), height: Math.abs(p2.y - p1.y) };
}

function toCanonicalRect(r, rotation = state.rotation) {
  return toDisplayRect(r, (360 - (rotation % 360)) % 360);
}

/* -------------------- Rendering Annotations on Pages -------------------- */

function renderAllAnnotationLayers() {
  state.pageEls.forEach((_el, pageIndex) => renderPageAnnotations(pageIndex));
}

function renderPageAnnotations(pageIndex) {
  const pageEl = state.pageEls.get(pageIndex);
  if (!pageEl) return;
  const layer = pageEl.querySelector('.dv-annotation-layer');
  if (!layer) return;

  layer.innerHTML = '';

  const pageAnnotations = state.annotations.filter(
    a => a.page === pageIndex && a.annotation_type !== 'comment_reply',
  );

  // SVG container for ink strokes
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'dv-ink-svg');
  svg.setAttribute('viewBox', '0 0 1000 1000');
  svg.setAttribute('preserveAspectRatio', 'none');
  layer.appendChild(svg);

  for (const ann of pageAnnotations) {
    const color = ann.color || TOOL_DEFAULTS[ann.annotation_type] || '#E11D48';
    const selected = ann.id === state.selectedId;
    const g = ann.geometry || {};

    if (ann.annotation_type === 'point') {
      const pt = toDisplayPoint(g);
      const pin = document.createElement('div');
      pin.className = `dv-ann-point${selected ? ' selected' : ''}`;
      pin.style.left = `${pt.x * 100}%`;
      pin.style.top = `${pt.y * 100}%`;
      pin.title = ann.contents || `${ann.author_name} (Point)`;
      pin.innerHTML = `
        <svg viewBox="0 0 24 24">
          <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z"
                fill="${escapeHtml(color)}" stroke="#ffffff" stroke-width="1.5"/>
          <circle cx="12" cy="9" r="2.8" fill="#ffffff"/>
        </svg>
      `;
      pin.addEventListener('click', e => {
        e.stopPropagation();
        selectAnnotation(ann.id);
      });
      layer.appendChild(pin);
    } else if (ann.annotation_type === 'highlight' || ann.annotation_type === 'strikeout') {
      const rects = Array.isArray(g.rects) ? g.rects : [];
      rects.forEach(rawRect => {
        const r = toDisplayRect(rawRect);
        const box = document.createElement('div');
        box.className =
          ann.annotation_type === 'highlight'
            ? `dv-ann-highlight-rect${selected ? ' selected' : ''}`
            : `dv-ann-strikeout-rect${selected ? ' selected' : ''}`;
        box.style.left = `${r.x * 100}%`;
        box.style.top = `${r.y * 100}%`;
        box.style.width = `${r.width * 100}%`;
        box.style.height = `${r.height * 100}%`;
        if (ann.annotation_type === 'highlight') {
          box.style.backgroundColor = color;
        } else {
          box.style.color = color;
        }
        box.title = ann.contents || g.selectedText || TOOL_LABELS[ann.annotation_type];
        box.addEventListener('click', e => {
          e.stopPropagation();
          selectAnnotation(ann.id);
        });
        layer.appendChild(box);
      });
    } else if (ann.annotation_type === 'area') {
      const r = toDisplayRect(g);
      const box = document.createElement('div');
      box.className = `dv-ann-area${selected ? ' selected' : ''}`;
      box.style.left = `${r.x * 100}%`;
      box.style.top = `${r.y * 100}%`;
      box.style.width = `${r.width * 100}%`;
      box.style.height = `${r.height * 100}%`;
      box.style.borderColor = color;
      box.title = ann.contents || `${ann.author_name} (Area)`;
      box.addEventListener('click', e => {
        e.stopPropagation();
        selectAnnotation(ann.id);
      });
      layer.appendChild(box);
    } else if (ann.annotation_type === 'freetext') {
      const pt = toDisplayPoint(g);
      const el = document.createElement('div');
      el.className = `dv-ann-freetext${selected ? ' selected' : ''}`;
      el.style.left = `${pt.x * 100}%`;
      el.style.top = `${pt.y * 100}%`;
      el.style.color = color;
      el.textContent = ann.contents || '(Empty text)';
      el.addEventListener('click', e => {
        e.stopPropagation();
        selectAnnotation(ann.id);
      });
      el.addEventListener('dblclick', e => {
        e.stopPropagation();
        if (ann.can_edit && config.canAnnotate) {
          state.selectedId = ann.id;
          state.editingId = ann.id;
          ensureSidebarOpen();
          renderSidebar();
          focusSidebarCard(ann.id);
        }
      });
      layer.appendChild(el);
    } else if (ann.annotation_type === 'ink') {
      const strokes = Array.isArray(g.strokes) ? g.strokes : [];
      strokes.forEach(points => {
        if (!Array.isArray(points) || points.length < 2) return;
        const d = points
          .map((rawPt, i) => {
            const pt = toDisplayPoint(rawPt);
            return `${i === 0 ? 'M' : 'L'} ${(pt.x * 1000).toFixed(1)} ${(pt.y * 1000).toFixed(1)}`;
          })
          .join(' ');
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', d);
        path.setAttribute('stroke', color);
        path.setAttribute('stroke-width', String((g.strokeWidth || 0.003) * 1000));
        path.setAttribute('class', `dv-ink-path${selected ? ' selected' : ''}`);
        path.addEventListener('click', e => {
          e.stopPropagation();
          selectAnnotation(ann.id);
        });
        svg.appendChild(path);
      });
    }
  }
}

/* -------------------- Comments Sidebar -------------------- */

function renderSidebar() {
  const allTopLevel = state.annotations.filter(a => a.annotation_type !== 'comment_reply');
  const categoriesPresent = Array.from(
    new Set(allTopLevel.map(a => a.geometry?.category).filter(Boolean)),
  );
  if (state.categoryFilter !== 'all' && !categoriesPresent.includes(state.categoryFilter)) {
    state.categoryFilter = 'all';
  }

  if (els.categoryFilters) {
    if (categoriesPresent.length > 0) {
      els.categoryFilters.innerHTML = ['all', ...categoriesPresent]
        .map(
          cat =>
            `<button type="button" class="dv-filter-chip${state.categoryFilter === cat ? ' active' : ''}" data-filter-cat="${escapeHtml(cat)}">${escapeHtml(cat)}</button>`,
        )
        .join('');
      els.categoryFilters.querySelectorAll('[data-filter-cat]').forEach(btn => {
        btn.addEventListener('click', () => {
          state.categoryFilter = btn.dataset.filterCat;
          renderSidebar();
        });
      });
    } else {
      els.categoryFilters.innerHTML = '';
    }
  }

  const topLevel =
    state.categoryFilter === 'all'
      ? allTopLevel
      : allTopLevel.filter(a => a.geometry?.category === state.categoryFilter);

  const repliesByParent = new Map();
  state.annotations
    .filter(a => a.annotation_type === 'comment_reply')
    .forEach(r => {
      if (!repliesByParent.has(r.parent_id)) repliesByParent.set(r.parent_id, []);
      repliesByParent.get(r.parent_id).push(r);
    });

  if (els.sidebarCount) {
    els.sidebarCount.textContent = String(allTopLevel.length);
  }

  if (topLevel.length === 0) {
    els.sidebarBody.innerHTML = config.canAnnotate
      ? `<div class="dv-empty-state">No annotations yet.<br/>AI Faculty annotations posted via MCP appear here live, or use the toolbar above to annotate.</div>`
      : `<div class="dv-empty-state">No AI Faculty annotations on this document yet.</div>`;
    return;
  }

  els.sidebarBody.innerHTML = '';

  topLevel.forEach(ann => {
    const color = ann.color || TOOL_DEFAULTS[ann.annotation_type] || '#0374b5';
    const isSelected = ann.id === state.selectedId;
    const isEditing = ann.id === state.editingId;
    const replies = repliesByParent.get(ann.id) || [];

    const card = document.createElement('div');
    card.className = `dv-card${isSelected ? ' selected' : ''}`;
    card.style.borderLeftColor = color;
    card.dataset.cardId = String(ann.id);
    card.addEventListener('click', () => {
      if (state.selectedId !== ann.id) {
        selectAnnotation(ann.id, { scrollPage: true, scrollSidebar: false });
      }
    });

    const quote = ann.geometry?.selectedText;
    const category = ann.geometry?.category;
    const rubricCriterion = ann.geometry?.rubric_criterion;
    const catColor = (config.categoryColors && category && config.categoryColors[category]) || color;
    const canReply = config.canReply !== undefined ? config.canReply : config.canAnnotate;
    const actionsHtml =
      config.canAnnotate && (ann.can_edit || ann.can_delete)
        ? `<div class="dv-card-actions">
             ${ann.can_edit ? `<button type="button" class="dv-icon-btn" data-action="edit" title="Edit">Edit</button>` : ''}
             ${ann.can_delete ? `<button type="button" class="dv-icon-btn danger" data-action="delete" title="Delete">Delete</button>` : ''}
           </div>`
        : '';

    let bodyHtml = '';
    if (isEditing) {
      bodyHtml = `
        <textarea class="dv-card-textarea" placeholder="Add a comment...">${escapeHtml(ann.contents)}</textarea>
        <div class="dv-card-footer">
          <button type="button" class="dv-btn-sm" data-action="cancel-edit">Cancel</button>
          <button type="button" class="dv-btn-sm primary" data-action="save-edit">Save</button>
        </div>
      `;
    } else if (ann.contents) {
      bodyHtml = `<div class="dv-card-body">${escapeHtml(ann.contents)}</div>`;
    } else if (config.canAnnotate && ann.can_edit) {
      bodyHtml = `<div class="dv-card-body" style="color:var(--dv-muted);font-style:italic;">Click Edit to add a comment...</div>`;
    }

    const repliesHtml = replies
      .map(
        r => `
        <div class="dv-reply">
          <div class="dv-card-header">
            <span class="dv-card-author">${escapeHtml(r.author_name)}</span>
            <div class="dv-card-meta">
              <span>${escapeHtml(formatTime(r.created_at))}</span>
              ${canReply && r.can_delete ? `<button type="button" class="dv-icon-btn danger" data-reply-delete="${r.id}">×</button>` : ''}
            </div>
          </div>
          <div class="dv-card-body">${escapeHtml(r.contents)}</div>
        </div>
      `,
      )
      .join('');

    const replyFormHtml = canReply
      ? `<form class="dv-reply-form" data-reply-form="${ann.id}">
           <input type="text" class="dv-reply-input" placeholder="Reply to thread..." />
           <button type="submit" class="dv-btn-sm primary">Reply</button>
         </form>`
      : '';

    card.innerHTML = `
      <div class="dv-card-header">
        <div>
          <span class="dv-card-author">${escapeHtml(ann.author_name)}</span>
          <span class="dv-card-badge">${escapeHtml(TOOL_LABELS[ann.annotation_type] || ann.annotation_type)} · p.${ann.page + 1}</span>
          ${category ? `<span class="dv-category-pill" style="background:${escapeHtml(catColor)};">${escapeHtml(category)}</span>` : ''}
        </div>
        ${actionsHtml}
      </div>
      <div class="dv-card-meta">${escapeHtml(formatTime(ann.created_at))}</div>
      ${rubricCriterion ? `<div class="dv-rubric-tag">Rubric: ${escapeHtml(rubricCriterion)}</div>` : ''}
      ${quote ? `<div class="dv-card-quote">"${escapeHtml(quote)}"</div>` : ''}
      ${bodyHtml}
      ${replies.length > 0 || canReply ? `<div class="dv-replies">${repliesHtml}${replyFormHtml}</div>` : ''}
    `;

    card.querySelector('[data-action="edit"]')?.addEventListener('click', e => {
      e.stopPropagation();
      state.selectedId = ann.id;
      state.editingId = ann.id;
      renderSidebar();
      focusSidebarCard(ann.id);
    });

    card.querySelector('[data-action="delete"]')?.addEventListener('click', e => {
      e.stopPropagation();
      deleteAnnotation(ann.id);
    });

    card.querySelector('[data-action="cancel-edit"]')?.addEventListener('click', e => {
      e.stopPropagation();
      state.editingId = null;
      renderSidebar();
    });

    card.querySelector('[data-action="save-edit"]')?.addEventListener('click', e => {
      e.stopPropagation();
      const val = card.querySelector('.dv-card-textarea')?.value || '';
      updateAnnotation(ann.id, { contents: val });
    });

    card.querySelectorAll('[data-reply-delete]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        deleteAnnotation(Number(btn.dataset.replyDelete));
      });
    });

    card.querySelector('[data-reply-form]')?.addEventListener('submit', e => {
      e.preventDefault();
      e.stopPropagation();
      const input = e.target.querySelector('.dv-reply-input');
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      createAnnotation({
        annotation_type: 'comment_reply',
        parent_id: ann.id,
        page: ann.page,
        contents: text,
      });
    });

    els.sidebarBody.appendChild(card);
  });
}

/* -------------------- Page Interaction Handlers -------------------- */

function attachPageInteractions(pageEl, pageIndex) {
  const layer = pageEl.querySelector('.dv-annotation-layer');

  const getRelativePoint = event => {
    const rect = pageEl.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
  };

  // Text selection for highlight & strikeout
  pageEl.addEventListener('mouseup', () => {
    if (!config.canAnnotate) return;
    if (state.tool !== 'highlight' && state.tool !== 'strikeout') return;

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;

    const range = sel.getRangeAt(0);
    if (!pageEl.contains(range.commonAncestorContainer)) return;

    const pageRect = pageEl.getBoundingClientRect();
    const clientRects = Array.from(range.getClientRects()).filter(r => r.width > 1 && r.height > 1);
    if (clientRects.length === 0) return;

    const rects = clientRects.map(r =>
      toCanonicalRect({
        x: Math.max(0, (r.left - pageRect.left) / pageRect.width),
        y: Math.max(0, (r.top - pageRect.top) / pageRect.height),
        width: Math.min(1, r.width / pageRect.width),
        height: Math.min(1, r.height / pageRect.height),
      }),
    );
    const selectedText = sel.toString().trim().slice(0, 400);
    sel.removeAllRanges();

    createAnnotation(
      {
        annotation_type: state.tool,
        page: pageIndex,
        color: state.color,
        contents: '',
        geometry: { rects, selectedText },
      },
      { openEditor: true },
    );
  });

  // Pointer tools: point, freetext, area, ink
  layer.addEventListener('mousedown', e => {
    if (!config.canAnnotate || e.button !== 0) return;
    if (e.target !== layer) return;

    const start = getRelativePoint(e);

    if (state.tool === 'point') {
      const canonical = toCanonicalPoint(start);
      createAnnotation(
        {
          annotation_type: 'point',
          page: pageIndex,
          color: state.color,
          contents: '',
          geometry: { x: canonical.x, y: canonical.y },
        },
        { openEditor: true },
      );
      return;
    }

    if (state.tool === 'freetext') {
      const editor = document.createElement('textarea');
      editor.className = 'dv-ann-freetext-editor';
      editor.placeholder = 'Type text... (Ctrl/Cmd+Enter or blur to save)';
      editor.style.left = `${start.x * 100}%`;
      editor.style.top = `${start.y * 100}%`;
      editor.style.color = state.color;
      layer.appendChild(editor);
      editor.focus();

      let saved = false;
      const commit = () => {
        if (saved) return;
        saved = true;
        const val = editor.value.trim();
        editor.remove();
        if (!val) return;
        const canonical = toCanonicalPoint(start);
        createAnnotation({
          annotation_type: 'freetext',
          page: pageIndex,
          color: state.color,
          contents: val,
          geometry: { x: canonical.x, y: canonical.y },
        });
      };
      editor.addEventListener('blur', commit);
      editor.addEventListener('keydown', ev => {
        if (ev.key === 'Escape') {
          saved = true;
          editor.remove();
        } else if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
          commit();
        }
      });
      return;
    }

    if (state.tool === 'area') {
      const draft = document.createElement('div');
      draft.className = 'dv-draft-box';
      layer.appendChild(draft);

      const onMove = ev => {
        const cur = getRelativePoint(ev);
        const x = Math.min(start.x, cur.x);
        const y = Math.min(start.y, cur.y);
        const w = Math.abs(cur.x - start.x);
        const h = Math.abs(cur.y - start.y);
        draft.style.left = `${x * 100}%`;
        draft.style.top = `${y * 100}%`;
        draft.style.width = `${w * 100}%`;
        draft.style.height = `${h * 100}%`;
      };

      const onUp = ev => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        draft.remove();
        const cur = getRelativePoint(ev);
        const x = Math.min(start.x, cur.x);
        const y = Math.min(start.y, cur.y);
        const width = Math.abs(cur.x - start.x);
        const height = Math.abs(cur.y - start.y);
        if (width < 0.008 || height < 0.008) return;
        const canonicalRect = toCanonicalRect({ x, y, width, height });
        createAnnotation(
          {
            annotation_type: 'area',
            page: pageIndex,
            color: state.color,
            contents: '',
            geometry: canonicalRect,
          },
          { openEditor: true },
        );
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      return;
    }

    if (state.tool === 'ink') {
      const points = [start];
      const svg = layer.querySelector('.dv-ink-svg');
      const livePath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      livePath.setAttribute('stroke', state.color);
      livePath.setAttribute('stroke-width', '3');
      livePath.setAttribute('class', 'dv-ink-path');
      svg.appendChild(livePath);

      const updatePath = () => {
        const d = points
          .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${(pt.x * 1000).toFixed(1)} ${(pt.y * 1000).toFixed(1)}`)
          .join(' ');
        livePath.setAttribute('d', d);
      };

      const onMove = ev => {
        const cur = getRelativePoint(ev);
        const prev = points[points.length - 1];
        if (Math.hypot(cur.x - prev.x, cur.y - prev.y) > 0.003) {
          points.push(cur);
          updatePath();
        }
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        livePath.remove();
        if (points.length < 2) return;
        const canonicalPoints = points.map(pt => toCanonicalPoint(pt));
        createAnnotation({
          annotation_type: 'ink',
          page: pageIndex,
          color: state.color,
          contents: '',
          geometry: { strokes: [canonicalPoints], strokeWidth: 0.003 },
        });
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    }
  });
}

/* -------------------- Document Renderers -------------------- */

function buildPageShell(pageIndex, width, height) {
  const pageEl = document.createElement('div');
  pageEl.className = `dv-page tool-${state.tool}`;
  pageEl.dataset.pageIndex = String(pageIndex);
  if (width) pageEl.style.width = `${width}px`;
  if (height) pageEl.style.height = `${height}px`;

  const annLayer = document.createElement('div');
  annLayer.className = 'dv-annotation-layer';
  pageEl.appendChild(annLayer);

  const badge = document.createElement('div');
  badge.className = 'dv-page-number-badge';
  badge.textContent = `Page ${pageIndex + 1}`;
  pageEl.appendChild(badge);

  attachPageInteractions(pageEl, pageIndex);
  state.pageEls.set(pageIndex, pageEl);
  return pageEl;
}

async function renderPdf() {
  els.viewport.innerHTML = `<div class="dv-status"><h3>Loading PDF...</h3><p>${escapeHtml(config.displayName)}</p></div>`;
  const pdfjs = await import(config.pdfjsUrl);
  pdfjs.GlobalWorkerOptions.workerSrc = config.pdfjsWorkerUrl;

  const loadingTask = pdfjs.getDocument({ url: config.contentUrl, withCredentials: true });
  state.pdfDoc = await loadingTask.promise;
  state.numPages = state.pdfDoc.numPages;
  updateNavUI();

  await renderPdfPages(pdfjs);
}

async function renderPdfPages(pdfjs) {
  els.viewport.innerHTML = '';
  state.pageEls.clear();
  const dpr = window.devicePixelRatio || 1;

  for (let num = 1; num <= state.numPages; num++) {
    const page = await state.pdfDoc.getPage(num);
    const viewport = page.getViewport({ scale: state.scale, rotation: state.rotation });
    const pageIndex = num - 1;

    const pageEl = buildPageShell(pageIndex, viewport.width, viewport.height);

    const canvas = document.createElement('canvas');
    canvas.className = 'dv-page-canvas';
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;
    pageEl.insertBefore(canvas, pageEl.firstChild);

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    await page.render({ canvasContext: ctx, viewport }).promise;

    // Text layer for highlight / strikeout selection
    const textLayerDiv = document.createElement('div');
    textLayerDiv.className = 'dv-text-layer';
    pageEl.insertBefore(textLayerDiv, pageEl.querySelector('.dv-annotation-layer'));

    try {
      const textContent = await page.getTextContent();
      textContent.items.forEach(item => {
        if (!item.str) return;
        const tx = pdfjs.Util.transform(viewport.transform, item.transform);
        const fontHeight = Math.hypot(tx[2], tx[3]);
        const angle = Math.atan2(tx[1], tx[0]);
        const span = document.createElement('span');
        span.textContent = item.str;
        span.style.left = `${tx[4]}px`;
        span.style.top = `${tx[5] - fontHeight}px`;
        span.style.fontSize = `${fontHeight}px`;
        span.style.fontFamily = item.fontName || 'sans-serif';
        if (angle !== 0) {
          span.style.transform = `rotate(${angle}rad)`;
        }
        textLayerDiv.appendChild(span);
      });
    } catch (e) {
      console.warn('Text layer unavailable for page', num, e);
    }

    els.viewport.appendChild(pageEl);
    renderPageAnnotations(pageIndex);
  }

  observeVisiblePage();
}

function renderImage() {
  els.viewport.innerHTML = '';
  state.pageEls.clear();
  state.numPages = 1;
  updateNavUI();

  const img = new Image();
  img.className = 'dv-image-el';
  img.alt = config.displayName;
  img.onload = () => {
    const baseW = Math.min(img.naturalWidth || 800, 960);
    const width = Math.round(baseW * state.scale);
    const pageEl = buildPageShell(0, width, null);
    pageEl.insertBefore(img, pageEl.firstChild);
    els.viewport.appendChild(pageEl);
    renderPageAnnotations(0);
  };
  img.onerror = () => {
    els.viewport.innerHTML = `<div class="dv-status"><h3>Unable to load image</h3><p>${escapeHtml(config.displayName)}</p></div>`;
  };
  img.src = config.contentUrl;
}

async function renderTextOrOffice() {
  els.viewport.innerHTML = '';
  state.pageEls.clear();
  state.numPages = 1;
  updateNavUI();

  const resp = await fetch(config.contentUrl, { credentials: 'same-origin' });
  const text = await resp.text();

  const width = Math.round(816 * state.scale);
  const pageEl = buildPageShell(0, width, null);
  const surface = document.createElement('div');
  surface.style.width = `${width}px`;

  if (config.renderer === 'office_html') {
    surface.className = 'dv-office-surface';
    const doc = new DOMParser().parseFromString(text, 'text/html');
    surface.innerHTML = doc.body ? doc.body.innerHTML : escapeHtml(text);
  } else {
    surface.className = 'dv-text-surface';
    surface.textContent = text;
  }

  pageEl.insertBefore(surface, pageEl.firstChild);
  els.viewport.appendChild(pageEl);
  renderPageAnnotations(0);
}

function renderUnsupported() {
  state.numPages = 1;
  updateNavUI();
  els.viewport.innerHTML = `
    <div class="dv-status">
      <h3>Preview not available for this file type</h3>
      <p>${escapeHtml(config.displayName)} (${escapeHtml(config.contentType || 'unknown')})</p>
      <a class="dv-btn-sm primary" href="${escapeHtml(config.downloadUrl)}" style="text-decoration:none;display:inline-flex;align-items:center;">Download File</a>
    </div>
  `;
}

function observeVisiblePage() {
  if (!('IntersectionObserver' in window)) return;
  const observer = new IntersectionObserver(
    entries => {
      let best = null;
      entries.forEach(entry => {
        if (entry.isIntersecting && (!best || entry.intersectionRatio > best.intersectionRatio)) {
          best = entry;
        }
      });
      if (best) {
        state.currentPage = Number(best.target.dataset.pageIndex) + 1;
        updateNavUI();
      }
    },
    { root: els.viewport, threshold: [0.25, 0.5, 0.75] },
  );
  state.pageEls.forEach(el => observer.observe(el));
}

async function rerenderDocument() {
  if (config.renderer === 'pdf' && state.pdfDoc) {
    const pdfjs = await import(config.pdfjsUrl);
    await renderPdfPages(pdfjs);
  } else if (config.renderer === 'image') {
    renderImage();
  } else if (config.renderer === 'text' || config.renderer === 'office_html') {
    await renderTextOrOffice();
  }
}

/* -------------------- Wire Toolbar & Boot -------------------- */

function bindControls() {
  document.querySelectorAll('[data-tool]').forEach(btn => {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  });

  document.querySelectorAll('.dv-color-swatch').forEach(btn => {
    btn.addEventListener('click', () => setColor(btn.dataset.color, true));
  });

  els.prevPage.addEventListener('click', () => scrollToPage(state.currentPage - 1));
  els.nextPage.addEventListener('click', () => scrollToPage(state.currentPage + 1));
  els.pageInput.addEventListener('change', () => {
    const val = parseInt(els.pageInput.value, 10);
    if (!Number.isNaN(val)) scrollToPage(val);
  });

  els.zoomOut.addEventListener('click', () => {
    state.scale = Math.max(0.5, +(state.scale - 0.15).toFixed(2));
    updateNavUI();
    rerenderDocument();
  });

  els.zoomIn.addEventListener('click', () => {
    state.scale = Math.min(3.0, +(state.scale + 0.15).toFixed(2));
    updateNavUI();
    rerenderDocument();
  });

  els.rotateBtn.addEventListener('click', () => {
    state.rotation = (state.rotation + 90) % 360;
    rerenderDocument();
  });

  els.refreshAnnotationsBtn?.addEventListener('click', () => {
    loadAnnotations().then(() => showToast('Annotations refreshed'));
  });

  window.addEventListener('message', e => {
    if (e.origin !== window.location.origin) return;
    if (e.data?.type === 'openlms:reload_annotations') {
      loadAnnotations();
    } else if (e.data?.type === 'openlms:select_annotation' && e.data.id) {
      selectAnnotation(Number(e.data.id), { scrollPage: true, scrollSidebar: true });
    }
  });

  els.toggleSidebarBtn?.addEventListener('click', () => {
    state.sidebarOpen = !state.sidebarOpen;
    els.sidebar.classList.toggle('collapsed', !state.sidebarOpen);
    els.toggleSidebarBtn.classList.toggle('active', state.sidebarOpen);
  });

  els.fullscreenBtn.addEventListener('click', () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  });

  els.downloadBtn.addEventListener('click', () => {
    window.location.href = config.downloadUrl;
  });

  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      setTool('select');
      state.editingId = null;
      renderSidebar();
    }
  });
}

async function init() {
  bindControls();
  setTool('select');
  setColor(state.color, false);

  if (!config.enableAnnotations) {
    state.sidebarOpen = false;
    els.sidebar.classList.add('collapsed');
  }

  try {
    if (config.renderer === 'pdf') {
      await renderPdf();
    } else if (config.renderer === 'image') {
      renderImage();
    } else if (config.renderer === 'text' || config.renderer === 'office_html') {
      await renderTextOrOffice();
    } else {
      renderUnsupported();
    }
  } catch (err) {
    console.error('Document render error:', err);
    els.viewport.innerHTML = `
      <div class="dv-status">
        <h3>Failed to render document</h3>
        <p>${escapeHtml(err.message || config.displayName)}</p>
        <a class="dv-btn-sm primary" href="${escapeHtml(config.downloadUrl)}" style="text-decoration:none;display:inline-flex;align-items:center;">Download File</a>
      </div>
    `;
  }

  await loadAnnotations();
}

init();
