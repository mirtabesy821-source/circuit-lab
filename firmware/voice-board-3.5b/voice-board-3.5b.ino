/* USB voice controller for Waveshare ESP32-S3-Touch-LCD-3.5B.
 * Peripheral initialization follows Waveshare's 04_es8311 / 09_lvgl_basic examples.
 * See README.md before compiling; this sketch never receives API credentials.
 */
#include <Arduino.h>
#include <Wire.h>
#include <ArduinoJson.h>
#include <ESP_I2S.h>
#include <Arduino_GFX_Library.h>
#include <lvgl.h>
#include "TCA9554.h"
#include "esp_lcd_touch_axs15231b.h"
#include "es8311.h"
#include "esp_heap_caps.h"

extern "C" { LV_FONT_DECLARE(voice_board_font); }

constexpr size_t MAX_SAMPLES = 16000 * 30;
constexpr int MIC_CHANNEL = 0; // ES8311 left slot; see the microphone check in README.
I2SClass microphone;
TCA9554 io(0x20);
Arduino_DataBus *bus = new Arduino_ESP32QSPI(12, 5, 1, 2, 3, 4);
Arduino_GFX *display = new Arduino_AXS15231B(bus, -1, 0, false, 320, 480);
lv_obj_t *statusLabel, *recordButton;
int16_t *samples = nullptr;
size_t count = 0, sending = 0;
bool recording = false, transferring = false, waiting = false, online = false, audioReady = false;
bool touchHeld = false, lastHeld = false, physicalHeld = false;
bool waitForRelease = false;
bool rawButton = false;
uint32_t buttonChanged = 0, started = 0, sequence = 0;
String utterance, input;

void label(const char *text) { lv_label_set_text(statusLabel, text); }
void frame(JsonDocument &doc) { serializeJson(doc, Serial); Serial.write('\n'); }
void hello() {
  JsonDocument doc;
  doc["type"] = "hello"; doc["protocol"] = 1; doc["board"] = "ESP32-S3-Touch-LCD-3.5B";
  frame(doc);
}
void control(const char *type) {
  JsonDocument doc; doc["type"] = type; doc["id"] = utterance; frame(doc);
}

void beginRecording() {
  if (!audioReady || !online || recording || transferring || waiting) { return; }
  utterance = String(millis()) + "-" + String(++sequence);
  count = 0; started = millis(); recording = true;
  control("recording");
  label("正在录音\n松开后发送（最长30秒）");
}
void endRecording() {
  if (!recording) { return; }
  recording = false;
  if (count < 1600) {
    control("cancel"); label("录音太短，请重新说一次"); return;
  }
  JsonDocument doc;
  doc["type"] = "audio"; doc["id"] = utterance; doc["bytes"] = count * 2;
  doc["sampleRate"] = 16000; doc["format"] = "pcm_s16le";
  frame(doc);
  sending = 0; transferring = true; waiting = true;
  label("正在发送录音…");
}

void resetSession(bool connected) {
  online = connected;
  recording = transferring = waiting = false;
  count = sending = 0;
  utterance = "";
  input = "";
  // The host can reopen CDC before the board observes a disconnect.
  waitForRelease = true;
}

void receiveStatus() {
  while (Serial.available()) {
    const char ch = Serial.read();
    if (ch != '\n') {
      if (input.length() < 2048) { input += ch; }
      else { input = ""; }
      continue;
    }
    JsonDocument doc;
    const auto error = deserializeJson(doc, input);
    input = "";
    if (error) { continue; }
    if (doc["type"] == "hello" && doc["protocol"] == 1) {
      resetSession(true); hello();
      label(audioReady ? "已连接网页\n按住按钮说话" : "麦克风初始化失败");
      continue;
    }
    if (doc["type"] != "status" || !utterance.length() || doc["id"].as<String>() != utterance) { continue; }
    const String state = doc["state"].as<String>();
    if (state == "transcribing") { label("正在识别…"); }
    else if (state == "select") { label("请在网页选择元件"); }
    else if (state == "applying") { label("正在修改电路…"); }
    else if (state == "done") { waiting = false; label("操作完成\n请查看网页结果"); }
    else if (state == "error" || state == "busy") {
      recording = false; waiting = false;
      label(state == "busy" ? "正在忙，请稍后重试" : "操作未完成\n请查看网页提示");
      // Once an audio header has been sent, finish its declared payload to retain framing.
    }
  }
}

void flushDisplay(lv_display_t *disp, const lv_area_t *area, uint8_t *pixels) {
  display->draw16bitRGBBitmap(area->x1, area->y1, reinterpret_cast<uint16_t *>(pixels),
    lv_area_get_width(area), lv_area_get_height(area));
  lv_display_flush_ready(disp);
}
void readTouch(lv_indev_t *, lv_indev_data_t *data) {
  touch_data_t touch;
  bsp_touch_read();
  if (bsp_touch_get_coordinates(&touch)) {
    data->state = LV_INDEV_STATE_PRESSED;
    data->point.x = touch.coords[0].x; data->point.y = touch.coords[0].y;
  } else { data->state = LV_INDEV_STATE_RELEASED; }
}
void touchEvent(lv_event_t *event) {
  const auto code = lv_event_get_code(event);
  if (code == LV_EVENT_PRESSED) { touchHeld = true; }
  if (code == LV_EVENT_RELEASED || code == LV_EVENT_PRESS_LOST) { touchHeld = false; }
}

