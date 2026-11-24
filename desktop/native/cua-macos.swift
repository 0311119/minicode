import AppKit
import ApplicationServices
import CoreGraphics
import Darwin

private let cuaImplementation = "minicode-macos"

private func cuaEmit(_ value: [String: Any]) {
    do {
        let bytes = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
        FileHandle.standardOutput.write(bytes)
        FileHandle.standardOutput.write(Data([10]))
    } catch {
        FileHandle.standardError.write(Data("Native Computer Use response encoding failed: \(error)\n".utf8))
        exit(EXIT_FAILURE)
    }
}

private func cuaReady() -> [String: Any] {
    #if arch(arm64)
    let architecture = "arm64"
    #else
    let architecture = "x86_64"
    #endif
    return ["ready": true, "implementation": cuaImplementation, "platform": "darwin",
            "pid": getpid(), "parentPid": getppid(), "architecture": architecture]
}

private struct CuaArguments: Decodable {
    let window_id: String?
    let target: String?
    let text: String?
    let keys: [String]?
    let x: Double?
    let y: Double?
    let button: String?
    let click_count: Int?
    let delta: Int32?

    var windowNumber: UInt32 {
        get throws {
            guard let value = window_id.flatMap({ UInt32($0) }) else {
                throw CaptureFailure("Computer Use requires an exact returned window_id.")
            }
            return value
        }
    }
}

private struct CuaRequest: Decodable {
    let id: Int
    let method: String
    let args: CuaArguments
}

private struct ProcessIdentity: Equatable {
    let processId: Int32
    let created: TimeInterval
    let executable: String
    let bundleIdentifier: String
    let name: String

    var dictionary: [String: Any] {
        ["pid": processId, "created": created, "executable": executable,
         "bundle_id": bundleIdentifier, "app_id": bundleIdentifier, "name": name]
    }
}

private struct CoordinateSpace {
    let frame: CGRect
    let width: Int
    let height: Int
}

private final class PinnedWindow {
    let windowNumber: UInt32
    let identity: ProcessIdentity
    var accessibilityWindow: AXUIElement?
    var coordinates: CoordinateSpace?

    init(_ windowNumber: UInt32, _ identity: ProcessIdentity) {
        self.windowNumber = windowNumber
        self.identity = identity
    }
}

private final class CuaRuntime {
    private var pins: [String: PinnedWindow] = [:]
    private var requests: [Int: Task<Void, Never>] = [:]
    private var pressedKeys: [CGKeyCode: (Int32, CGEvent)] = [:]
    private var pressedButtons: [CGMouseButton: (Int32, CGEvent)] = [:]
    private let eventSource = CGEventSource(stateID: .privateState)!
    private var closed = false

    private func windowRecord(_ windowNumber: UInt32) throws -> [String: Any] {
        guard let records = CGWindowListCopyWindowInfo(.optionIncludingWindow, windowNumber) as? [[String: Any]],
              let record = records.first(where: {
                  ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value == windowNumber
              }) else { throw CaptureFailure("The selected macOS window no longer exists.") }
        return record
    }

