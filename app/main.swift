// Local Research Agents.app: a thin native shell around the local server (AppKit + WKWebView).
// It starts Contents/Resources/start-server.sh as a child process, waits for the server,
// shows http://localhost:4317 in a window, and stops what it started when you quit.
import AppKit
import WebKit
import UserNotifications

let port = 4317
/// Height of the strip at the top of the window that stays a native drag area (no web content is clickable there).
let dragStripHeight: CGFloat = 28
let logURL = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/local-research-agents.log")
let exitAlreadyRunning: Int32 = 75

func appLog(_ s: String) {
  let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd HH:mm:ss"
  let line = "\(f.string(from: Date())) app: \(s)\n"
  if let h = try? FileHandle(forWritingTo: logURL) {
    h.seekToEndOfFile(); h.write(Data(line.utf8)); try? h.close()
  } else { try? line.write(to: logURL, atomically: false, encoding: .utf8) }
}

func logTail(_ n: Int) -> String {
  guard let s = try? String(contentsOf: logURL, encoding: .utf8) else { return "" }
  return s.split(separator: "\n", omittingEmptySubsequences: true).suffix(n).joined(separator: "\n")
}

// MARK: - native state views

final class MessageView: NSView {
  init(title: String, detail: String? = nil, busy: Bool = false, buttons: [(String, () -> Void)] = []) {
    super.init(frame: .zero)
    // No background of its own: the window's vibrancy shows through, in light and dark.
    let stack = NSStackView()
    stack.orientation = .vertical
    stack.alignment = .centerX
    stack.spacing = 14
    stack.translatesAutoresizingMaskIntoConstraints = false
    if busy {
      let spin = NSProgressIndicator()
      spin.style = .spinning
      spin.controlSize = .small
      spin.isIndeterminate = true
      spin.startAnimation(nil)
      stack.addArrangedSubview(spin)
    }
    let t = NSTextField(labelWithString: title)
    t.font = .systemFont(ofSize: 20, weight: .semibold)
    t.textColor = .labelColor
    stack.addArrangedSubview(t)
    if let detail, !detail.isEmpty {
      let d = NSTextField(wrappingLabelWithString: detail)
      d.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
      d.textColor = .secondaryLabelColor
      d.isSelectable = true
      d.maximumNumberOfLines = 18
      d.preferredMaxLayoutWidth = 640
      stack.addArrangedSubview(d)
    }
    if !buttons.isEmpty {
      let row = NSStackView()
      row.orientation = .horizontal
      row.spacing = 10
      for (label, action) in buttons {
        let b = ActionButton(title: label, action: action)
        row.addArrangedSubview(b)
      }
      stack.addArrangedSubview(row)
    }
    addSubview(stack)
    NSLayoutConstraint.activate([
      stack.centerXAnchor.constraint(equalTo: centerXAnchor),
      stack.centerYAnchor.constraint(equalTo: centerYAnchor),
      stack.leadingAnchor.constraint(greaterThanOrEqualTo: leadingAnchor, constant: 40),
      stack.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -40),
    ])
  }
  required init?(coder: NSCoder) { fatalError() }
}

/// Transparent strip laid over the top of the window. The web view covers the whole (full-size) content area and
/// WKWebView swallows mouse-downs, so without this the titlebar region could not drag the window. The strip drags it
/// (and double-click zooms or minimises, following the system setting); the web page keeps its top 28 pt free of controls.
final class DragStrip: NSView {
  override var mouseDownCanMoveWindow: Bool { true }
  override func mouseDown(with event: NSEvent) {
    if event.clickCount == 2 {
      switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
      case "Minimize": window?.performMiniaturize(nil)
      case "None": break
      default: window?.performZoom(nil)
      }
      return
    }
    window?.performDrag(with: event)
  }
}

final class ActionButton: NSButton {
  private let handler: () -> Void
  init(title: String, action: @escaping () -> Void) {
    handler = action
    super.init(frame: .zero)
    self.title = title
    bezelStyle = .rounded
    target = self
    self.action = #selector(fire)
  }
  required init?(coder: NSCoder) { fatalError() }
  @objc func fire() { handler() }
}

