import AppKit
import WebKit

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
  let html: URL
  let check: Bool
  var window: NSWindow!
  var web: WKWebView!
  var poll: Timer?
  var deadline: Timer?
  let timeout: TimeInterval = 30

  init(html: URL, check: Bool) {
    self.html = html
    self.check = check
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    let menubar = NSMenu()
    let appItem = NSMenuItem()
    menubar.addItem(appItem)
    let appMenu = NSMenu()
    appMenu.addItem(withTitle: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    appItem.submenu = appMenu
    NSApp.mainMenu = menubar

    let cfg = WKWebViewConfiguration()
    cfg.websiteDataStore = .default()
    cfg.mediaTypesRequiringUserActionForPlayback = []
    cfg.preferences.javaScriptCanOpenWindowsAutomatically = false

    web = WKWebView(frame: .zero, configuration: cfg)
    web.navigationDelegate = self
    web.uiDelegate = self
    web.allowsBackForwardNavigationGestures = false
    web.allowsMagnification = true

    let style: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable]
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 720),
                      styleMask: style, backing: .buffered, defer: false)
    window.delegate = self
    window.title = html.deletingPathExtension().lastPathComponent
    window.contentView = web
    window.collectionBehavior.insert(.fullScreenPrimary)
    window.center()

    web.loadFileURL(html, allowingReadAccessTo: html)

    if check {
      NSApp.setActivationPolicy(.accessory)
      window.orderOut(nil)
      deadline = Timer.scheduledTimer(withTimeInterval: timeout, repeats: false) { _ in
        fputs("timeout waiting for globalThis.game.state()\n", stderr)
        exit(1)
      }
      poll = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
        self?.sampleState()
      }
    } else {
      NSApp.setActivationPolicy(.regular)
      window.makeKeyAndOrderFront(nil)
      window.makeFirstResponder(web)
      NSApp.activate(ignoringOtherApps: true)
    }
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

  func windowDidMiniaturize(_ notification: Notification) { pause(true) }
  func windowDidDeminiaturize(_ notification: Notification) { pause(false) }

  func pause(_ paused: Bool) {
    web.evaluateJavaScript(
      "window.dispatchEvent(new CustomEvent('mauri-pause',{detail:\(paused)}))",
      completionHandler: nil)
  }

  func sampleState() {
    let js = """
    (() => {
      const g = globalThis.game;
      if (!g || typeof g.state !== 'function') return null;
      try { return JSON.stringify(g.state()); } catch (e) { return null; }
    })()
    """
    web.evaluateJavaScript(js) { [weak self] result, _ in
      guard let self, let json = result as? String else { return }
      self.poll?.invalidate()
      self.deadline?.invalidate()
      fputs(json + "\n", stdout)
      fflush(stdout)
      exit(0)
    }
  }

  func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    decisionHandler((navigationAction.request.url?.isFileURL == true) ? .allow : .cancel)
  }

  func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
               decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    decisionHandler((navigationResponse.response.url?.isFileURL == true) ? .allow : .cancel)
  }

  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
               for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if navigationAction.request.url?.isFileURL == true {
      webView.load(navigationAction.request)
    }
    return nil
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    fputs("load failed: \(error.localizedDescription)\n", stderr)
    if check { exit(1) }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    fputs("load failed: \(error.localizedDescription)\n", stderr)
    if check { exit(1) }
  }
}

let args = Array(CommandLine.arguments.dropFirst())
var check = false
var path: String?
for a in args {
  if a == "--check" { check = true } else { path = a }
}
guard let path, path.hasPrefix("/"), FileManager.default.isReadableFile(atPath: path) else {
  fputs("usage: mauri-desktop /absolute/game.html [--check]\n", stderr)
  exit(2)
}

let app = NSApplication.shared
let delegate = App(html: URL(fileURLWithPath: path), check: check)
app.delegate = delegate
app.run()
