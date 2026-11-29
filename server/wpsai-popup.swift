import Cocoa
import WebKit

final class PopupAppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler, WKUIDelegate {
    private let targetURL: URL
    private let windowTitle: String
    private var window: NSWindow!
    private var webView: WKWebView!

    init(url: URL, title: String) {
        self.targetURL = url
        self.windowTitle = title
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupEditMenu()

        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "wpsAiPopup")

        let width: CGFloat = 780
        let height: CGFloat = 580

        // Center on the screen currently containing the mouse pointer
        let mouseLoc = NSEvent.mouseLocation
        let screen = NSScreen.screens.first(where: { NSMouseInRect(mouseLoc, $0.frame, false) }) ?? NSScreen.main
        let visibleFrame = screen?.visibleFrame ?? NSRect(x: 100, y: 100, width: 1280, height: 800)
        let originX = visibleFrame.origin.x + (visibleFrame.width - width) / 2.0
        let originY = visibleFrame.origin.y + (visibleFrame.height - height) / 2.0
        let frame = NSRect(x: originX, y: originY, width: width, height: height)

        window = NSWindow(
            contentRect: frame,
            styleMask: [.titled, .closable, .resizable, .miniaturizable],
            backing: .buffered,
            defer: false
        )
        window.title = windowTitle
        window.delegate = self
        window.minSize = NSSize(width: 560, height: 420)
        window.level = .floating
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        window.isReleasedWhenClosed = false

        webView = WKWebView(frame: window.contentView!.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.uiDelegate = self
        window.contentView?.addSubview(webView)

        webView.load(URLRequest(url: targetURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15))

        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }

    private func setupEditMenu() {
        let mainMenu = NSMenu()
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        appMenu.addItem(withTitle: "退出", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu

        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu

        NSApp.mainMenu = mainMenu
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let action = body["action"] as? String else {
            return
        }

        if let text = body["text"] as? String, (action == "copy" || action == "copyAndClose") {
            let pb = NSPasteboard.general
            pb.clearContents()
            pb.setString(text, forType: .string)
        }

        if action == "close" || action == "copyAndClose" {
            NSApp.terminate(nil)
        }
    }

    func webViewDidClose(_ webView: WKWebView) {
        NSApp.terminate(nil)
    }

    func windowWillClose(_ notification: Notification) {
        NSApp.terminate(nil)
    }
}

let args = CommandLine.arguments
guard args.count >= 2, let url = URL(string: args[1]) else {
    fputs("Usage: wpsai-popup <url> [title]\n", stderr)
    exit(2)
}
let title = args.count >= 3 ? args[2] : "WPS AI 改写与翻译"

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = PopupAppDelegate(url: url, title: title)
app.delegate = delegate
app.run()
