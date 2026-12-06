"""Rasterize the board's compact interface type from the same OFL Noto Sans SC face."""
from pathlib import Path
import re
import struct
import sys

from PIL import Image, ImageDraw, ImageFont
from fontTools.ttLib import TTFont

main = Path(__file__).parent / "main"
with TTFont(sys.argv[1]) as ttf:
    cmap = ttf.getBestCmap()


def build(name, letters, size, weight, width, height, baseline):
    font = ImageFont.truetype(sys.argv[1], size)
    font.set_variation_by_axes([weight])
    codes = sorted({ord(c) for c in letters if ord(c) in cmap and 32 <= ord(c) < 65536})
    data = bytearray(struct.pack("<I", len(codes)) + struct.pack(f"<{len(codes)}H", *codes))
    data.extend(round(font.getlength(chr(c))) for c in codes)
    for c in codes:
        image = Image.new("L", (width, height))
        ImageDraw.Draw(image).text((1, baseline), chr(c), font=font, fill=255, anchor="ls")
        pixels = image.tobytes()
        data.extend((a & 240) | (b >> 4) for a, b in zip(pixels[::2], pixels[1::2]))
    (main / f"{name}.bin").write_bytes(data)


text = "".join(chr(i) for i in range(32, 127))
for name in ("lab.c", "lab_proposal.c", "lab_inspect.h", "lab_workspaces.c", "board_photo.cpp", "board_inquiry.c",
             "main_ui.c", "settings_entry.c", "network.c", "web_lessons.inc"):
    text += "".join(re.findall(r'"([^"\n]*)"', (main / name).read_text(encoding="utf-8")))
build("ui_small", text + "−⌄←→↑×＋", 14, 400, 16, 18, 14)
build("ui_heading", "电路画布循图问自由搭建设置联网", 24, 700, 28, 30, 24)