// MARK: - injected scripts

let injected = """
(function () {
  document.documentElement.dataset.shell = 'mac';
  const h = window.webkit && window.webkit.messageHandlers;
  if (!h) return;
  window.print = function () { h.woaPrint.postMessage(null); };
  const text = function (t) { h.woaClipboard.postMessage(String(t)); return Promise.resolve(); };
  try {
    if (navigator.clipboard) navigator.clipboard.writeText = text;
    else Object.defineProperty(navigator, 'clipboard', { value: { writeText: text }, configurable: true });
  } catch (e) {}
})();
"""

// MARK: - app delegate

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate,
                         WKDownloadDelegate, WKScriptMessageHandler, UNUserNotificationCenterDelegate {
  var window: NSWindow!
  var webView: WKWebView!
  var effect: NSVisualEffectView!
  var strip: DragStrip!
  var current: NSView?
  var server: Process?
  var startedServer = false
  var quitting = false
  var pendingTerminateReply = false
  var stderrBuf = Data()
  var generation = 0  // invalidates stale start attempts
  let projectURL = Bundle.main.bundleURL.deletingLastPathComponent()
  var sigSource: DispatchSourceSignal?
  var sigIntSource: DispatchSourceSignal?
  var downloadNames: [ObjectIdentifier: String] = [:]

  func applicationDidFinishLaunching(_ n: Notification) {
    // one instance only
    if let id = Bundle.main.bundleIdentifier {
      let others = NSRunningApplication.runningApplications(withBundleIdentifier: id).filter { $0 != NSRunningApplication.current }
      if let o = others.first { o.activate(); exit(0) }
    }
    for (sig, keep) in [(SIGTERM, 0), (SIGINT, 1)] {
      signal(sig, SIG_IGN)
      let s = DispatchSource.makeSignalSource(signal: sig, queue: .main)
      s.setEventHandler {
        appLog("signal \(sig) received, quitting")
        // Not from inside this block: the quit waits for the server in a nested run loop, and the main dispatch queue
        // (where the server's exit is reported) does not run while one of its own blocks is still running.
        CFRunLoopPerformBlock(CFRunLoopGetMain(), CFRunLoopMode.commonModes.rawValue) { NSApp.terminate(nil) }
        CFRunLoopWakeUp(CFRunLoopGetMain())
      }
      s.resume()
      if keep == 0 { sigSource = s } else { sigIntSource = s }
    }
    UNUserNotificationCenter.current().delegate = self
    buildMenus()
    buildWindow()
    NSApp.activate(ignoringOtherApps: true)
    startServer()
  }

  // MARK: window

  func buildWindow() {
    let cfg = WKWebViewConfiguration()
    let ucc = WKUserContentController()
    ucc.addUserScript(WKUserScript(source: injected, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    ucc.add(self, name: "woaPrint")
    ucc.add(self, name: "woaClipboard")
    ucc.add(self, name: "woaAttention")
    cfg.userContentController = ucc
    webView = WKWebView(frame: .zero, configuration: cfg)
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.allowsBackForwardNavigationGestures = false
    webView.isInspectable = true
    // draw no background of our own: the page is transparent where the sidebar is, so the vibrancy below shows
    webView.setValue(false, forKey: "drawsBackground")
    webView.underPageBackgroundColor = .clear

    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1360, height: 880),
                      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
    window.title = "Local Research Agents"
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.titlebarSeparatorStyle = .none
    // an empty unified toolbar makes the title bar taller, which moves the close/minimise/zoom buttons inward and down
    // (about 20 pt from the corner) so they sit inside the page's floating sidebar instead of on its rounded corner
    let toolbar = NSToolbar(identifier: "main")
    window.toolbar = toolbar
    window.toolbarStyle = .unified
    window.isMovableByWindowBackground = false
    // no forced appearance: the window, the web view and prefers-color-scheme all follow the system
    window.isOpaque = false
    window.backgroundColor = .clear
    window.minSize = NSSize(width: 900, height: 600)
    window.isReleasedWhenClosed = false
    window.delegate = self
    window.center()
    window.setFrameAutosaveName("woa.main")

    effect = NSVisualEffectView()
    effect.material = .sidebar
    effect.blendingMode = .behindWindow
    effect.state = .followsWindowActiveState
    window.contentView = effect
    strip = DragStrip()
    strip.translatesAutoresizingMaskIntoConstraints = false
    show(MessageView(title: "Starting Local Research Agents…", busy: true))
    window.makeKeyAndOrderFront(nil)
  }

  /// Puts `v` (a message view or the web view) into the vibrancy view, below the drag strip.
  func show(_ v: NSView) {
    if let c = current, c !== v { c.removeFromSuperview() }
    current = v
    v.translatesAutoresizingMaskIntoConstraints = false
    if v.superview !== effect {
      effect.addSubview(v)
      NSLayoutConstraint.activate([
        v.leadingAnchor.constraint(equalTo: effect.leadingAnchor),
        v.trailingAnchor.constraint(equalTo: effect.trailingAnchor),
        v.topAnchor.constraint(equalTo: effect.topAnchor),
        v.bottomAnchor.constraint(equalTo: effect.bottomAnchor),
      ])
    }
    if strip.superview !== effect {
      effect.addSubview(strip)
      NSLayoutConstraint.activate([
        strip.leadingAnchor.constraint(equalTo: effect.leadingAnchor),
        strip.trailingAnchor.constraint(equalTo: effect.trailingAnchor),
        strip.topAnchor.constraint(equalTo: effect.topAnchor),
        strip.heightAnchor.constraint(equalToConstant: dragStripHeight),
      ])
    } else {
      effect.addSubview(strip, positioned: .above, relativeTo: nil)  // keep it above whatever was just added
    }
  }

  func showWeb() {
    show(webView)
    window.makeFirstResponder(webView)
  }

  var showingWeb: Bool { current === webView }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    if !flag { window.makeKeyAndOrderFront(nil) }
    return true
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  // MARK: server lifecycle

  func startServer() {
    generation += 1
    let gen = generation
    stderrBuf = Data()
    startedServer = false
    show(MessageView(title: "Starting Local Research Agents…", busy: true))
    let script = Bundle.main.resourceURL!.appendingPathComponent("start-server.sh")
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/bin/bash")
    p.arguments = [script.path]
    p.currentDirectoryURL = projectURL
    var env = ProcessInfo.processInfo.environment
    env["LRA_PROJECT"] = projectURL.path
    env["PORT"] = String(port)
    p.environment = env
    p.standardInput = FileHandle.nullDevice
    p.standardOutput = FileHandle.nullDevice
    let err = Pipe()
    p.standardError = err
    err.fileHandleForReading.readabilityHandler = { [weak self] h in
      let d = h.availableData
      if d.isEmpty { h.readabilityHandler = nil; return }
      DispatchQueue.main.async { self?.stderrBuf.append(d); if let b = self?.stderrBuf, b.count > 20000 { self?.stderrBuf = b.suffix(10000) } }
    }
    p.terminationHandler = { [weak self] proc in
      DispatchQueue.main.async { self?.serverExited(proc, gen: gen) }
    }
    do {
      try p.run()
      server = p
      startedServer = true
      appLog("started start-server.sh (pid \(p.processIdentifier))")
    } catch {
      showError("Could not start the server: \(error.localizedDescription)")
      return
    }
    waitForServer(gen: gen, deadline: Date().addingTimeInterval(40))
  }

  func ping(_ done: @escaping (Bool) -> Void) {
    var req = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/api/services")!)
    req.timeoutInterval = 2
    req.cachePolicy = .reloadIgnoringLocalCacheData
    URLSession.shared.dataTask(with: req) { _, resp, _ in
      let ok = (resp as? HTTPURLResponse) != nil
      DispatchQueue.main.async { done(ok) }
    }.resume()
  }

  func waitForServer(gen: Int, deadline: Date) {
    guard gen == generation, !quitting else { return }
    ping { [weak self] ok in
      guard let self, gen == self.generation, !self.quitting else { return }
      if ok { self.loadSite(); return }
      if Date() > deadline { self.showError("The server did not answer within 40 seconds."); return }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { self.waitForServer(gen: gen, deadline: deadline) }
    }
  }

  func loadSite() {
    appLog(startedServer ? "server is up, loading the page" : "attached to the running server, loading the page")
    showWeb()
    webView.load(URLRequest(url: URL(string: "http://localhost:\(port)")!))
  }

  func serverExited(_ proc: Process, gen: Int) {
    let code = proc.terminationStatus
    if gen != generation { return }
    if code == exitAlreadyRunning && !quitting {
      startedServer = false
      server = nil
      appLog("server already running; attaching, will leave it running on quit")
      return  // waitForServer is already polling and will load the page
    }
    appLog("server process exited (code \(code), reason \(proc.terminationReason.rawValue))")
    server = nil
    if quitting {
      if pendingTerminateReply { pendingTerminateReply = false; NSApp.reply(toApplicationShouldTerminate: true) }
      return
    }
    if code == 0 {
      appLog("server stopped by itself (Quit button); quitting")
      startedServer = false
      NSApp.terminate(nil)
      return
    }
    showError("The server stopped unexpectedly (exit \(code)).")
  }

  func showError(_ headline: String) {
    let se = String(data: stderrBuf, encoding: .utf8) ?? ""
    var detail = se.split(separator: "\n").suffix(8).joined(separator: "\n")
    let tail = logTail(12)
    if !tail.isEmpty { detail += (detail.isEmpty ? "" : "\n\n") + "~/Library/Logs/local-research-agents.log\n" + tail }
    appLog("error view: \(headline)")
    show(MessageView(title: headline, detail: detail, buttons: [
      ("Try again", { [weak self] in self?.retry() }),
      ("Open log", { NSWorkspace.shared.open(logURL) }),
    ]))
  }

  func retry() {
    if let p = server, p.isRunning { p.terminate() }
    server = nil
    startServer()
  }

  // MARK: quit

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    if quitting { return .terminateLater }
    quitting = true
    guard startedServer, let p = server, p.isRunning else { appLog("quit (server left as it was)"); return .terminateNow }
    appLog("quit: stopping the server (SIGTERM to pid \(p.processIdentifier))")
    show(MessageView(title: "Stopping Local Research Agents…", busy: true))
    window.makeKeyAndOrderFront(nil)
    pendingTerminateReply = true
    p.terminate()
    DispatchQueue.main.asyncAfter(deadline: .now() + 45) { [weak self] in
      guard let self, self.pendingTerminateReply, let p = self.server, p.isRunning else { return }
      appLog("server did not stop within 45 s; sending SIGKILL")
      kill(p.processIdentifier, SIGKILL)
    }
    return .terminateLater
  }

  // MARK: navigation

  func isLocal(_ url: URL?) -> Bool {
    guard let url, let scheme = url.scheme?.lowercased() else { return false }
    if scheme == "about" || scheme == "blob" { return true }
    return scheme == "http" && (url.host == "localhost" || url.host == "127.0.0.1") && url.port == port
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    if action.shouldPerformDownload { decisionHandler(.download); return }
    if isLocal(action.request.url) { decisionHandler(.allow); return }
    if let u = action.request.url, action.targetFrame?.isMainFrame ?? true {
      NSWorkspace.shared.open(u)
      decisionHandler(.cancel)
    } else {
      decisionHandler(.allow)  // subframe content
    }
  }

  func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
               decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    var attachment = false
    if let http = response.response as? HTTPURLResponse,
       let cd = http.value(forHTTPHeaderField: "Content-Disposition")?.lowercased(), cd.hasPrefix("attachment") { attachment = true }
    decisionHandler(attachment || !response.canShowMIMEType ? .download : .allow)
  }

  func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
  func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    if (error as NSError).code == NSURLErrorCancelled { return }
    if quitting { return }
    showError("Could not load the page: \(error.localizedDescription)")
  }

  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
               for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if let u = action.request.url, !isLocal(u) { NSWorkspace.shared.open(u) }
    else if let u = action.request.url { webView.load(URLRequest(url: u)) }
    return nil
  }

  // MARK: downloads

  func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                completionHandler: @escaping (URL?) -> Void) {
    let panel = NSSavePanel()
    panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
    panel.nameFieldStringValue = suggestedFilename
    panel.canCreateDirectories = true
    panel.beginSheetModal(for: window) { r in
      completionHandler(r == .OK ? panel.url : nil)
    }
  }
  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    if (error as NSError).code == NSURLErrorCancelled { return }
    let a = NSAlert(); a.messageText = "Download failed"; a.informativeText = error.localizedDescription
    a.beginSheetModal(for: window)
  }

  // MARK: JavaScript dialogs

  func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
               completionHandler: @escaping () -> Void) {
    let a = NSAlert(); a.messageText = message; a.addButton(withTitle: "OK")
    a.beginSheetModal(for: window) { _ in completionHandler() }
  }
  func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
               completionHandler: @escaping (Bool) -> Void) {
    let a = NSAlert(); a.messageText = message
    a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
    a.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
  }
  func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
               initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
    let a = NSAlert(); a.messageText = prompt
    a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
    let f = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
    f.stringValue = defaultText ?? ""
    a.accessoryView = f
    a.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn ? f.stringValue : nil) }
  }

  // MARK: script messages (print, clipboard)

  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    switch m.name {
    case "woaPrint": printPage()
    case "woaClipboard":
      if let s = m.body as? String {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(s, forType: .string)
      }
    case "woaAttention":
      guard let d = m.body as? [String: Any], let kind = d["kind"] as? String else { break }
      if kind == "count" {
        let n = d["count"] as? Int ?? 0
        NSApp.dockTile.badgeLabel = n > 0 ? String(n) : nil
        if n == 0 { UNUserNotificationCenter.current().removeAllDeliveredNotifications() }
      } else if kind == "question" {
        questionArrived(title: d["title"] as? String ?? "The team has a question for you", body: d["body"] as? String ?? "")
      }
    default: break
    }
  }

  // MARK: attention (a question for the person)

  /// The macOS way: a notification with the default sound (the system's Notification settings decide about banner and
  /// sound), one Dock bounce when the app is in the background. Without permission: a plain system sound instead.
  func questionArrived(title: String, body: String) {
    if !NSApp.isActive { NSApp.requestUserAttention(.informationalRequest) }
    let center = UNUserNotificationCenter.current()
    let post = {
      let c = UNMutableNotificationContent()
      c.title = title
      c.body = body
      c.sound = .default
      center.add(UNNotificationRequest(identifier: UUID().uuidString, content: c, trigger: nil)) { err in
        if err != nil { DispatchQueue.main.async { NSSound(named: "Glass")?.play() } }
      }
    }
    center.getNotificationSettings { st in
      switch st.authorizationStatus {
      case .authorized, .provisional: post()
      case .notDetermined:
        center.requestAuthorization(options: [.alert, .sound]) { ok, _ in
          if ok { post() } else { DispatchQueue.main.async { NSSound(named: "Glass")?.play() } }
        }
      default: DispatchQueue.main.async { NSSound(named: "Glass")?.play() }
      }
    }
  }

  // the app is in front: no banner over the window the person is looking at, only the sound
  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent n: UNNotification,
                              withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
    done([.sound])
  }

  // a click on the notification opens the question
  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive r: UNNotificationResponse,
                              withCompletionHandler done: @escaping () -> Void) {
    DispatchQueue.main.async {
      NSApp.activate(ignoringOtherApps: true)
      self.window.makeKeyAndOrderFront(nil)
      if self.showingWeb {
        self.webView.evaluateJavaScript("location.hash = '#/live'; setTimeout(function () { var b = document.getElementById('attn-answer'); if (b && !b.hidden) b.click(); }, 150);", completionHandler: nil)
      }
    }
    done()
  }

  @objc func printPage() {
    guard showingWeb else { return }
    let info = NSPrintInfo.shared.copy() as! NSPrintInfo
    let op = webView.printOperation(with: info)
    op.view?.frame = webView.bounds
    op.showsPrintPanel = true
    op.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
  }

  // MARK: menu actions

  @objc func reload() { if showingWeb { webView.reload() } else { retry() } }
  @objc func zoomIn() { webView.pageZoom = min(webView.pageZoom + 0.1, 3) }
  @objc func zoomOut() { webView.pageZoom = max(webView.pageZoom - 0.1, 0.5) }
  @objc func zoomReset() { webView.pageZoom = 1 }
  @objc func goNew() { go("#/new") }
  @objc func goLibrary() { go("#/library") }
  func go(_ hash: String) {
    window.makeKeyAndOrderFront(nil)
    if showingWeb { webView.evaluateJavaScript("location.hash = '\(hash)'", completionHandler: nil) }
  }
  @objc func about() {
    NSApp.orderFrontStandardAboutPanel(options: [
      .applicationName: "Local Research Agents",
      .applicationVersion: "", .version: "",
      .credits: NSAttributedString(string: "Local research team", attributes: [
        .font: NSFont.systemFont(ofSize: 12), .foregroundColor: NSColor.labelColor,
      ]),
    ])
  }

  func buildMenus() {
    let main = NSMenu()
    func add(_ title: String, _ items: [NSMenuItem]) {
      let top = NSMenuItem(); main.addItem(top)
      let m = NSMenu(title: title); items.forEach { m.addItem($0) }
      top.submenu = m
    }
    func item(_ t: String, _ a: Selector?, _ k: String = "", _ mods: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) -> NSMenuItem {
      let i = NSMenuItem(title: t, action: a, keyEquivalent: k)
      i.keyEquivalentModifierMask = mods
      if let target { i.target = target }
      return i
    }
    let sep = { NSMenuItem.separator() }
    add("Local Research Agents", [
      item("About Local Research Agents", #selector(about), target: self), sep(),
      item("Hide Local Research Agents", #selector(NSApplication.hide(_:)), "h"),
      item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
      item("Show All", #selector(NSApplication.unhideAllApplications(_:))), sep(),
      item("Quit Local Research Agents", #selector(NSApplication.terminate(_:)), "q"),
    ])
    add("File", [
      item("Print…", #selector(printPage), "p", target: self),
      sep(),
      item("Close Window", #selector(NSWindow.performClose(_:)), "w"),
    ])
    add("Edit", [
      item("Undo", Selector(("undo:")), "z"),
      item("Redo", Selector(("redo:")), "z", [.command, .shift]), sep(),
      item("Cut", #selector(NSText.cut(_:)), "x"),
      item("Copy", #selector(NSText.copy(_:)), "c"),
      item("Paste", #selector(NSText.paste(_:)), "v"),
      item("Select All", #selector(NSText.selectAll(_:)), "a"),
    ])
    add("View", [
      item("Reload", #selector(reload), "r", target: self), sep(),
      item("Actual Size", #selector(zoomReset), "0", target: self),
      item("Zoom In", #selector(zoomIn), "+", target: self),
      item("Zoom Out", #selector(zoomOut), "-", target: self), sep(),
      item("Toggle Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
    ])
    add("Go", [
      item("New Research", #selector(goNew), "n", target: self),
      item("Library", #selector(goLibrary), "l", target: self),
    ])
    add("Window", [
      item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
      item("Zoom", #selector(NSWindow.performZoom(_:))),
    ])
    NSApp.mainMenu = main
    NSApp.windowsMenu = main.items.last?.submenu
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
