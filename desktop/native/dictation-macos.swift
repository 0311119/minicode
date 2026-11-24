import AppKit
import ApplicationServices
import CoreGraphics
import Darwin

struct DictationShortcut: Decodable {
    let keyCode: CGKeyCode
    let modifiers: UInt
    let bare: Bool
}

struct DictationTargetReference: Decodable { let id: String }

struct DictationFailure: Error, CustomStringConvertible {
    let description: String
    let code: String
    init(_ message: String, code: String) { description = message; self.code = code }
}

struct DictationRequest: Decodable {
    let id: String
    let op: String
    let hold: DictationShortcut?
    let toggle: DictationShortcut?
    let value: Bool?
    let hotkey: String?
    let permission: String?
    let target: DictationTargetReference?
    let text: String?
}

struct DictationNativeTarget {
    let id: String
    let application: NSRunningApplication
    let window: AXUIElement
    let element: AXUIElement
    let windowNumber: UInt32

    var metadata: [String: Any] {
        ["id": id, "pid": application.processIdentifier, "windowNumber": windowNumber]
    }
}

func dictationEmit(_ value: [String: Any]) {
    do {
        let bytes = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
        FileHandle.standardOutput.write(bytes)
        FileHandle.standardOutput.write(Data([10]))
    } catch {
        FileHandle.standardError.write(Data("Dictation event encoding failed: \(error)\n".utf8))
        exit(EXIT_FAILURE)
    }
}

final class DictationRuntime {
    private var eventTap: CFMachPort?
    private var eventSource: CFRunLoopSource?
    private var shortcuts: [String: DictationShortcut] = [:]
    private var pressed: Set<String> = []
    private var ignoreUntilUp: Set<String> = []
    private var nonModifierKeys: Set<CGKeyCode> = []
    private var fnPressed = false
    private var suspended = false
    private var capturing = false
    private var capturedModifiers: UInt = 0
    private var setupFocused = false
    private var setupFnPressed = false
    private var targets: [String: DictationNativeTarget] = [:]
    private var activeTarget: DictationNativeTarget?
    private var clipboardAtStop: Int?
    private var stoppedAt: TimeInterval?
    private var insertionTask: Task<Void, Never>?

    private func permissions() -> [String: Any] {
        ["inputMonitoring": CGPreflightListenEventAccess() ? "granted" : "denied",
         "accessibility": AXIsProcessTrusted(), "listenerStatus": listenerStatus()]
    }

    private func listenerStatus() -> String {
        if shortcuts.isEmpty { return "disabled" }
        if !CGPreflightListenEventAccess() || !AXIsProcessTrusted() { return "permission-denied" }
        return eventTap.map { CGEvent.tapIsEnabled(tap: $0) } == true ? "ready" : "stopped"
    }

    private func modifierBit(_ key: CGKeyCode) -> UInt {
        switch key {
        case 58, 61: return 1
        case 59, 62: return 2
        case 56, 60: return 4
        case 55, 54: return 8
        case 63: return 16
        default: return 0
        }
    }

    private func modifierMask(_ flags: CGEventFlags, functionDown: Bool) -> UInt {
        return (flags.contains(.maskAlternate) ? 1 : 0)
            | (flags.contains(.maskControl) ? 2 : 0)
            | (flags.contains(.maskShift) ? 4 : 0)
            | (flags.contains(.maskCommand) ? 8 : 0)
            | (functionDown ? 16 : 0)
    }

    private func keyIsDown(_ key: CGKeyCode) -> Bool {
        if key == 63 { return fnPressed }
        let pair: [CGKeyCode]
        switch modifierBit(key) {
        case 1: pair = [58, 61]
        case 2: pair = [59, 62]
        case 4: pair = [56, 60]
        case 8: pair = [55, 54]
        default: pair = [key]
        }
        return pair.contains { CGEventSource.keyState(.combinedSessionState, key: $0) }
    }

    private func cancelPressed() {
        for hotkey in pressed { dictationEmit(["kind": "key", "hotkey": hotkey, "phase": "cancel"]) }
        pressed.removeAll()
        if setupFnPressed { dictationEmit(["kind": "setup-key", "phase": "cancel"]) }
        setupFnPressed = false
    }

