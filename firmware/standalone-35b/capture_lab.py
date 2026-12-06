"""Read a single completed LCD frame from the board's lab page and save it as a PNG."""

import argparse
import base64
from pathlib import Path
import struct
import time
import zlib

import serial


def read_frame(lines):
    pixels = bytearray()
    expected_crc = None
    width, height = 480, 320
    for line in lines:
        if line.startswith(b"XWDSCREEN RGB565BE "):
            _, _, w, h, crc = line.split()
            if (int(w), int(h)) != (width, height):
                raise ValueError("Unexpected board dimensions")
            expected_crc = int(crc, 16)
            pixels.clear()
        elif line == b"XWDSCREEN OPEN_LAB":
            raise RuntimeError("请先在板上打开实验台并关闭菜单或输入框，再抓图。")
        elif line in (b"XWDSCREEN NO_MEMORY", b"XWDSCREEN TIMEOUT"):
            raise RuntimeError("Board could not complete the snapshot")
        elif expected_crc is not None and line.startswith(b"XWDPX "):
            _, offset, data = line.split()
            if int(offset) * 2 != len(pixels):
                raise ValueError("Screenshot packet was lost or duplicated")
            runs = base64.b64decode(data, validate=True)
            if not runs or len(runs) % 3:
                raise ValueError("Invalid RGB565 run packet")
            for n, high, low in struct.iter_unpack("BBB", runs):
                if not n or len(pixels) + n * 2 > width * height * 2:
                    raise ValueError("Invalid RGB565 run length")
                pixels.extend(bytes((high, low)) * n)
        elif line == b"XWDSCREEN END" and expected_crc is not None:
            if len(pixels) != width * height * 2 or zlib.crc32(pixels) != expected_crc:
                raise ValueError("Screenshot length or CRC mismatch")
            return width, height, pixels
    raise TimeoutError("No complete lab frame received before timeout")


def serial_lines(port):
    deadline = time.monotonic() + 22
    pending = bytearray()
    while time.monotonic() < deadline:
        pending.extend(port.read(min(port.in_waiting or 1, 4096)))
        while b"\n" in pending:
            end = pending.index(b"\n")
            line = bytes(pending[:end]).rstrip(b"\r")
            del pending[:end + 1]
            yield line
        if len(pending) > 8192:
            raise ValueError("Unframed serial data")


def make_png(width, height, pixels):
    rows = bytearray()
    values = struct.iter_unpack(">H", pixels)
    for _ in range(height):
        rows.append(0)  # PNG filter type None
        for _ in range(width):
            value, = next(values)
            r, g, b = value >> 11, (value >> 5) & 63, value & 31
            rows.extend(((r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", help="USB serial port, e.g. COM9")
    parser.add_argument("output", type=Path, help="Output PNG path")
    args = parser.parse_args()
    port = serial.Serial(port=None, baudrate=115200, timeout=0.2, write_timeout=1)
    port.dtr = False
    port.rts = False
    port.port = args.port
    with port:
        port.reset_input_buffer()
        port.write(b"XWDSCREEN1\n")
        frame = read_frame(serial_lines(port))
    args.output.write_bytes(make_png(*frame))
    print(f"{frame[0]}x{frame[1]} {args.output.resolve()}")


if __name__ == "__main__":
    main()