    private func identity(_ record: [String: Any]) throws -> ProcessIdentity {
        guard let pid = (record[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
              let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated,
              let executable = app.executableURL?.path,
              let bundleIdentifier = app.bundleIdentifier,
              let name = app.localizedName else {
            throw CaptureFailure("The selected window has no live macOS application identity.")
        }
        var processInfo = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &processInfo, size) == size else {
            throw CaptureFailure("macOS did not return the original application's kernel process identity (errno \(errno)).")
        }
        let created = Double(processInfo.pbi_start_tvsec) + Double(processInfo.pbi_start_tvusec) / 1_000_000
        return ProcessIdentity(processId: pid, created: created, executable: executable,
                               bundleIdentifier: bundleIdentifier, name: name)
    }

    private func bounds(_ frame: CGRect) -> [String: Double] {
        ["x": Double(frame.minX), "y": Double(frame.minY),
         "width": Double(frame.width), "height": Double(frame.height)]
    }

    private func summary(_ windowNumber: UInt32) throws -> [String: Any] {
        let record = try windowRecord(windowNumber)
        let current = try identity(record)
        var value: [String: Any] = ["title": record[kCGWindowName as String] as Any? ?? NSNull(),
                                   "bounds": bounds(try nativeWindowFrame(record))]
        if let app = NSRunningApplication(processIdentifier: current.processId),
           let icon = nativeApplicationIcon(app) { value["icon_data_url"] = icon }
        return value
    }

    private func windows() throws -> [[String: Any]] {
        guard let records = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                        kCGNullWindowID) as? [[String: Any]] else {
            throw CaptureFailure("macOS did not return its visible application windows.")
        }
        var result: [[String: Any]] = []
        for record in records where (record[kCGWindowLayer as String] as? NSNumber)?.intValue == 0 {
            guard let pid = (record[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
                  let app = NSRunningApplication(processIdentifier: pid), app.activationPolicy == .regular,
                  let bundleIdentifier = app.bundleIdentifier,
                  let number = (record[kCGWindowNumber as String] as? NSNumber)?.uint32Value else { continue }
            result.append(["window_id": String(number), "pid": pid, "bundle_id": bundleIdentifier,
                           "app": app.localizedName as Any? ?? NSNull(),
                           "title": record[kCGWindowName as String] as Any? ?? NSNull(),
                           "bounds": bounds(try nativeWindowFrame(record))])
        }
        return result
    }

    private func checkTarget(_ args: CuaArguments) throws -> PinnedWindow {
        guard let token = args.target, let pin = pins[token], pin.windowNumber == (try args.windowNumber) else {
            throw CaptureFailure("The original macOS window target was destroyed or replaced.")
        }
        let record = try windowRecord(pin.windowNumber)
        guard try identity(record) == pin.identity else {
            throw CaptureFailure("The original macOS window or process identity has changed.")
        }
        if let original = pin.accessibilityWindow {
            guard AXIsProcessTrusted() else { throw CaptureFailure("macOS Accessibility permission was revoked.") }
            let current = try resolveNativeWindow(processId: pin.identity.processId, windowNumber: pin.windowNumber)
            guard CFEqual(current.window, original) else {
                throw CaptureFailure("The original Accessibility window was destroyed or replaced.")
            }
        }
        return pin
    }

    private func accessibilityPermission() async throws {
        if !AXIsProcessTrusted() {
            let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
            _ = AXIsProcessTrustedWithOptions(options)
        }
        if !CGPreflightPostEventAccess() { _ = CGRequestPostEventAccess() }
        let started = ProcessInfo.processInfo.systemUptime
        while !AXIsProcessTrusted() || !CGPreflightPostEventAccess() {
            try Task.checkCancellation()
            if ProcessInfo.processInfo.systemUptime - started >= 120 {
                throw CaptureFailure("Allow Accessibility for MiniCode's native Computer Use receiver in System Settings.")
            }
            try await Task.sleep(nanoseconds: 250_000_000)
        }
    }

    private func screenPermission() async throws {
        if !CGPreflightScreenCaptureAccess() { _ = CGRequestScreenCaptureAccess() }
        let started = ProcessInfo.processInfo.systemUptime
        while !CGPreflightScreenCaptureAccess() {
            try Task.checkCancellation()
            if ProcessInfo.processInfo.systemUptime - started >= 120 {
                throw CaptureFailure("Allow Screen Recording for MiniCode's native Computer Use receiver in System Settings.")
            }
            try await Task.sleep(nanoseconds: 250_000_000)
        }
    }

    private func approvedWindow(_ args: CuaArguments) throws -> (PinnedWindow, AXUIElement) {
        let pin = try checkTarget(args)
        guard let window = pin.accessibilityWindow else {
            throw CaptureFailure("The selected macOS window has not been authorized.")
        }
        return (pin, window)
    }

    private func isFocused(_ pin: PinnedWindow, _ window: AXUIElement) throws -> Bool {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pin.identity.processId else { return false }
        guard let focused = try attribute(AXUIElementCreateApplication(pin.identity.processId), kAXFocusedWindowAttribute) else {
            return false
        }
        return CFEqual(focused, window)
    }

    private func focus(_ args: CuaArguments) async throws {
        let (pin, window) = try approvedWindow(args)
        if try isFocused(pin, window) { return }
        let app = NSRunningApplication(processIdentifier: pin.identity.processId)!
        guard app.activate(options: [.activateIgnoringOtherApps]) else {
            throw CaptureFailure("macOS did not activate the selected application.")
        }
        let raised = AXUIElementPerformAction(window, kAXRaiseAction as CFString)
        guard raised == .success else {
            throw CaptureFailure("macOS could not raise the selected window (\(raised.rawValue)).")
        }
        let started = ProcessInfo.processInfo.systemUptime
        while !(try isFocused(pin, window)) {
            try Task.checkCancellation()
            _ = try checkTarget(args)
            if ProcessInfo.processInfo.systemUptime - started >= 2 {
                throw CaptureFailure("macOS did not grant foreground input to the exact selected window.")
            }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
    }

    private func checkInputTarget(_ args: CuaArguments) throws -> PinnedWindow {
        try Task.checkCancellation()
        let (pin, window) = try approvedWindow(args)
        guard CGPreflightPostEventAccess() else { throw CaptureFailure("macOS input permission was revoked.") }
        guard try isFocused(pin, window) else {
            throw CaptureFailure("Foreground changed before the selected macOS window's input could be sent.")
        }
        return pin
    }

    private func point(_ args: CuaArguments, _ pin: PinnedWindow) throws -> CGPoint {
        guard let coordinates = pin.coordinates else {
            throw CaptureFailure("Take a screenshot of the selected window before using image coordinates.")
        }
        guard try nativeWindowFrame(windowRecord(pin.windowNumber)) == coordinates.frame else {
            throw CaptureFailure("The selected window moved or resized; take another screenshot before sending coordinates.")
        }
        guard let x = args.x, let y = args.y, x >= 0, y >= 0,
              x < Double(coordinates.width), y < Double(coordinates.height) else {
            throw CaptureFailure("Input coordinates must remain inside the selected window image.")
        }
        return CGPoint(x: coordinates.frame.minX + CGFloat(x) * coordinates.frame.width / CGFloat(coordinates.width),
                       y: coordinates.frame.minY + CGFloat(y) * coordinates.frame.height / CGFloat(coordinates.height))
    }

    private func post(_ event: CGEvent, _ args: CuaArguments) throws {
        let pin = try checkInputTarget(args)
        event.postToPid(pin.identity.processId)
    }

    @discardableResult
    private func releasePressedInput() -> Int {
        let count = pressedKeys.count + pressedButtons.count
        for (_, (pid, event)) in pressedKeys { event.postToPid(pid) }
        for (_, (pid, event)) in pressedButtons { event.postToPid(pid) }
        pressedKeys.removeAll()
        pressedButtons.removeAll()
        return count
    }

    private func typeText(_ text: String, _ args: CuaArguments) async throws {
        let units = Array(text.utf16)
        var position = 0
        while position < units.count {
            var end = min(position + 20, units.count)
            if end < units.count && (0xD800...0xDBFF).contains(units[end - 1]) { end -= 1 }
            let segment = Array(units[position..<end])
            let down = CGEvent(keyboardEventSource: eventSource, virtualKey: 0, keyDown: true)!
            let up = CGEvent(keyboardEventSource: eventSource, virtualKey: 0, keyDown: false)!
            for event in [down, up] {
                event.flags = []
                segment.withUnsafeBufferPointer {
                    event.keyboardSetUnicodeString(stringLength: $0.count, unicodeString: $0.baseAddress)
                }
            }
            let pid = try checkInputTarget(args).identity.processId
            pressedKeys[0] = (pid, up)
            try post(down, args)
            try post(up, args)
            pressedKeys.removeValue(forKey: 0)
            position = end
            await Task.yield()
        }
    }

    private func keypress(_ names: [String], _ args: CuaArguments) async throws {
        let codes: [String: CGKeyCode] = ["A":0,"S":1,"D":2,"F":3,"H":4,"G":5,"Z":6,"X":7,"C":8,"V":9,
            "B":11,"Q":12,"W":13,"E":14,"R":15,"Y":16,"T":17,"1":18,"2":19,"3":20,"4":21,"6":22,"5":23,
            "9":25,"7":26,"8":28,"0":29,"O":31,"U":32,"I":34,"P":35,"L":37,"J":38,"K":40,"N":45,"M":46,
            "ENTER":36,"TAB":48,"SPACE":49,"BACKSPACE":51,"ESC":53,"META":55,"CMD":55,"COMMAND":55,
            "SHIFT":56,"ALT":58,"OPTION":58,"CTRL":59,"CONTROL":59,"HOME":115,"PAGEUP":116,
            "DELETE":117,"END":119,"PAGEDOWN":121,"LEFT":123,"RIGHT":124,"DOWN":125,"UP":126]
        let modifiers: [CGKeyCode: CGEventFlags] = [55:.maskCommand, 56:.maskShift, 58:.maskAlternate, 59:.maskControl]
        let keys = try names.map { name -> CGKeyCode in
            guard let code = codes[name.uppercased()] else { throw CaptureFailure("Unsupported macOS key: \(name).") }
            return code
        }
        guard Set(keys).count == keys.count else { throw CaptureFailure("A macOS key chord must use each key once.") }
        var flags: CGEventFlags = []
        for code in keys {
            if let modifier = modifiers[code] { flags.insert(modifier) }
            let down = CGEvent(keyboardEventSource: eventSource, virtualKey: code, keyDown: true)!
            let up = CGEvent(keyboardEventSource: eventSource, virtualKey: code, keyDown: false)!
            down.flags = flags
            up.flags = modifiers[code].map { flags.subtracting($0) } ?? flags
            if modifiers[code] != nil { down.type = .flagsChanged; up.type = .flagsChanged }
            pressedKeys[code] = (try checkInputTarget(args).identity.processId, up)
            try post(down, args)
            await Task.yield()
        }
        for code in keys.reversed() {
            if let modifier = modifiers[code] { flags.subtract(modifier) }
            let up = pressedKeys[code]!.1
            up.flags = flags
            try post(up, args)
            pressedKeys.removeValue(forKey: code)
            await Task.yield()
        }
    }

    private func input(_ request: CuaRequest) async throws {
        let args = request.args
        try await focus(args)
        defer { releasePressedInput() }
        switch request.method {
        case "focus": _ = try checkInputTarget(args)
        case "type_text":
            guard let text = args.text else { throw CaptureFailure("The type operation requires text.") }
            try await typeText(text, args)
        case "keypress":
            guard let keys = args.keys else { throw CaptureFailure("The keypress operation requires keys.") }
            try await keypress(keys, args)
        case "move", "click", "scroll":
            let pin = try checkInputTarget(args)
            let location = try point(args, pin)
            let move = CGEvent(mouseEventSource: eventSource, mouseType: .mouseMoved,
                               mouseCursorPosition: location, mouseButton: .left)!
            move.flags = []
            try post(move, args)
            if request.method == "click" {
                let clickCount = args.click_count ?? 1
                guard clickCount > 0 else { throw CaptureFailure("The click operation requires a positive click_count.") }
                let buttons: [String: (CGMouseButton, CGEventType, CGEventType)] = [
                    "left": (.left, .leftMouseDown, .leftMouseUp), "right": (.right, .rightMouseDown, .rightMouseUp),
                    "middle": (.center, .otherMouseDown, .otherMouseUp)]
                guard let (button, downType, upType) = buttons[args.button ?? "left"] else {
                    throw CaptureFailure("Unsupported macOS mouse button.")
                }
                for count in 1...clickCount {
                    let down = CGEvent(mouseEventSource: eventSource, mouseType: downType,
                                       mouseCursorPosition: location, mouseButton: button)!
                    let up = CGEvent(mouseEventSource: eventSource, mouseType: upType,
                                     mouseCursorPosition: location, mouseButton: button)!
                    down.flags = []; up.flags = []
                    down.setIntegerValueField(.mouseEventClickState, value: Int64(count))
                    up.setIntegerValueField(.mouseEventClickState, value: Int64(count))
                    pressedButtons[button] = (pin.identity.processId, up)
                    try post(down, args)
                    try post(up, args)
                    pressedButtons.removeValue(forKey: button)
                    await Task.yield()
                }
            } else if request.method == "scroll" {
                guard let delta = args.delta else { throw CaptureFailure("The scroll operation requires delta.") }
                let event = CGEvent(scrollWheelEvent2Source: eventSource, units: .pixel, wheelCount: 1,
                                    wheel1: delta, wheel2: 0, wheel3: 0)!
                event.location = location
                event.flags = []
                try post(event, args)
            }
        default: throw CaptureFailure("Unsupported native input operation: \(request.method).")
        }
    }

    private func dispatch(_ request: CuaRequest) async throws -> Any {
        let args = request.args
        switch request.method {
        case "list_windows": return try windows()
        case "identity": return try identity(windowRecord(args.windowNumber)).dictionary
        case "summary": return try summary(args.windowNumber)
        case "pin":
            let number = try args.windowNumber
            pins[args.target!] = PinnedWindow(number, try identity(windowRecord(number)))
        case "check_pin": _ = try checkTarget(args)
        case "unpin":
            guard let token = args.target, pins[token]?.windowNumber == (try args.windowNumber) else {
                throw CaptureFailure("The original macOS target nonce does not belong to this window.")
            }
            pins.removeValue(forKey: token)
        case "authorize":
            let pin = try checkTarget(args)
            try await accessibilityPermission()
            _ = try checkTarget(args)
            pin.accessibilityWindow = try resolveNativeWindow(processId: pin.identity.processId,
                                                              windowNumber: pin.windowNumber).window
        case "get_state":
            let (pin, window) = try approvedWindow(args)
            return ["title": try attribute(window, kAXTitleAttribute) as Any? ?? NSNull(),
                    "bounds": bounds(try nativeWindowFrame(windowRecord(pin.windowNumber))),
                    "axTree": try AccessibilityTree().read(window) as Any? ?? NSNull()]
        case "screenshot":
            let (pin, _) = try approvedWindow(args)
            try await screenPermission()
            _ = try checkTarget(args)
            let image = try await captureNativeWindow(processId: pin.identity.processId, windowNumber: pin.windowNumber)
            _ = try checkTarget(args)
            pin.coordinates = CoordinateSpace(frame: image.frame, width: image.width, height: image.height)
            return ["mimeType": "image/png", "data": image.png.base64EncodedString(),
                    "width": image.width, "height": image.height]
        default: try await input(request)
        }
        return NSNull()
    }

    func handle(_ request: CuaRequest) {
        if closed { return }
        let task = Task { @MainActor in
            do {
                let result = try await dispatch(request)
                if !closed { cuaEmit(["id": request.id, "result": result]) }
            } catch {
                if !closed { cuaEmit(["id": request.id, "error": String(describing: error)]) }
            }
            requests.removeValue(forKey: request.id)
        }
        requests[request.id] = task
    }

    func close(_ reason: String) {
        if closed { return }
        closed = true
        let cancelled = requests.count
        for (id, task) in requests {
            task.cancel()
            cuaEmit(["id": id, "error": "Original native receiving process closed: \(reason)."])
        }
        requests.removeAll()
        let releaseEvents = releasePressedInput()
        pins.removeAll()
        cuaEmit(["nativeClosed": true, "implementation": cuaImplementation, "pid": getpid(),
                 "parentPid": getppid(), "reason": reason, "cancelledRequestCount": cancelled,
                 "releaseEventCount": releaseEvents, "remainingTargetCount": pins.count])
        NSApplication.shared.terminate(nil)
    }
}

@main
private struct CuaMain {
    static func main() {
        if CommandLine.arguments == [CommandLine.arguments[0], "--probe"] {
            cuaEmit(cuaReady())
            return
        }
        let application = NSApplication.shared
        application.setActivationPolicy(.prohibited)
        let runtime = CuaRuntime()
        let originalParent = getppid()
        let parentWatch = DispatchSource.makeTimerSource(queue: .main)
        parentWatch.schedule(deadline: .now() + .milliseconds(250), repeating: .milliseconds(250))
        parentWatch.setEventHandler {
            if getppid() != originalParent { runtime.close("original parent process exited") }
        }
        parentWatch.resume()
        var signals: [DispatchSourceSignal] = []
        for number in [SIGTERM, SIGINT] {
            signal(number, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
            source.setEventHandler { runtime.close("original receiving process terminated") }
            source.resume()
            signals.append(source)
        }
        cuaEmit(cuaReady())
        DispatchQueue.global(qos: .userInitiated).async {
            while let line = readLine() {
                do {
                    let request = try JSONDecoder().decode(CuaRequest.self, from: Data(line.utf8))
                    DispatchQueue.main.async { runtime.handle(request) }
                } catch {
                    FileHandle.standardError.write(Data("Native Computer Use request decoding failed: \(error)\n".utf8))
                    DispatchQueue.main.async { runtime.close("native request decoding failed") }
                    return
                }
            }
            DispatchQueue.main.async { runtime.close("original receiving input closed") }
        }
        application.run()
        parentWatch.cancel()
        for source in signals { source.cancel() }
    }
}
