import UIKit
import WebKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
  var window: UIWindow?

  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    let window = UIWindow(frame: UIScreen.main.bounds)
    window.rootViewController = GameController()
    window.makeKeyAndVisible()
    self.window = window
    return true
  }
}

final class GameController: UIViewController, WKNavigationDelegate, WKUIDelegate {
  var web: WKWebView!
  var poll: Timer?
  var wrote = false

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black

    let cfg = WKWebViewConfiguration()
    cfg.websiteDataStore = .default()
    cfg.defaultWebpagePreferences.allowsContentJavaScript = true
    cfg.preferences.javaScriptCanOpenWindowsAutomatically = false
    cfg.allowsInlineMediaPlayback = true
    cfg.mediaTypesRequiringUserActionForPlayback = []

    web = WKWebView(frame: view.bounds, configuration: cfg)
    web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    web.navigationDelegate = self
    web.uiDelegate = self
    view.addSubview(web)

    guard let index = Bundle.main.url(forResource: "index", withExtension: "html") else {
      fputs("missing bundled index.html\n", stderr)
      return
    }
    web.loadFileURL(index, allowingReadAccessTo: Bundle.main.bundleURL)

    poll = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
      self?.sampleState()
    }
  }

  func sampleState() {
    if wrote { return }
    let js = """
    (() => {
      const g = window.game;
      if (!g || typeof g.state !== 'function') return null;
      try { return JSON.stringify(g.state()); } catch (e) { return null; }
    })()
    """
    web.evaluateJavaScript(js) { [weak self] result, _ in
      guard let self, !self.wrote, let json = result as? String else { return }
      let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("state.json")
      do {
        try Data(json.utf8).write(to: url, options: .atomic)
        self.wrote = true
        self.poll?.invalidate()
        self.poll = nil
      } catch {
        fputs("state write failed: \(error.localizedDescription)\n", stderr)
      }
    }
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    decisionHandler((navigationAction.request.url?.isFileURL == true) ? .allow : .cancel)
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationResponse: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    decisionHandler((navigationResponse.response.url?.isFileURL == true) ? .allow : .cancel)
  }

  func webView(
    _ webView: WKWebView,
    createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if navigationAction.request.url?.isFileURL == true {
      webView.load(navigationAction.request)
    }
    return nil
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    fputs("load failed: \(error.localizedDescription)\n", stderr)
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    fputs("load failed: \(error.localizedDescription)\n", stderr)
  }
}
