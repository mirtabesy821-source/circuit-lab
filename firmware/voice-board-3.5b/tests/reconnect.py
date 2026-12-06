"""Run the sketch's USB loop on the host: python reconnect.py PATH/TO/ArduinoJson/src [c++]"""
from pathlib import Path
import os
import subprocess
import sys
import tempfile

sketch = (Path(__file__).resolve().parents[1] / "voice-board-3.5b.ino").read_text("utf-8")
include_dir = Path(sys.argv[1]).resolve()
compiler = sys.argv[2:] or ["c++"]
hardware = r'''
#include <ArduinoJson.h>
#include <algorithm>
#include <cassert>
#include <cstdint>
#include <string>
using String = std::string;
#define String(number) std::to_string(number)
using std::min;
constexpr size_t MAX_SAMPLES = 16000 * 30;
constexpr int LOW = 0, MIC_CHANNEL = 0;
int16_t samples[MAX_SAMPLES]{};
struct { size_t readBytes(char*, size_t) { return 0; } } microphone;
struct {
    std::string input, output;
    int available() { return input.size(); }
    int read() { char c = input.front(); input.erase(0, 1); return c; }
    int availableForWrite() { return 128; }
    explicit operator bool() { return true; } // Port reopened between polls.
    size_t write(uint8_t c) { output.push_back(c); return 1; }
    size_t write(const uint8_t* p, size_t n) { output.append((const char*)p, n); return n; }
} Serial;
unsigned clockNow = 1000;
bool bootDown = false;
unsigned millis() { return clockNow; }
int digitalRead(int) { return bootDown ? LOW : 1; }
void delay(int) {}
void lv_timer_handler() {}
std::string screen;
void label(const char* text) { screen = text; }
'''
cases = r'''
void tick() { clockNow += 40; loop(); }
int main() {
    audioReady = true;
    const char* helloFrame = "{\"type\":\"hello\",\"protocol\":1}\n";
    for (int phase = 0; phase < 3; ++phase) {
        const auto old = "previous-" + std::to_string(phase);
        online = true; utterance = old;
        recording = phase == 0; transferring = phase == 1; waiting = phase != 0;
        count = 2300; sending = 87;
        lastHeld = physicalHeld = rawButton = false; bootDown = true;
        Serial.input = helloFrame; Serial.output.clear();
        tick(); tick();
        assert(!recording && !transferring && !waiting && utterance.empty());
        assert(count == 0 && sending == 0);
        assert(Serial.output.find("hello") != std::string::npos && Serial.output.back() == '\n');
        const auto readyScreen = screen;
        Serial.input = "{\"type\":\"status\",\"id\":\"" + old + "\",\"state\":\"done\"}\n";
        tick(); assert(screen == readyScreen);
        bootDown = false; tick(); tick(); bootDown = true; tick(); tick();
        assert(recording && !utterance.empty() && utterance != old);
        count = 2200; bootDown = false; tick(); tick();
        assert(!recording && waiting && Serial.output.find("\"type\":\"audio\"") != std::string::npos);
    }
    touchHeld = true; lastHeld = false; Serial.input = helloFrame; tick(); tick();
    assert(!recording);
    touchHeld = false; tick(); touchHeld = true; tick();
    assert(recording);
}
'''
# Compile the production handlers with the real JSON parser, replacing only device I/O.
state = sketch[sketch.index("size_t count"):sketch.index("void label(")]
handlers = sketch[sketch.index("void frame("):sketch.index("void flushDisplay(")]
loop = sketch[sketch.index("void loop()"):]
with tempfile.TemporaryDirectory() as tmp:
    source = Path(tmp) / "session.cpp"
    program = Path(tmp) / ("session.exe" if os.name == "nt" else "session")
    source.write_text(hardware + state + handlers + loop + cases, encoding="utf-8")
    subprocess.run([*compiler, "-std=c++17", "-I", str(include_dir), str(source), "-o", str(program)], check=True)
    subprocess.run([str(program)], check=True)
print("PASS: re-handshake while recording, transferring and waiting; stale ID; BOOT and touch release")