    private func removeMonitor() {
        cancelPressed()
        if let tap = eventTap { CGEvent.tapEnable(tap: tap, enable: false); CFMachPortInvalidate(tap) }
        if let source = eventSource { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
        eventTap = nil; eventSource = nil
    }

    private func ensureMonitor() throws {
        if eventTap.map({ CGEvent.tapIsEnabled(tap: $0) }) == true { return }
        removeMonitor()
        guard CGPreflightListenEventAccess() else {
            throw DictationFailure("Allow Input Monitoring for MiniCode in System Settings to use dictation shortcuts.", code: "permissions-required")
        }
        let mask = CGEventMask((1 << CGEventType.flagsChanged.rawValue)
                              | (1 << CGEventType.keyDown.rawValue) | (1 << CGEventType.keyUp.rawValue))
        let callback: CGEventTapCallBack = { _, type, event, pointer in
            Unmanaged<DictationRuntime>.fromOpaque(pointer!).takeUnretainedValue().receive(type, event)
            return Unmanaged.passUnretained(event)
        }
        guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
                                          options: .listenOnly, eventsOfInterest: mask, callback: callback,
                                          userInfo: Unmanaged.passUnretained(self).toOpaque()) else {
            throw CaptureFailure("macOS could not register the dictation shortcut monitor.")
        }
        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)!
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        eventTap = tap; eventSource = source
        guard CGEvent.tapIsEnabled(tap: tap) else { throw CaptureFailure("The dictation shortcut monitor did not become ready.") }
        fnPressed = CGEventSource.keyState(.combinedSessionState, key: 63)
    }

    private func frontmostTarget() throws -> DictationNativeTarget {
        guard AXIsProcessTrusted() else { throw CaptureFailure("Accessibility permission is required to retain the dictation input target.") }
        guard let app = NSWorkspace.shared.frontmostApplication, !app.isTerminated else {
            throw CaptureFailure("The dictation input application is no longer available.")
        }
        let application = AXUIElementCreateApplication(app.processIdentifier)
        guard let window = try attribute(application, kAXFocusedWindowAttribute),
              let element = try attribute(application, kAXFocusedUIElementAttribute) else {
            throw CaptureFailure("The dictation input application did not expose its focused window and input.")
        }
        let focusedWindow = window as! AXUIElement
        guard let frame = try accessibilityWindowFrame(focusedWindow),
              let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            throw CaptureFailure("macOS did not return the focused dictation window.")
        }
        let title = try attribute(focusedWindow, kAXTitleAttribute) as? String
        let matching = try windows.filter { candidate in
            guard (candidate[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == app.processIdentifier,
                  (candidate[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
                  try nativeWindowFrame(candidate) == frame else { return false }
            let candidateTitle = candidate[kCGWindowName as String] as? String
            return title == nil || candidateTitle == nil || candidateTitle == title
        }
        guard matching.count == 1, let number = matching[0][kCGWindowNumber as String] as? NSNumber else {
            throw CaptureFailure("macOS could not identify the focused dictation window uniquely.")
        }
        let target = DictationNativeTarget(id: UUID().uuidString, application: app, window: focusedWindow,
                                           element: element as! AXUIElement, windowNumber: number.uint32Value)
        targets[target.id] = target
        return target
    }

    private func press(_ hotkey: String, matchesEvent: Bool = false) throws -> Bool {
        guard !suspended, !capturing, !setupFocused, !pressed.contains(hotkey),
              let shortcut = shortcuts[hotkey] else { return false }
        if !matchesEvent {
            let flags = CGEventSource.flagsState(.combinedSessionState)
            let functionDown = flags.contains(.maskSecondaryFn)
            let down = shortcut.keyCode == 63 ? functionDown : keyIsDown(shortcut.keyCode)
            let expected = shortcut.modifiers | (shortcut.bare ? modifierBit(shortcut.keyCode) : 0)
            guard down, modifierMask(flags, functionDown: functionDown) == expected else { return false }
        }
        let target = try activeTarget ?? frontmostTarget()
        pressed.insert(hotkey)
        dictationEmit(["kind": "key", "hotkey": hotkey, "phase": "down", "target": target.metadata])
        return true
    }

    private func receive(_ type: CGEventType, _ event: CGEvent) {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            cancelPressed()
            let denied = !CGPreflightListenEventAccess()
            dictationEmit(["kind": "listener", "status": denied ? "permission-denied" : "stopped",
                           "error": denied ? "Input Monitoring permission was revoked." : "The dictation shortcut monitor was stopped by macOS."])
            return
        }
        let key = CGKeyCode(event.getIntegerValueField(.keyboardEventKeycode))
        let bit = modifierBit(key)
        if type == .flagsChanged && key == 63 { fnPressed = event.flags.contains(.maskSecondaryFn) }
        if type == .keyDown && bit == 0 { nonModifierKeys.insert(key) }
        if type == .keyUp { nonModifierKeys.remove(key) }
        let modifiers = modifierMask(event.flags, functionDown: fnPressed)
        if capturing {
            if key == 53 && type == .keyDown { dictationEmit(["kind": "capture", "cancelled": true]); return }
            if type == .flagsChanged {
                if modifiers > 0 { capturedModifiers |= modifiers }
                if capturedModifiers > 0 && (modifiers & bit) == 0 {
                    dictationEmit(["kind": "capture", "keyCode": key, "modifiers": capturedModifiers & ~bit, "bare": true])
                    capturedModifiers = 0
                }
            } else if type == .keyDown && event.getIntegerValueField(.keyboardEventAutorepeat) == 0 {
                dictationEmit(["kind": "capture", "keyCode": key, "modifiers": modifiers, "bare": false])
            }
            return
        }
        if setupFocused {
            let matches = fnPressed && modifiers == 16 && nonModifierKeys.isEmpty
            if matches && !setupFnPressed { setupFnPressed = true; dictationEmit(["kind": "setup-key", "phase": "down"]) }
            else if setupFnPressed && !matches {
                setupFnPressed = false
                dictationEmit(["kind": "setup-key", "phase": fnPressed ? "cancel" : "up"])
            }
            return
        }
        if activeTarget != nil && key == 53 && type == .keyDown { dictationEmit(["kind": "escape"]); return }
        for (hotkey, shortcut) in shortcuts {
            let down = keyIsDown(shortcut.keyCode)
            if !down { ignoreUntilUp.remove(hotkey) }
            let expected = shortcut.modifiers | (shortcut.bare ? modifierBit(shortcut.keyCode) : 0)
            let matches = down && modifiers == expected && (!shortcut.bare || nonModifierKeys.isEmpty)
            if pressed.contains(hotkey) && !matches {
                pressed.remove(hotkey)
                if down { ignoreUntilUp.insert(hotkey) }
                dictationEmit(["kind": "key", "hotkey": hotkey, "phase": down ? "cancel" : "up"])
            } else if (shortcut.bare || shortcut.modifiers & 16 != 0) && matches && !pressed.contains(hotkey) && !ignoreUntilUp.contains(hotkey) && !suspended {
                do { _ = try press(hotkey, matchesEvent: true) }
                catch { dictationEmit(["kind": "input-error", "error": String(describing: error)]) }
            }
        }
    }

    private func configure(_ request: DictationRequest) throws -> [String: Any] {
        var next: [String: DictationShortcut] = [:]
        if let hold = request.hold { next["hold"] = hold }
        if let toggle = request.toggle { next["toggle"] = toggle }
        cancelPressed()
        shortcuts = next
        if !next.isEmpty {
            guard AXIsProcessTrusted() else {
                removeMonitor()
                throw DictationFailure("Allow Accessibility for MiniCode in System Settings to insert dictation text.", code: "permissions-required")
            }
            try ensureMonitor()
        }
        ignoreUntilUp = Set(next.compactMap { keyIsDown($0.value.keyCode) ? $0.key : nil })
        if next.isEmpty && !capturing && !setupFocused { removeMonitor() }
        return ["listenerStatus": listenerStatus()]
    }

    private func ownsTarget(_ target: DictationNativeTarget) throws -> Bool {
        guard !target.application.isTerminated, activeTarget?.id == target.id,
              NSWorkspace.shared.frontmostApplication?.processIdentifier == target.application.processIdentifier else { return false }
        let application = AXUIElementCreateApplication(target.application.processIdentifier)
        guard let window = try attribute(application, kAXFocusedWindowAttribute),
              let element = try attribute(application, kAXFocusedUIElementAttribute) else { return false }
        return CFEqual(window, target.window) && CFEqual(element, target.element)
    }

    private func pasteCommand(_ application: AXUIElement) throws -> AXUIElement {
        guard let menuBar = try attribute(application, kAXMenuBarAttribute) else {
            throw CaptureFailure("The dictation input application did not expose its menu bar.")
        }
        let localizedPaste = Bundle(identifier: "com.apple.AppKit")?.localizedString(forKey: "Paste", value: "Paste", table: "MenuCommands") ?? "Paste"
        var stack = [menuBar as! AXUIElement]
        var commands: [AXUIElement] = []
        var visited: [CFHashCode: [AXUIElement]] = [:]
        while let element = stack.popLast() {
            let hash = CFHash(element)
            if visited[hash]?.contains(where: { CFEqual($0, element) }) == true { continue }
            visited[hash, default: []].append(element)
            if try attribute(element, kAXRoleAttribute) as? String == kAXMenuItemRole,
               try attribute(element, kAXEnabledAttribute) as? Bool == true {
                let title = try attribute(element, kAXTitleAttribute) as? String
                if title == "Paste" || title == localizedPaste { return element }
                let character = try attribute(element, kAXMenuItemCmdCharAttribute) as? String
                let modifiers = try attribute(element, kAXMenuItemCmdModifiersAttribute) as? NSNumber
                if character?.lowercased() == "v" && modifiers?.intValue == 0 { commands.append(element) }
            }
            if let children = try attribute(element, kAXChildrenAttribute) as? [AXUIElement] { stack.append(contentsOf: children.reversed()) }
        }
        guard commands.count == 1 else { throw CaptureFailure("The dictation input application did not expose an enabled Paste command.") }
        return commands[0]
    }

    private func clipboardSnapshot(_ clipboard: NSPasteboard) throws -> [[NSPasteboard.PasteboardType: Data]] {
        try (clipboard.pasteboardItems ?? []).map { item in
            var formats: [NSPasteboard.PasteboardType: Data] = [:]
            for type in item.types {
                guard let data = item.data(forType: type) else { throw CaptureFailure("macOS could not preserve clipboard format \(type.rawValue).") }
                formats[type] = data
            }
            return formats
        }
    }

    private func restoreClipboard(_ clipboard: NSPasteboard, snapshot: [[NSPasteboard.PasteboardType: Data]], ownChangeCount: Int) throws {
        guard clipboard.changeCount == ownChangeCount else { return }
        let items = try snapshot.map { formats -> NSPasteboardItem in
            let item = NSPasteboardItem()
            for (type, data) in formats {
                guard item.setData(data, forType: type) else { throw CaptureFailure("macOS could not restore clipboard format \(type.rawValue).") }
            }
            return item
        }
        clipboard.clearContents()
        if !items.isEmpty && !clipboard.writeObjects(items) { throw CaptureFailure("macOS could not restore the previous clipboard contents.") }
    }

    private func insert(_ request: DictationRequest) async throws -> Bool {
        guard let target = activeTarget, request.target?.id == target.id,
              let atStop = clipboardAtStop, let stoppedAt else { return false }
        guard AXIsProcessTrusted() else { throw CaptureFailure("Accessibility permission was revoked before dictation text could be inserted.") }
        guard try ownsTarget(target) else { return false }
        let clipboard = NSPasteboard.general
        guard clipboard.changeCount == atStop else { throw CaptureFailure("The clipboard changed after dictation stopped. The transcript remains in recent recordings.") }
        let snapshot = try clipboardSnapshot(clipboard)
        guard clipboard.changeCount == atStop else { throw CaptureFailure("The clipboard changed while its contents were being preserved.") }
        clipboard.clearContents()
        var ownChangeCount = clipboard.changeCount
        do {
            guard clipboard.setString(request.text!, forType: .string) else { throw CaptureFailure("macOS could not put the dictation transcript on the clipboard.") }
            ownChangeCount = clipboard.changeCount
            let remaining = max(0, 0.150 - (ProcessInfo.processInfo.systemUptime - stoppedAt))
            if remaining > 0 { try await Task.sleep(nanoseconds: UInt64(remaining * 1_000_000_000)) }
            try Task.checkCancellation()
            guard clipboard.changeCount == ownChangeCount else { throw CaptureFailure("The clipboard changed before the dictation transcript was pasted.") }
            guard try ownsTarget(target) else {
                try restoreClipboard(clipboard, snapshot: snapshot, ownChangeCount: ownChangeCount)
                return false
            }
            let command = try pasteCommand(AXUIElementCreateApplication(target.application.processIdentifier))
            let result = AXUIElementPerformAction(command, kAXPressAction as CFString)
            guard result == .success else { throw CaptureFailure("macOS could not activate the dictation target's Paste command (\(result.rawValue)).") }
            await withCheckedContinuation { continuation in
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.700) { continuation.resume() }
            }
            try restoreClipboard(clipboard, snapshot: snapshot, ownChangeCount: ownChangeCount)
            return true
        } catch {
            do { try restoreClipboard(clipboard, snapshot: snapshot, ownChangeCount: ownChangeCount) }
            catch let restoreError { throw CaptureFailure("\(error) Clipboard restoration also failed: \(restoreError)") }
            throw error
        }
    }

    func handle(_ request: DictationRequest) {
        let task = Task { @MainActor in
            do {
                let value: Any
                switch request.op {
                case "permissions": value = permissions()
                case "requestPermission":
                    if request.permission == "inputMonitoring" { _ = CGRequestListenEventAccess() }
                    else if request.permission == "accessibility" {
                        _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
                    } else { throw CaptureFailure("Unsupported dictation permission: \(request.permission ?? "nil").") }
                    if setupFocused && CGPreflightListenEventAccess() { try ensureMonitor() }
                    value = permissions()
                case "configure": value = try configure(request)
                case "press": value = try press(request.hotkey!)
                case "discard":
                    if let target = request.target, activeTarget?.id != target.id { targets.removeValue(forKey: target.id) }
                    value = true
                case "suspend":
                    suspended = request.value!; cancelPressed()
                    ignoreUntilUp = Set(shortcuts.compactMap { keyIsDown($0.value.keyCode) ? $0.key : nil })
                    value = true
                case "capture":
                    if request.value! { try ensureMonitor() }
                    capturing = request.value!; capturedModifiers = 0; cancelPressed()
                    if !capturing && shortcuts.isEmpty && !setupFocused { removeMonitor() }
                    value = true
                case "setup":
                    setupFocused = request.value!; cancelPressed()
                    if setupFocused && CGPreflightListenEventAccess() { try ensureMonitor() }
                    else if !setupFocused && shortcuts.isEmpty && !capturing { removeMonitor() }
                    value = true
                case "active":
                    if request.value! {
                        guard let target = targets[request.target!.id] else { throw CaptureFailure("The initiating dictation input target is no longer available.") }
                        insertionTask?.cancel(); await insertionTask?.value
                        activeTarget = target; clipboardAtStop = nil; stoppedAt = nil
                    } else if activeTarget?.id == request.target?.id {
                        insertionTask?.cancel(); await insertionTask?.value
                        if activeTarget?.id == request.target?.id { activeTarget = nil; clipboardAtStop = nil; stoppedAt = nil }
                    }
                    if request.value == false, let target = request.target { targets.removeValue(forKey: target.id) }
                    value = true
                case "stopped":
                    if activeTarget?.id == request.target?.id { clipboardAtStop = NSPasteboard.general.changeCount; stoppedAt = ProcessInfo.processInfo.systemUptime }
                    value = true
                case "insert": value = try await insert(request)
                case "shutdown":
                    insertionTask?.cancel(); await insertionTask?.value
                    removeMonitor(); targets.removeAll()
                    dictationEmit(["id": request.id, "ok": true, "value": true])
                    NSApplication.shared.terminate(nil)
                    return
                default: throw CaptureFailure("Unknown dictation command: \(request.op).")
                }
                dictationEmit(["id": request.id, "ok": true, "value": value])
            } catch {
                var response: [String: Any] = ["id": request.id, "ok": false, "error": String(describing: error), "listenerStatus": listenerStatus()]
                if let failure = error as? DictationFailure { response["code"] = failure.code }
                dictationEmit(response)
            }
        }
        if request.op == "insert" { insertionTask = task }
    }
}

@main
struct DictationMain {
    static func main() {
        if CommandLine.arguments.contains("--check-permissions") {
            dictationEmit(["inputMonitoring": CGPreflightListenEventAccess() ? "granted" : "denied", "accessibility": AXIsProcessTrusted()])
            return
        }
        let application = NSApplication.shared
        application.setActivationPolicy(.prohibited)
        let runtime = DictationRuntime()
        dictationEmit(["kind": "ready", "listenerStatus": "disabled"])
        DispatchQueue.global(qos: .userInitiated).async {
            while let line = readLine() {
                do {
                    let request = try JSONDecoder().decode(DictationRequest.self, from: Data(line.utf8))
                    DispatchQueue.main.async { runtime.handle(request) }
                } catch {
                    FileHandle.standardError.write(Data("Dictation request decoding failed: \(error)\n".utf8))
                    exit(EXIT_FAILURE)
                }
            }
            DispatchQueue.main.async { application.terminate(nil) }
        }
        application.run()
    }
}
