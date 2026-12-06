"""Display the real Circuit Lab browser tab on the Waveshare 3.5B over USB."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import os
from pathlib import Path
import struct
import threading
import time
import zlib

import numpy as np
from PIL import Image
from playwright.sync_api import Error as BrowserError, sync_playwright
from serial import Serial
from serial.tools.list_ports import comports


WIDTH, HEIGHT = 480, 320
MAGIC = b"XWD1"
HERE = Path(__file__).resolve().parent
HTML = HERE.parents[1] / "循图问电.html"


class AppPage(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.split("?", 1)[0] != "/":
            self.send_error(404)
            return
        with HTML.open("rb") as file:
            html = file.read()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(html)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(html)

    def log_request(self, code="-", size="-"):
        if str(code) != "200":
            super().log_request(code, size)


def encode_screen(png):
    with Image.open(BytesIO(png)) as screen:
        if screen.size != (WIDTH, HEIGHT):
            raise ValueError(f"Expected a {WIDTH}x{HEIGHT} viewport, received {screen.size}")
        rgb = np.asarray(screen.convert("RGB"), dtype=np.uint16)
    rgb565 = ((rgb[:, :, 0] >> 3) << 11) | ((rgb[:, :, 1] >> 2) << 5) | (rgb[:, :, 2] >> 3)
    return zlib.compress(np.rot90(rgb565, k=-1).astype(">u2").tobytes(), 1)


def packet(payload):
    return MAGIC + struct.pack("<I", len(payload)) + payload


class Board:
    def __init__(self, port):
        self.port = port
        self.buffer = bytearray()
        self.touching = False
        self.first_gesture = True

    def receive(self):
        self.buffer.extend(self.port.read(self.port.in_waiting))
        while b"\n" in self.buffer:
            line, _, rest = self.buffer.partition(b"\n")
            self.buffer = bytearray(rest)
            yield line.strip().decode("ascii", errors="replace")
        if len(self.buffer) > 4096:
            raise RuntimeError("Unexpected data on the board port. Check the firmware and COM port.")

    def handshake(self):
        for _ in range(5):
            self.port.write(packet(b""))
            deadline = time.monotonic() + 1
            while time.monotonic() < deadline:
                if "READY XWD1" in list(self.receive()):
                    return
                time.sleep(0.02)
        raise TimeoutError("The board did not identify itself as XWD1. Close serial monitors and reset the board.")

    def handle_touch(self, cdp, line):
        _, kind, native_x, native_y = line.split()
        x, y = int(native_y), HEIGHT - 1 - int(native_x)
        if not (0 <= x < WIDTH and 0 <= y < HEIGHT):
            raise ValueError(f"Touch outside the panel: {line}")
        event_type = {"D": "touchStart", "M": "touchMove", "U": "touchEnd"}[kind]
        if kind == "D" and self.touching:
            cdp.send("Input.dispatchTouchEvent", {"type": "touchCancel", "touchPoints": []})
        if kind != "D" and not self.touching:
            return  # A new session may start while the user already has a finger on the glass.
        self.touching = kind != "U"
        points = [{"x": x, "y": y, "id": 0, "radiusX": 3, "radiusY": 3}] if self.touching else []
        cdp.send("Input.dispatchTouchEvent", {"type": event_type, "touchPoints": points})
        if kind == "U" and self.first_gesture:
            print("TOUCH OK - first board gesture delivered to browser.", flush=True)
            self.first_gesture = False

    def mirror(self, page, cdp):
        previous = None
        refresh_at = 0.0
        waiting_since = None
        first = True
        next_capture = 0.0
        while not page.is_closed():
            for line in self.receive():
                if line.startswith("TOUCH "):
                    self.handle_touch(cdp, line)
                    next_capture = 0.0
                elif line == "FRAME OK":
                    if first:
                        print("FRAME OK - board acknowledged the browser frame after LCD transfer.", flush=True)
                        first = False
                    waiting_since = None
                elif line.startswith("ERR "):
                    raise RuntimeError(f"Display firmware: {line}")
            now = time.monotonic()
            if waiting_since is not None and now - waiting_since > 5:
                raise TimeoutError("No LCD acknowledgement for 5 seconds. Check the USB connection.")
            if waiting_since is None and now >= next_capture:
                frame = encode_screen(page.screenshot(type="png", timeout=5000))
                if frame != previous or now >= refresh_at:
                    self.port.write(packet(frame))
                    waiting_since = time.monotonic()
                    previous = frame
                    refresh_at = waiting_since + 5
                next_capture = now + 0.10
            page.wait_for_timeout(10)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", help="ESP32-S3 native USB serial port, e.g. COM9")
    args = parser.parse_args()
    devices = [p.device for p in comports() if (p.vid, p.pid) == (0x303A, 0x1001)]
    if args.port and args.port.upper() not in (p.upper() for p in devices):
        parser.error(f"{args.port} is not a connected Espressif USB Serial/JTAG port.")
    if not args.port and len(devices) != 1:
        parser.error(f"Connect one ESP32-S3 or specify --port. Detected: {devices}")
    if not HTML.is_file():
        parser.error(f"Build the standalone page first: {HTML}")
    # A stable loopback origin preserves settings, microphone permission and IndexedDB history.
    with ThreadingHTTPServer(("127.0.0.1", 18435), AppPage) as server, Serial() as port:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        port.port = args.port or devices[0]
        port.baudrate = 115200
        port.timeout = 0
        port.write_timeout = 4
        port.dtr = port.rts = False
        port.open()
        board = Board(port)
        board.handshake()
        print(f"{port.port} READY XWD1", flush=True)
        with sync_playwright() as pw:
            profile = Path(os.environ["LOCALAPPDATA"]) / "CircuitLab" / "BoardBrowser"
            context = pw.chromium.launch_persistent_context(
                profile, channel="chrome", headless=False,
                viewport={"width": WIDTH, "height": HEIGHT}, device_scale_factor=1,
                has_touch=True, args=["--disable-background-timer-throttling", "--no-first-run"],
            )
            try:
                page = context.pages[0]
                page.goto("http://127.0.0.1:18435/?board=esp32", wait_until="load")
                page.locator("#root > *").first.wait_for(state="visible")
                try:
                    board.mirror(page, context.new_cdp_session(page))
                except BrowserError:
                    if not page.is_closed():
                        raise
            finally:
                context.close()


if __name__ == "__main__":
    main()
