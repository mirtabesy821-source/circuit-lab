"""Build the board's 18 px Chinese font from Noto Sans SC (SIL OFL 1.1)."""
from pathlib import Path
import struct
import sys

from fontTools.ttLib import TTFont
import numpy as np
from PIL import Image, ImageDraw, ImageFont

source = sys.argv[1]
font = ImageFont.truetype(source, 18)
font.set_variation_by_axes([400])
ranges = [(0x20, 0x024f), (0x0370, 0x03ff), (0x2000, 0x22ff),
          (0x3000, 0x303f), (0x4e00, 0x9fff), (0xff01, 0xff65)]
with TTFont(source) as ttf:
    cmap = ttf.getBestCmap()
codes = [c for lo, hi in ranges for c in range(lo, hi + 1) if c in cmap]
widths = bytearray()
bitmap = bytearray()
for code in codes:
    image = Image.new('L', (20, 22))
    letter = chr(code)
    ImageDraw.Draw(image).text((1, 17), letter, font=font, fill=255, anchor='ls')
    pixels = (np.asarray(image).reshape(-1, 4) >> 6)
    bitmap.extend(((pixels[:, 0] << 6) | (pixels[:, 1] << 4) |
                   (pixels[:, 2] << 2) | pixels[:, 3]).tobytes())
    widths.append(round(font.getlength(letter)))
output = Path(__file__).parent / 'main' / 'board_glyphs.bin'
output.write_bytes(struct.pack('<I', len(codes)) + struct.pack(f'<{len(codes)}H', *codes)
                   + widths + bitmap)
print(f'{len(codes)} glyphs / {output.stat().st_size} bytes')
