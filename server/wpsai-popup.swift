import Cocoa
import WebKit

private let toggleName = Notification.Name("com.inkpulse.toggle")

final class Bubble: NSView {
    var restore: (() -> Void)?
    private var origin = NSPoint.zero
    private var frameOrigin = NSPoint.zero
    override func draw(_ dirtyRect: NSRect) {
        NSColor(red: 0.066, green: 0.45, blue: 0.37, alpha: 1).setFill()
        NSBezierPath(ovalIn: bounds).fill()
        let icon = NSImage(systemSymbolName: "waveform", accessibilityDescription: "展开 InkPulse")
        let config = NSImage.SymbolConfiguration(paletteColors: [.white])
        icon?.withSymbolConfiguration(config)?.draw(in: bounds.insetBy(dx: 12, dy: 12))
    }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        origin = NSEvent.mouseLocation
        frameOrigin = window?.frame.origin ?? .zero
    }
    override func mouseDragged(with event: NSEvent) {
        let p = NSEvent.mouseLocation
        window?.setFrameOrigin(NSPoint(x: frameOrigin.x + p.x - origin.x, y: frameOrigin.y + p.y - origin.y))
    }
    override func mouseUp(with event: NSEvent) {
        let p = NSEvent.mouseLocation
        if hypot(p.x - origin.x, p.y - origin.y) < 4 { restore?() }
    }
}

// Only write through an editable accessibility selection that still matches the captured range.
struct CapturedSelection {
    let element: AXUIElement
    let range: CFTypeRef
    let text: String
    let app: AXUIElement

    static func value(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
        return value
    }
    init?() {
        guard AXIsProcessTrusted(), let owner = NSWorkspace.shared.frontmostApplication else { return nil }
        let app = AXUIElementCreateApplication(owner.processIdentifier)
        guard let focus = Self.value(app, kAXFocusedUIElementAttribute),
              CFGetTypeID(focus) == AXUIElementGetTypeID() else { return nil }
        let element = focus as! AXUIElement
        var editable = DarwinBoolean(false)
        guard AXUIElementIsAttributeSettable(element, kAXSelectedTextAttribute as CFString, &editable) == .success,
              editable.boolValue, let range = Self.value(element, kAXSelectedTextRangeAttribute),
              let text = Self.value(element, kAXSelectedTextAttribute) as? String, !text.isEmpty else { return nil }
        self.app = app
        self.element = element
        self.range = range
        self.text = text
    }
    func replace(_ original: String, with replacement: String) -> Bool {
        guard original == text, let focused = Self.value(app, kAXFocusedUIElementAttribute),
              CFEqual(focused, element), let selection = Self.value(element, kAXSelectedTextRangeAttribute),
              CFEqual(selection, range), Self.value(element, kAXSelectedTextAttribute) as? String == text else { return false }
        return AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute as CFString, replacement as CFString) == .success
    }
}

final class PopupAppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler, WKUIDelegate {
    private let targetURL: URL
    private let windowTitle: String
    private var window: NSWindow!
    private var webView: WKWebView!
    private var statusItem: NSStatusItem?
    private var bubble: NSPanel?
    private var selection: CapturedSelection?