bool setupAudio() {
  microphone.setPins(13, 15, 16, 14, 44);
  if (!microphone.begin(I2S_MODE_STD, 16000, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO, I2S_STD_SLOT_BOTH)) { return false; }
  auto codec = es8311_create(I2C_NUM_0, ES8311_ADDRRES_0);
  if (!codec) { return false; }
  es8311_clock_config_t clock = {};
  clock.mclk_from_mclk_pin = true; clock.mclk_frequency = 16000 * 256; clock.sample_frequency = 16000;
  if (es8311_init(codec, &clock, ES8311_RESOLUTION_16, ES8311_RESOLUTION_16) != ESP_OK ||
      es8311_microphone_config(codec, false) != ESP_OK) { return false; }
  samples = static_cast<int16_t *>(heap_caps_malloc(MAX_SAMPLES * 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
  return samples != nullptr;
}

void setup() {
  Serial.begin(115200);
  Serial.setDebugOutput(false);
  pinMode(0, INPUT_PULLUP); // Optional BOOT button, only after normal boot.
  Wire.begin(8, 7);
  io.begin(); io.pinMode1(1, OUTPUT);
  io.write1(1, 1); delay(10); io.write1(1, 0); delay(10); io.write1(1, 1); delay(200);
  bsp_touch_init(&Wire, -1, 0, 320, 480);
  if (!display->begin()) { while (true) { delay(1000); } }
  pinMode(6, OUTPUT); digitalWrite(6, HIGH);
  display->fillScreen(RGB565_BLACK);
  lv_init(); lv_tick_set_cb([]() -> uint32_t { return millis(); });
  auto disp = lv_display_create(320, 480);
  lv_display_set_color_format(disp, LV_COLOR_FORMAT_RGB565);
  auto pixels = heap_caps_malloc(320 * 40 * 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  if (!pixels) { while (true) { delay(1000); } }
  lv_display_set_flush_cb(disp, flushDisplay);
  lv_display_set_buffers(disp, pixels, nullptr, 320 * 40 * 2, LV_DISPLAY_RENDER_MODE_PARTIAL);
  auto touch = lv_indev_create();
  lv_indev_set_type(touch, LV_INDEV_TYPE_POINTER); lv_indev_set_read_cb(touch, readTouch);
  auto screen = lv_screen_active();
  statusLabel = lv_label_create(screen);
  lv_obj_set_style_text_font(statusLabel, &voice_board_font, 0);
  lv_obj_set_width(statusLabel, 280); lv_obj_align(statusLabel, LV_ALIGN_TOP_MID, 0, 65);
  lv_obj_set_style_text_align(statusLabel, LV_TEXT_ALIGN_CENTER, 0);
  recordButton = lv_button_create(screen);
  lv_obj_set_size(recordButton, 240, 110); lv_obj_align(recordButton, LV_ALIGN_CENTER, 0, 55);
  lv_obj_add_event_cb(recordButton, touchEvent, LV_EVENT_ALL, nullptr);
  auto title = lv_label_create(recordButton);
  lv_obj_set_style_text_font(title, &voice_board_font, 0);
  lv_label_set_text(title, "按住说话"); lv_obj_center(title);
  audioReady = setupAudio();
  label(audioReady ? "循图问电\n请在网页连接语音板" : "麦克风或PSRAM初始化失败");
}

void loop() {
  lv_timer_handler();
  receiveStatus();
  if (online && !Serial) {
    resetSession(false);
    label("USB已断开\n请在网页重新连接");
  }
  const bool raw = digitalRead(0) == LOW;
  if (raw != rawButton) { rawButton = raw; buttonChanged = millis(); }
  if (millis() - buttonChanged > 30) { physicalHeld = raw; }
  const bool held = touchHeld || physicalHeld;
  if (!held && !raw && millis() - buttonChanged > 30) { waitForRelease = false; }
  if (held && !lastHeld && !waitForRelease) { beginRecording(); }
  if (!held && lastHeld) { endRecording(); }
  lastHeld = held;
  if (recording) {
    int16_t stereo[256];
    const size_t bytes = microphone.readBytes(reinterpret_cast<char *>(stereo), sizeof(stereo));
    for (size_t i = MIC_CHANNEL; i < bytes / 2 && count < MAX_SAMPLES; i += 2) { samples[count++] = stereo[i]; }
    if (count == MAX_SAMPLES || millis() - started >= 30000) { endRecording(); }
  }
  if (transferring && Serial.availableForWrite() > 0) {
    const size_t remaining = count * 2 - sending;
    const size_t chunk = min(remaining, static_cast<size_t>(Serial.availableForWrite()));
    sending += Serial.write(reinterpret_cast<uint8_t *>(samples) + sending, min(chunk, static_cast<size_t>(1024)));
    if (sending == count * 2) { transferring = false; if (waiting) { label("正在识别…"); } }
  }
  delay(2);
}
