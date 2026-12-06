"""Rebuild the inline voice data from the two pinned source archives (see voice metadata)."""
import base64
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import unicodedata
import zipfile

import numpy as np
from scipy.io import wavfile
from scipy.signal import correlate, find_peaks, resample_poly
from math import gcd


def numbered(pinyin):
    decomposed = unicodedata.normalize("NFD", pinyin.replace("ü", "v"))
    tones = {"\u0304": "1", "\u0301": "2", "\u030c": "3", "\u0300": "4"}
    spelling = "".join(c for c in decomposed if c not in tones).replace("u\u0308", "v")
    return unicodedata.normalize("NFC", spelling) + next((tones[c] for c in decomposed if c in tones), "5")


def lexicon(archive):
    digest = base64.b64encode(hashlib.sha512(archive.read_bytes()).digest()).decode()
    if digest != "Fk5YoRmtdHqJWqAuzYVG/NzvzeCbaG+ZEwbY6Nbps3QAIrvQQEtcm49frcyCM8i2b5najnzPDtYqrHRYTTiuwQ==":
        raise ValueError("Unexpected pinyin-pro archive")
    with tarfile.open(archive) as source:
        def table(i):
            return source.extractfile(f"package/dist/esm/data/dict{i}.mjs").read().decode()
        chars = {}
        for reading, group in re.findall(r"^    ([^:\n]+): \[([^\]]+)\]", table(1), re.M):
            key = numbered(reading.strip("'").split()[0])
            chars[key] = chars.get(key, "") + "".join(re.findall(r"'([^']+)'", group))
        words = {}
        for i in range(2, 6):
            for word, reading in re.findall(r"^    ([^:\n]+): '([^']+)'", table(i), re.M):
                words[word.strip("'")] = " ".join(map(numbered, reading.split()))
        return chars, words, source.extractfile("package/LICENSE").read().decode()


def conversational_timing(wave, neutral):
    # Match the reference's pitch range while retaining each Mandarin tone contour.
    pitches = []
    for at in range(0, len(wave)-640, 192):
        frame = wave[at:at+640]
        autocorr = correlate(frame, frame)[639:]
        peaks = find_peaks(autocorr[33:139])[0] + 33
        if len(peaks) and autocorr[0] > .06:
            lag = peaks[np.argmax(autocorr[peaks])]
            if autocorr[lag] > .55 * autocorr[0]:
                pitches.append(16000 / lag)
    median = np.median(pitches) if pitches else 310
    pitch = np.interp(median, [145, 210, 315, 370, 435], [150, 192, 240, 300, 348])
    target = max(480, round(len(wave) * (.69 if neutral else .79)))
    wave = resample_poly(wave, 100, round(100 * pitch / median))
    # Shorten the vowel by overlapping phase-aligned windows.
    window, hop, search = 480, 240, 100
    if target <= window or len(wave) <= window:
        return wave
    result = np.zeros(target, dtype="float32")
    result[:window] = wave[:window]
    fade = np.linspace(0, 1, hop, dtype="float32")
    for dest in range(hop, target - hop, hop):
        center = round(dest * (len(wave)-window) / max(1, target-window))
        low = max(0, min(len(wave)-window, center-search))
        high = min(len(wave)-window, center+search)
        segment = wave[low:high+hop]
        energy = np.convolve(segment**2, np.ones(hop), mode="valid")
        score = correlate(segment, result[dest:dest+hop], mode="valid") / np.sqrt(energy + 1e-8)
        start = low + int(np.argmax(score))
        count = min(window, target-dest)
        result[dest:dest+hop] *= 1-fade
        result[dest:dest+hop] += wave[start:start+hop] * fade
        result[dest+hop:dest+count] = wave[start+hop:start+count]
    return result


def sound_bank(archive):
    if hashlib.sha256(archive.read_bytes()).hexdigest() != "8e35eed4023d959382be087ab373c224b4aba60954cf0e45f6f4a2457566cb39":
        raise ValueError("Unexpected Yali voice source archive")
    index, frames, offset = {}, [], 0
    with zipfile.ZipFile(archive) as source:
        for path in sorted(source.namelist()):
            if not path.endswith(".wav"):
                continue
            rate, samples = wavfile.read(io.BytesIO(source.read(path)))
            key = Path(path).stem
            if key == "r5" and not samples.size:
                continue
            common = gcd(16000, rate)
            wave = resample_poly(samples.astype("float32") / 32768, 16000 // common, rate // common)
            active = np.flatnonzero(abs(wave) > max(.001, abs(wave).max() * .012))
            if not len(active):
                raise ValueError(f"Silent source recording: {path}")
            wave = wave[max(0, active[0]-80):active[-1]+161].copy()
            wave = conversational_timing(wave, key.endswith(("5", "6")))
            fade = min(64, len(wave)//2)
            wave[:fade] *= np.linspace(0, 1, fade)
            wave[-fade:] *= np.linspace(1, 0, fade)
            index[key] = [offset, len(wave)]
            frames.extend((wave, np.zeros(160, dtype="float32")))
            offset += len(wave) + 160
        # 呣 is a syllabic nasal. Use the speaker's rising nasal interjection for it.
        index["m2"] = index["ng2"]
        # The source contains a zero-frame r5 marker for erhua.
        index["r5"] = index["er5"]
        license_text = source.read(next(n for n in source.namelist() if n.endswith("/LICENSE"))).decode()
    # Write a seekable MP3 so the encoder records its delay and padding in the Xing header.
    pcm = (np.clip(np.concatenate(frames), -1, 1) * 32767).astype("<i2").tobytes()
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        target = Path(d) / "bank.mp3"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "s16le", "-ar", "16000", "-ac", "1",
                        "-i", "pipe:0", "-c:a", "libmp3lame", "-b:a", "40k", str(target)], input=pcm, check=True)
        return index, base64.b64encode(target.read_bytes()).decode(), license_text


if __name__ == "__main__":
    archive, dictionary = map(Path, sys.argv[1:])
    chars, words, mit = lexicon(dictionary)
    index, audio, gpl = sound_bank(archive)
    data = dict(index=index, audio=audio, chars=chars, words=words,
                recordings="Yali Cheng; editing by Cameron Wong and Silas S. Brown. GPL-3.0-or-later. Resampled, trimmed and encoded. Corresponding WAV sources: https://github.com/ssb22/yali-voice/tree/faf0bd8a1e121243d3ad3a5b380136787c018233",
                dictionary="pinyin-pro 3.29.5 pronunciation data, MIT. https://github.com/zh-lx/pinyin-pro",
                licenses=[gpl, mit])
    page = Path(__file__).resolve().parents[1] / "循图问电-动态助手.html"
    html = page.read_text(encoding="utf8")
    start = '<script id="xiaolu-local-voice-data" type="application/json">'
    a = html.index(start) + len(start)
    b = html.index("</script>", a)
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c")
    page.write_bytes((html[:a] + payload + html[b:]).encode())
    print(f"{len(index)} recordings, {sum(map(len, chars.values()))} characters, {len(words)} words")