    init(url: URL, title: String) {
        self.targetURL = url
        self.windowTitle = title
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupEditMenu()
        if Bundle.main.bundleIdentifier == "com.inkpulse.assistant" {
            statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
            let button = statusItem?.button
            button?.title = "InkPulse"
            button?.target = self
            button?.action = #selector(showAssistant)
            button?.toolTip = "显示 InkPulse 浮窗"
        }
        if targetURL.query?.contains("quick=") == true {
            selection = CapturedSelection()
        }
        DistributedNotificationCenter.default().addObserver(self, selector: #selector(toggle(_:)),
            name: toggleName, object: String(ProcessInfo.processInfo.processIdentifier))

        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "wpsAiPopup")
        config.mediaTypesRequiringUserActionForPlayback = []
        if selection != nil {
            config.userContentController.addUserScript(WKUserScript(source: "window.inkCanReplace = true",
                injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }

        let width: CGFloat = 590
        let height: CGFloat = 680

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
        window.minSize = NSSize(width: 475, height: 440)
        window.level = .normal
        window.setFrameAutosaveName("InkPulseAssistant")
        if let screen = window.screen ?? NSScreen.main {
            window.setFrame(window.constrainFrameRect(window.frame, to: screen), display: false)
        }
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        window.isReleasedWhenClosed = false

        webView = WKWebView(frame: window.contentView!.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.uiDelegate = self
        window.contentView?.addSubview(webView)

        webView.load(URLRequest(url: targetURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15))

        restore()
    }

    @objc private func toggle(_ note: Notification) {
        if window.isKeyWindow && window.isVisible {
            minimize()
        } else {
            restore()
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        restore()
        return false
    }

    @objc private func showAssistant() { restore() }

    private func restore() {
        guard window != nil else { return }
        if !NSScreen.screens.contains(where: { $0.visibleFrame.intersection(window.frame).width > 100 &&
              $0.visibleFrame.contains(NSPoint(x: window.frame.midX, y: window.frame.maxY - 15)) }) {
            window.center()
        }
        bubble?.orderOut(nil)
        if window.isMiniaturized { window.deminiaturize(nil) }
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }

    private func minimize() {
        if bubble == nil {
            let p = NSPanel(contentRect: NSRect(x: window.frame.maxX - 56, y: window.frame.maxY - 56, width: 48, height: 48),
                            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            p.level = .floating
            p.hidesOnDeactivate = false
            p.isOpaque = false
            p.backgroundColor = .clear
            p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            let view = Bubble(frame: NSRect(x: 0, y: 0, width: 48, height: 48))
            view.restore = { [weak self] in self?.restore() }
            p.contentView = view
            bubble = p
        }
        window.orderOut(nil)
        bubble?.orderFrontRegardless()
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

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.beginSheetModal(for: window) { result in
            completionHandler(result == .OK ? panel.urls : nil)
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let action = body["action"] as? String else {
            return
        }

        let origin = message.frameInfo.securityOrigin
        guard origin.host == targetURL.host, origin.port == targetURL.port, origin.protocol == targetURL.scheme else { return }
        if action == "mini" {
            minimize()
        } else if action == "savePicture", let image = body["image"] as? String,
                  let encoded = image.split(separator: ",").last, let bytes = Data(base64Encoded: String(encoded)),
                  NSImage(data: bytes) != nil {
            let panel = NSSavePanel()
            panel.nameFieldStringValue = image.hasPrefix("data:image/png") ? "InkPulse.png" : "InkPulse.jpg"
            panel.beginSheetModal(for: window) { response in
                if response == .OK, let url = panel.url {
                    do { try bytes.write(to: url, options: .atomic) }
                    catch { NSAlert(error: error).runModal() }
                }
            }
        } else if action == "replaceSelection", message.frameInfo.isMainFrame,
                  let text = body["text"] as? String, let original = body["original"] as? String {
            let ok = selection?.replace(original, with: text) ?? false
            selection = nil
            webView.evaluateJavaScript(ok ? "inkReplacement(true)" : "inkReplacement(false)")
        } else if action == "pinVision" {
            window.level = body["pinned"] as? Bool == true ? .floating : .normal
        } else if action == "hideForCapture" {
            window.orderOut(nil)
        } else if action == "showAfterCapture" {
            NSApp.activate(ignoringOtherApps: true)
            window.makeKeyAndOrderFront(nil)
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
if args.count == 3, args[1] == "--toggle", let pid = Int(args[2]) {
    DistributedNotificationCenter.default().postNotificationName(toggleName, object: String(pid),
        userInfo: nil, deliverImmediately: true)
    exit(0)
}
let installedURL = Bundle.main.object(forInfoDictionaryKey: "InkPulseURL") as? String
// Keep the installed origin and page fixed. Shortcuts supply only the session query.
var target = installedURL ?? (args.count > 1 ? args[1] : "")
if let installedURL, let pos = args.firstIndex(of: "--session-query"), pos + 1 < args.count,
   var components = URLComponents(string: installedURL) {
    components.queryItems = URLComponents(string: "?" + args[pos + 1])?.queryItems
    target = components.string ?? installedURL
}
guard let url = URL(string: target), url.scheme == "http",
      url.host == "127.0.0.1", url.port != nil else {
    fputs("Usage: wpsai-popup <url> [title]\n", stderr)
    exit(2)
}
let title = installedURL == nil && args.count >= 3 ? args[2] : "InkPulse · 全局浮窗"

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = PopupAppDelegate(url: url, title: title)
app.delegate = delegate
app.run()
