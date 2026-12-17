// Presses watch keys in the Connect IQ simulator without full-screen control: the key events go straight to the
// simulator's process (CGEvent.postToPid). The simulator reads keys only while it is the active app, so it is
// activated for the presses and the app that was active before gets the focus back afterwards.
//
// Runs as an app of its own (garmin-key.sh builds and starts it), because macOS charges posting events to the app
// that started a process: as a plain command it would need the Accessibility right for the whole Claude app, as an
// app it needs it for itself only.
//
//   garmin-key <key>...    down, up, start, back, menu, or code:<n> for any other virtual key code
//   garmin-key --check     whether the Accessibility right is granted; asks macOS to list the app if it is not
import AppKit
import ApplicationServices
import Foundation

let keys: [String: CGKeyCode] = ["down": 125, "up": 126, "start": 36, "back": 53, "menu": 46]
// How long a key is held, and the pause after it. The simulator drops a press much shorter than the hold.
let hold: useconds_t = 300_000
let pause: useconds_t = 700_000

func fail(_ message: String, _ code: Int32) -> Never {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
    exit(code)
}

func simulatorPid() -> pid_t? {
    let pgrep = Process()
    let out = Pipe()
    pgrep.executableURL = URL(fileURLWithPath: "/usr/bin/pgrep")
    pgrep.arguments = ["-f", "ConnectIQ.app/Contents/MacOS/simulator"]
    pgrep.standardOutput = out
    try? pgrep.run()
    pgrep.waitUntilExit()
    let text = String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    return text.split(separator: "\n").compactMap { pid_t($0) }.first
}

let args = Array(CommandLine.arguments.dropFirst())
let trusted = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue(): true] as CFDictionary)
if args == ["--check"] {
    print(trusted ? "granted" : "not granted")
    exit(trusted ? 0 : 3)
}
if !trusted {
    fail("garmin-key has no Accessibility right: allow it in System Settings > Privacy & Security > Accessibility.", 3)
}
guard let pid = simulatorPid() else { fail("the Connect IQ simulator is not running.", 1) }

let codes: [CGKeyCode] = args.map { arg in
    if arg.hasPrefix("code:"), let code = CGKeyCode(arg.dropFirst(5)) { return code }
    guard let code = keys[arg.lowercased()] else { fail("unknown key \(arg)", 2) }
    return code
}
let previous = NSWorkspace.shared.frontmostApplication
let simulator = NSRunningApplication(processIdentifier: pid)
simulator?.activate()
for _ in 0..<20 where simulator?.isActive != true { usleep(50_000) }
let source = CGEventSource(stateID: .hidSystemState)
for code in codes {
    CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true)!.postToPid(pid)
    usleep(hold)
    CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false)!.postToPid(pid)
    usleep(pause)
}
if let previous, previous.processIdentifier != pid { previous.activate() }
