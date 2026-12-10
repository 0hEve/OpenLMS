// openlms-snapshot: renders OpenLMS pages and Mermaid diagrams with WebKit, for
// the faculty MCP tools (preview_page, render_diagram). Built into
// $OPENLMS_HOME/toolchain/bin by `script/openlms/setup toolchain`.
//
//   openlms-snapshot page --url URL --out FILE.png [--width 1280] [--selector CSS] [--scale 1]
//   openlms-snapshot mermaid --lib mermaid.min.js --in FILE.mmd --svg FILE.svg --png FILE.png [--scale 2]
//
// Prints one line of JSON: {"ok":true,...} or {"ok":false,"error":"..."}.
import AppKit
import WebKit

func emit(_ object: [String: Any], code: Int32) -> Never {
    let data = (try? JSONSerialization.data(withJSONObject: object)) ?? Data("{\"ok\":false}".utf8)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
    exit(code)
}

func fail(_ message: String) -> Never { emit(["ok": false, "error": message], code: 1) }

var options: [String: String] = [:]
let argv = Array(CommandLine.arguments.dropFirst())
guard let mode = argv.first, ["page", "mermaid"].contains(mode) else {
    fail("usage: openlms-snapshot page|mermaid --option value ...")
}
var index = 1
while index + 1 < argv.count, argv[index].hasPrefix("--") {
    options[String(argv[index].dropFirst(2))] = argv[index + 1]
    index += 2
}

/// PNG at `scale` pixels per point (1 keeps page previews small; 2 is sharp).
func writePNG(_ image: NSImage, to path: String) throws {
    let scale = CGFloat(Double(options["scale"] ?? "") ?? 1)
    let size = NSSize(width: (image.size.width * scale).rounded(), height: (image.size.height * scale).rounded())
    guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width), pixelsHigh: Int(size.height),
                                     bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                     colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else {
        throw NSError(domain: "openlms-snapshot", code: 1, userInfo: [NSLocalizedDescriptionKey: "could not encode PNG"])
    }
    rep.size = image.size
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    image.draw(in: NSRect(origin: .zero, size: image.size))
    NSGraphicsContext.restoreGraphicsState()
    guard let png = rep.representation(using: .png, properties: [:]) else {
        throw NSError(domain: "openlms-snapshot", code: 1, userInfo: [NSLocalizedDescriptionKey: "could not encode PNG"])
    }
    try png.write(to: URL(fileURLWithPath: path))
}

final class Renderer: NSObject, WKNavigationDelegate {
    let webView: WKWebView
    let window: NSWindow
    let width: CGFloat

    init(width: CGFloat) {
        self.width = width
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: width, height: 900), configuration: config)
        window = NSWindow(contentRect: NSRect(x: -20000, y: -20000, width: width, height: 900),
                          styleMask: [.borderless], backing: .buffered, defer: false)
        super.init()
        window.contentView = webView
        window.orderBack(nil)
        webView.navigationDelegate = self
    }

    var onLoad: (() -> Void)?

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { onLoad?() }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail(error.localizedDescription) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        fail(error.localizedDescription)
    }

    /// Run JavaScript (an async function body) and hand back its result.
    func run(_ body: String, _ done: @escaping (Any?) -> Void) {
        webView.callAsyncJavaScript(body, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case let .success(value): done(value)
            case let .failure(error): fail("script failed: \(error.localizedDescription)")
            }
        }
    }

    /// Grow the view to `height`, let it lay out, then snapshot `rect` (nil: everything).
    func snapshot(height: CGFloat, rect: NSRect?, to path: String, _ done: @escaping () -> Void) {
        let size = NSSize(width: width, height: max(200, min(height, 12_000)))
        window.setContentSize(size)
        webView.setFrameSize(size)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
            let config = WKSnapshotConfiguration()
            if let rect { config.rect = rect }
            self.webView.takeSnapshot(with: config) { image, error in
                guard let image else { fail(error?.localizedDescription ?? "snapshot failed") }
                do { try writePNG(image, to: path) } catch { fail(error.localizedDescription) }
                done()
            }
        }
    }
}

// Waits for Canvas to draw the page body, then measures what to capture. Canvas
// scrolls inside a container, so the height is the tallest scrollable element.
let pageScript = """
const deadline = Date.now() + 20000;
const ready = () => selector ? document.querySelector(selector) : document.querySelector('#content .user_content, #content');
while (!ready() && Date.now() < deadline) await new Promise(r => setTimeout(r, 200));
await new Promise(r => setTimeout(r, 800));
const height = Math.max(document.documentElement.scrollHeight, ...[...document.querySelectorAll('body *')].map(e => e.scrollHeight));
return JSON.stringify({ found: !!ready(), height });
"""

