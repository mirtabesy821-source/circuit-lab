"""Build the offline phrase table from the AOSP PinyinIME lexicon (Apache-2.0).

In https://android.googlesource.com/platform/packages/inputmethods/PinyinIME/
download jni/data/rawdict_utf16_65105_freq.txt and NOTICE into one directory.
Use the original bytes (Gitiles ?format=TEXT downloads are Base64 encoded).
Run: python make_phrases.py DIRECTORY
The committed table is used directly by the firmware, without a network request.
"""

from collections import defaultdict
from hashlib import sha256
from pathlib import Path
import re
import struct
import sys


MAIN = Path(__file__).resolve().parent / "main"
AOSP_SHA256 = "408700f28a56091fa07f3b849a0f134fbfc71e6b2ae9b3f52973a5b076f599ff"
NOTICE_SHA256 = "b5830d96fb5a7e7e7ebcc295f352846b4b998e78fdc8f9aa68e134d2e4b39986"

# Explicit pronunciations for units and terms used when measuring circuits.
LAB = {
    "伏特": "fu te", "安培": "an pei", "欧姆": "ou mu", "瓦特": "wa te",
    "电压": "dian ya", "电流": "dian liu", "电阻": "dian zu", "电容": "dian rong",
    "电感": "dian gan", "电荷": "dian he", "电路": "dian lu", "串联": "chuan lian",
    "并联": "bing lian", "短路": "duan lu", "断路": "duan lu", "交流电": "jiao liu dian",
    "直流电": "zhi liu dian", "电流表": "dian liu biao", "电压表": "dian ya biao",
    "电压降": "dian ya jiang", "电阻率": "dian zu lv", "电功率": "dian gong lv",
    "电动势": "dian dong shi", "电阻器": "dian zu qi", "感抗": "gan kang",
    "欧姆定律": "ou mu ding lv", "万用表": "wan yong biao", "示波器": "shi bo qi",
}


def verified_bytes(path, digest):
    data = path.read_bytes()
    if sha256(data).hexdigest() != digest:
        raise ValueError(f"Unexpected version of {path.name}")
    return data


def generate(directory):
    raw = verified_bytes(directory / "rawdict_utf16_65105_freq.txt", AOSP_SHA256)
    notice = verified_bytes(directory / "NOTICE", NOTICE_SHA256).decode("utf-8")
    font = (MAIN / "board_glyphs.bin").read_bytes()
    count, = struct.unpack_from("<I", font)
    glyphs = set(struct.unpack_from(f"<{count}H", font, 4))
    groups = defaultdict(dict)
    for line in raw.decode("utf-16").splitlines():
        word, frequency, _, *parts = line.split()
        if not 2 <= len(word) <= 4 or any(ord(c) not in glyphs for c in word):
            continue
        key = "".join(parts)
        if len(parts) != len(word) or not re.fullmatch("[a-z]{2,24}", key):
            raise ValueError(f"Unexpected pronunciation for {word}: {parts}")
        groups[key][word] = max(float(frequency), groups[key].get(word, 0))

    for word, reading in LAB.items():
        parts = reading.split()
        if len(parts) != len(word) or any(ord(c) not in glyphs for c in word):
            raise ValueError(f"Invalid board phrase: {word}")
        groups["".join(parts)].setdefault(word, 0)

    lines = ["/* Adapted from the AOSP PinyinIME dictionary by make_phrases.py.",
             "   Filtered by glyphs and length, regrouped by spelling, supplemented with circuit terms.",
             notice.rstrip(), "*/",
             "static const pinyin_entry_t board_phrases[] = {"]
    for key, words in sorted(groups.items()):
        ordered = sorted(words, key=lambda w: (w not in LAB, -words[w], w))
        lines.append(f'    {{ "{key}", "{" ".join(ordered)}" }},')
    lines.append("};")
    (MAIN / "board_phrases.inc").write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    generate(Path(sys.argv[1]))
