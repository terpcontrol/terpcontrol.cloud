#!/usr/bin/env python3
"""Read a device's display and turn its knob over the USB serial port.

Runs inside the firmware build container (python3 and pyserial are there);
`device-console.sh` in the repository root starts it. It speaks the serial
console of firmware/src/serialconsole.cpp - see the comment in serialconsole.h
for the wire format.

Two ways to reach the port:
- directly: open it, ask, close it again. Only while nothing else holds it.
- through `serve`: one process holds the port for good, writes everything the
  device logs to a file and answers the other commands over a unix socket, so
  the log keeps running while the screen is read and the knob turned.
"""

import argparse
import base64
import json
import os
import queue
import random
import socket
import socketserver
import struct
import sys
import threading
import time
import zlib

WIDTH, HEIGHT = 128, 64


# Firmware without the console restarts on any 'r' it reads, so nothing sent may contain one.
ID_ALPHABET = "abcdefghijklmnopqstuvwxyz0123456789"
KEYS = {"l": "<", "<": "<", "r": ">", ">": ">", "p": "p", "h": "h", "w": "w"}


def new_id():
    return "".join(random.choice(ID_ALPHABET) for _ in range(8))


def wire_keys(keys):
    """l3 r p -> w <3 > p; raises ScreenError on a key the knob does not have.

    A dark display takes the first key only to wake up. The leading w wakes it and does
    nothing on a lit one, so the keys asked for are the keys that act."""
    out = ["w"]
    for key in keys:
        if not key or key[0] not in KEYS or not (key[1:] == "" or key[1:].isdigit()):
            raise ScreenError("unknown key %r - use l, r, p, h or w, with a count if wanted (l3)" % key)
        out.append(KEYS[key[0]] + key[1:])
    return " ".join(out)


def mentions(line, request_id):
    parts = line.split(" ", 3)
    return len(parts) >= 2 and parts[0].startswith("@@") and parts[1] == request_id


def finished(line, request_id, want_screen):
    parts = line.split(" ")
    if len(parts) < 2 or parts[1] != request_id:
        return False
    if parts[0] == "@@ERR":
        return True
    if want_screen:
        return parts[0] == "@@DSP" and len(parts) >= 3 and parts[2] == "E"
    return parts[0] == "@@KEY"


def clean(raw):
    """A serial line as text. A log line from another task may sit in front of an answer."""
    text = raw.decode("utf-8", "replace").rstrip("\r\n")
    at = text.find("@@")
    return text[at:] if at > 0 else text


# --- talking to the port directly ---------------------------------------------------------------

def open_port(port, baud):
    import serial
    # DTR and RTS stay as the kernel sets them on open (both asserted together): on the ESP32
    # boards' auto-reset wiring that resets nothing. Dropping one before the other would.
    return serial.Serial(port, baud, timeout=0.2)


def exchange_direct(args, lines, request_id, want_screen, timeout):
    answers = []
    with open_port(args.port, args.baud) as port:
        port.reset_input_buffer()
        port.write(b"\n" + "".join(line + "\n" for line in lines).encode())
        port.flush()
        deadline = time.time() + timeout
        pending = b""
        while time.time() < deadline:
            pending += port.read(4096)
            while b"\n" in pending:
                raw, pending = pending.split(b"\n", 1)
                line = clean(raw)
                if args.show_log:
                    print(line, file=sys.stderr)
                if mentions(line, request_id):
                    answers.append(line)
                    if finished(line, request_id, want_screen):
                        return answers
    return answers


# --- serve: hold the port, log it, answer over a socket -----------------------------------------

class Hub:
    def __init__(self, port, log_file):
        self.port = port
        self.log_file = log_file
        self.write_lock = threading.Lock()
        self.waiters_lock = threading.Lock()
        self.waiters = {}

    def read_forever(self):
        pending = b""
        while True:
            chunk = self.port.read(4096)
            if not chunk:
                continue
            pending += chunk
            while b"\n" in pending:
                raw, pending = pending.split(b"\n", 1)
                line = clean(raw)
                stamped = time.strftime("%Y-%m-%d %H:%M:%S ") + line
                print(stamped, flush=True)
                self.log_file.write(stamped + "\n")
                self.log_file.flush()
                if "@@" in line:
                    with self.waiters_lock:
                        for request_id, inbox in self.waiters.items():
                            if mentions(line, request_id):
                                inbox.put(line)

    def exchange(self, lines, request_id, want_screen, timeout):
        inbox = queue.Queue()
        with self.waiters_lock:
            self.waiters[request_id] = inbox
        try:
            with self.write_lock:
                self.port.write(b"\n" + "".join(line + "\n" for line in lines).encode())
                self.port.flush()
            answers = []
            deadline = time.time() + timeout
            while time.time() < deadline:
                try:
                    line = inbox.get(timeout=max(0.05, deadline - time.time()))
                except queue.Empty:
                    break
                answers.append(line)
                if finished(line, request_id, want_screen):
                    break
            return answers
        finally:
            with self.waiters_lock:
                self.waiters.pop(request_id, None)


def serve(args):
    os.makedirs(os.path.dirname(args.socket), exist_ok=True)
    if os.path.exists(args.socket):
        os.unlink(args.socket)
    port = open_port(args.port, args.baud)
    hub = Hub(port, open(args.log, "a", encoding="utf-8"))

    class Handler(socketserver.StreamRequestHandler):
        def handle(self):
            request = json.loads(self.rfile.readline())
            answers = hub.exchange(request["lines"], request["id"], request["screen"], request["timeout"])
            self.wfile.write(json.dumps(answers).encode() + b"\n")

    class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
        daemon_threads = True

    server = Server(args.socket, Handler)
    os.chmod(args.socket, 0o660)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    print(time.strftime("%Y-%m-%d %H:%M:%S ") + "[device-console] holding %s, socket %s" % (args.port, args.socket),
          flush=True)
    try:
        hub.read_forever()
    finally:
        os.unlink(args.socket)