let clipScript = """
const el = document.querySelector(selector);
if (!el) return null;
const r = el.getBoundingClientRect();
return JSON.stringify({ x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height });
"""

func parse(_ value: Any?) -> [String: Any] {
    guard let text = value as? String, let data = text.data(using: .utf8),
          let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
    return object
}

func jsString(_ value: String) -> String {
    let data = (try? JSONSerialization.data(withJSONObject: [value])) ?? Data("[\"\"]".utf8)
    return String(String(data: data, encoding: .utf8)!.dropFirst().dropLast())
}

NSApplication.shared.setActivationPolicy(.prohibited)
DispatchQueue.main.asyncAfter(deadline: .now() + 60) { fail("timed out") }

if mode == "page" {
    guard let urlString = options["url"], let url = URL(string: urlString), let out = options["out"] else {
        fail("page needs --url and --out")
    }
    let renderer = Renderer(width: CGFloat(Double(options["width"] ?? "") ?? 1280))
    let selector = options["selector"].map(jsString) ?? "null"
    renderer.onLoad = {
        renderer.onLoad = nil
        renderer.run("const selector = \(selector);\n" + pageScript) { value in
            let info = parse(value)
            let height = CGFloat((info["height"] as? Double) ?? 900)
            renderer.snapshot(height: height, rect: nil, to: out) {
                guard options["selector"] != nil else { emit(["ok": true, "out": out, "height": height], code: 0) }
                renderer.run("const selector = \(selector);\n" + clipScript) { clip in
                    let box = parse(clip)
                    guard let x = box["x"] as? Double, let y = box["y"] as? Double, let w = box["w"] as? Double, let h = box["h"] as? Double else {
                        emit(["ok": true, "out": out, "height": height, "note": "selector not found; captured the whole page"], code: 0)
                    }
                    renderer.snapshot(height: height, rect: NSRect(x: x, y: y, width: w, height: h), to: out) {
                        emit(["ok": true, "out": out, "width": w, "height": h], code: 0)
                    }
                }
            }
        }
    }
    renderer.webView.load(URLRequest(url: url))
} else {
    guard let lib = options["lib"], let input = options["in"], let svgOut = options["svg"], let pngOut = options["png"] else {
        fail("mermaid needs --lib, --in, --svg and --png")
    }
    guard let libSource = try? String(contentsOfFile: lib, encoding: .utf8) else { fail("cannot read \(lib)") }
    guard let diagram = try? String(contentsOfFile: input, encoding: .utf8) else { fail("cannot read \(input)") }
    let renderer = Renderer(width: CGFloat(Double(options["width"] ?? "") ?? 1200))
    let html = "<!doctype html><meta charset=utf-8><body style=\"margin:0;background:#fff\"><div id=out style=\"display:inline-block;padding:16px\"></div><script>\(libSource)</script>"
    renderer.onLoad = {
        renderer.onLoad = nil
        let script = """
        mermaid.initialize({ startOnLoad: false, theme: 'neutral', securityLevel: 'strict' });
        try {
          const { svg } = await mermaid.render('diagram', \(jsString(diagram)));
          const out = document.getElementById('out');
          out.innerHTML = svg;
          // Mermaid sizes the drawing to its container; give it its natural size.
          const el = out.querySelector('svg');
          const box = el.viewBox.baseVal;
          if (box && box.width) {
            el.setAttribute('width', box.width);
            el.setAttribute('height', box.height);
            el.style.maxWidth = 'none';
          }
          const r = out.getBoundingClientRect();
          return JSON.stringify({ svg: el.outerHTML, w: r.width, h: r.height });
        } catch (e) {
          return JSON.stringify({ error: String(e && e.message || e) });
        }
        """
        renderer.run(script) { value in
            let info = parse(value)
            if let error = info["error"] as? String { fail("Mermaid: \(error)") }
            guard let svg = info["svg"] as? String else { fail("Mermaid returned nothing") }
            do { try svg.write(toFile: svgOut, atomically: true, encoding: .utf8) } catch { fail(error.localizedDescription) }
            let w = (info["w"] as? Double) ?? 800
            let h = (info["h"] as? Double) ?? 600
            renderer.snapshot(height: CGFloat(h), rect: NSRect(x: 0, y: 0, width: w, height: h), to: pngOut) {
                emit(["ok": true, "svg": svgOut, "png": pngOut, "width": w, "height": h], code: 0)
            }
        }
    }
    renderer.webView.loadHTMLString(html, baseURL: nil)
}

NSApplication.shared.run()
