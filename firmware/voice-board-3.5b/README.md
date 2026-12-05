# ESP32-S3-Touch-LCD-3.5B USB 语音固件

网页端入口在顶栏「连接语音板」。板子不是即插即用的麦克风，必须先烧录此协议的固件。
本目录提供针对 **Waveshare ESP32-S3-Touch-LCD-3.5B** 的 Arduino 源码。已用 Arduino-ESP32 3.3.10、厂商配套的 LVGL 9.2.2 和 ArduinoJson 7.4.2 交叉编译通过。触屏、板载麦克风录音及 USB 拔插仍待实机验收。

## 编译前准备

1. 按[厂商 Arduino 说明](https://docs.waveshare.com/ESP32-S3-Touch-LCD-3.5B/Arduino)配置 ESP32 Arduino Core 3.x。
2. 从[厂商官方仓库](https://github.com/waveshareteam/ESP32-S3-Touch-LCD-3.5B/tree/main/examples/arduino)安装随附的 Arduino_GFX、TCA9554、ES8311、AXS15231B 触控驱动和 LVGL **9.x** 库；另外安装 ArduinoJson **7.x**。
3. 将厂商示例包的 `examples/arduino/libraries/lv_conf.h` 放在 Arduino 库目录中，与 `lvgl/` 文件夹同级。保持 `LV_COLOR_DEPTH=16` 并关闭 `LV_USE_LOG`。Arduino 会一起编译草图目录内的 `voice_board_font.c`，其中包含按钮和状态提示用到的全部字形，来自 Noto Sans SC Regular（[字体许可证](FONT-LICENSE.txt)）。
4. 选择 ESP32S3 Dev Module、16MB Flash、OPI PSRAM、USB CDC On Boot **Enabled**，其余选项按厂商的 3.5B 示例配置。关闭 Core Debug 日志。编译成功后再烧录；烧录会替换板子原有应用。
5. 编译/烧录工具与 Web Serial 不得同时占用同一端口。烧录完成后关闭串口监视器，在电脑 Chrome/Edge 打开 `http://localhost:8090` 或 HTTPS 页面，点击「连接语音板」并选择对应设备。

## 硬件映射与操作

初始化依据厂商 [ES8311 示例](https://github.com/waveshareteam/ESP32-S3-Touch-LCD-3.5B/blob/main/examples/arduino/examples/04_es8311_example/04_es8311_example.ino)、[LVGL 示例](https://github.com/waveshareteam/ESP32-S3-Touch-LCD-3.5B/blob/main/examples/arduino/examples/09_lvgl_basic/09_lvgl_basic.ino) 和 [BOOT 按键示例](https://github.com/waveshareteam/ESP32-S3-Touch-LCD-3.5B/blob/main/examples/arduino/examples/03_button_example/03_button_example.ino)。

- I2C：SDA 8、SCL 7；ES8311；I2S MCLK 44、BCLK 13、WS 15、DOUT 16、DIN 14。
- 屏幕 QSPI：CS 12、CLK 5、D0..D3 为 1..4；背光 6。TCA9554 地址 0x20，输出 1 复位屏幕。
- 按住触屏「按住说话」开始录音，松开发送；正常启动后也可使用 BOOT(GPIO0)，**不要按住 BOOT 上电**。
- 使用板载麦克风，录制 16kHz、16-bit 单声道 PCM，最长 30 秒，存入 PSRAM；左右声道默认提取左声道。首次实测如全静音，先用厂商麦克风示例确认板载录音正常，再核对 `MIC_CHANNEL`。
- 屏幕显示录音、识别、网页选元件、改图与完成/错误状态。API Key、转写和 AI 调用全部留在网页端，不写入设备。

## 验收顺序

在装有桌面 C++17 编译器的电脑上，运行 `python tests/reconnect.py <ArduinoJson库的src目录>` 可验证重新握手时取消旧录音、丢弃迟到状态，以及松开并重新按下按钮后能再次录音。

先编译、烧录并确认屏幕与麦克风正常；再连接网页，依次验收：明确指令直接改图 → 多灯的“这个灯泡”先选择 → 整句多步修改一次撤销 → 拔 USB/切会话/取消均不执行迟到的录音。
没有 Key 或服务不可用时必须显示失败，不应显示“改图完成”。

协议详情见 [USB语音板接入](../../docs/USB语音板接入.md)。

在装有 Python 和 C++17 编译器的电脑上，可运行 `python tests/reconnect.py <ArduinoJson库的src目录>` 检查录音、传输和等待回复时重新握手的行为。该测试在电脑上模拟 USB 和按键。