def exchange_socket(args, lines, request_id, want_screen, timeout):
    client = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    client.connect(args.socket)
    client.sendall(json.dumps({"lines": lines, "id": request_id, "screen": want_screen,
                               "timeout": timeout}).encode() + b"\n")
    data = b""
    while not data.endswith(b"\n"):
        chunk = client.recv(65536)
        if not chunk:
            break
        data += chunk
    return json.loads(data)


def exchange(args, lines, request_id, want_screen, timeout):
    if args.via_socket:
        return exchange_socket(args, lines, request_id, want_screen, timeout)
    return exchange_direct(args, lines, request_id, want_screen, timeout)


# --- the screen ---------------------------------------------------------------------------------

class ScreenError(Exception):
    pass


def decode_screen(answers, request_id):
    header, chunks = None, {}
    for line in answers:
        parts = line.split(" ")
        if parts[0] == "@@ERR":
            raise ScreenError(" ".join(parts[2:]))
        if parts[0] != "@@DSP":
            continue
        if parts[2] == "B":
            header = dict(field.split("=", 1) for field in parts[3:])
        elif parts[2] == "D":
            chunks[int(parts[3])] = base64.b64decode(parts[4])
    if header is None:
        raise ScreenError("no answer - is it a build with the serial console (FW_SERIAL_CONSOLE=1)?")
    payload = b"".join(chunks[i] for i in sorted(chunks))
    fb_length, text_length = int(header["fb"]), int(header["txt"])
    if len(payload) != fb_length + text_length or "%08x" % zlib.crc32(payload) != header["crc"]:
        raise ScreenError("garbled answer")
    return {
        "depth": int(header["depth"]),
        "asleep": header["asleep"] == "1",
        "framebuffer": payload[:fb_length],
        "text": payload[fb_length:].decode("cp437"),
    }


def pixel(framebuffer, x, y):
    return (framebuffer[x + (y // 8) * WIDTH] >> (y & 7)) & 1


def render_text(screen):
    fb = screen["framebuffer"]
    out = ["depth: %d   asleep: %s" % (screen["depth"], "yes" if screen["asleep"] else "no")]
    if screen["asleep"]:
        out.append("(the display is dark; `key w` wakes it without doing anything else)")
    out.append("text (x,y: the cursor each run starts at; * dark on light, as a menu marks the selected entry):")
    out.extend("  " + line for line in screen["text"].split("\n") if line)
    out.append("+" + "-" * WIDTH + "+")
    for y in range(0, HEIGHT, 2):
        row = ""
        for x in range(WIDTH):
            top, bottom = pixel(fb, x, y), pixel(fb, x, y + 1)
            row += "█" if top and bottom else "▀" if top else "▄" if bottom else " "
        out.append("|" + row + "|")
    out.append("+" + "-" * WIDTH + "+")
    return "\n".join(out) + "\n"


def render_png(screen, scale=4):
    fb = screen["framebuffer"]
    rows = b""
    for y in range(HEIGHT * scale):
        row = bytes(255 if pixel(fb, x // scale, y // scale) else 0 for x in range(WIDTH * scale))
        rows += b"\x00" + row

    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", WIDTH * scale, HEIGHT * scale, 8, 0, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows, 9))
            + chunk(b"IEND", b""))


def read_screen(args, keys=None):
    count = 0
    for key in keys or []:
        count += int(key[1:]) if len(key) > 1 and key[1:].isdigit() else 1
    timeout = args.timeout + 0.25 * count
    for attempt in range(3):
        request_id = new_id()
        lines = []
        if keys and attempt == 0:
            lines.append("!key %s %s" % (request_id, wire_keys(keys)))
        lines.append("!dsp %s" % request_id)
        answers = exchange(args, lines, request_id, True, timeout)
        try:
            return decode_screen(answers, request_id)
        except ScreenError as error:
            if str(error) != "garbled answer":
                raise
    raise ScreenError("garbled answer three times")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", default="/dev/ttyUSB0")
    parser.add_argument("--baud", type=int, default=115200)
    parser.add_argument("--socket", default="/tmp/device-console/console.sock")
    parser.add_argument("--log", default="/tmp/device-console/serial.log")
    parser.add_argument("--via-socket", action="store_true", help="talk to a running serve instead of the port")
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--timeout", type=float, default=10.0, help="seconds to wait for the answer")
    common.add_argument("--show-log", action="store_true",
                        help="print the log lines seen meanwhile to stderr (not through start)")
    common.add_argument("--png", action="store_true", help="write the screen as PNG to stdout")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("serve")
    commands.add_parser("screen", parents=[common])
    key = commands.add_parser("key", parents=[common])
    key.add_argument("--no-screen", action="store_true")
    key.add_argument("keys", nargs="+")
    args = parser.parse_args()

    if args.command == "serve":
        serve(args)
        return

    try:
        if args.command == "key" and args.no_screen:
            request_id = new_id()
            answers = exchange(args, ["!key %s %s" % (request_id, wire_keys(args.keys))], request_id, False,
                               args.timeout)
            if not answers:
                raise ScreenError("no answer - is it a build with the serial console (FW_SERIAL_CONSOLE=1)?")
            print(answers[-1])
            return
        result = read_screen(args, args.keys if args.command == "key" else None)
    except ScreenError as error:
        print("device-console: %s" % error, file=sys.stderr)
        sys.exit(1)
    if args.png:
        sys.stdout.buffer.write(render_png(result))
    else:
        sys.stdout.buffer.write(render_text(result).encode("utf-8"))


if __name__ == "__main__":
    main()
