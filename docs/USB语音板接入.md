# USB 语音板改电路

适配目标：Waveshare **ESP32-S3-Touch-LCD-3.5B**，使用板载 ES8311 麦克风和 USB CDC。
网页复用现有 ASR 与 AI 电路工具，不需要另开语音服务。开发入口仍是 `pnpm dev` → `http://localhost:8090`。

## 使用

1. 配套固件见 [firmware/voice-board-3.5b](../firmware/voice-board-3.5b/README.md)。原厂固件不实现本协议，不能仅连接 USB 就录音改图。
2. 电脑 Chrome/Edge 打开本地网页或 HTTPS 页面，在设置中配置可用的 DeepSeek 服务。点击顶栏「连接语音板」，再点击「连接 USB 语音板」，自行选择设备。
3. 按住板上的录音按钮说话，松开后自动转写并请求修改当前电路。录音只在本次处理中使用，不保存在历史里；转写文字和 AI 回复沿用现有会话记录。
4. 明确的编号（如 L1）直接执行。多个灯泡下的“这个灯泡”等单目标指代先列出候选，学生选择后再改图；其他复杂歧义由 AI 提问澄清，客户端不执行澄清回复中的部分改动。
5. 整句中的多次工具调用只在最终成功时应用，并以说话前的图计算全部高亮。面板的「撤销整句改动」一次恢复该快照。其间有手动改动时撤销被禁用，避免覆盖新工作。

## 设备 → 网页（协议 1）

控制头为 UTF-8 JSON 加 `\n`，每行最多 1024 字节。录音 ID 是 1–64 个字母/数字/下划线/短横线，同一次录音的 ID 必须一致。每个录音必须使用新 ID。

```json
{"type":"hello","protocol":1,"board":"ESP32-S3-Touch-LCD-3.5B"}
{"type":"recording","id":"boot1-1"}
{"type":"audio","id":"boot1-1","bytes":32000,"sampleRate":16000,"format":"pcm_s16le"}
```

`audio` 头的换行后紧接 **bytes 个原始二进制 PCM 字节**（不含 WAV 头、不做 Base64）。格式为 16kHz、16-bit、小端、单声道；范围 2–960000 字节，必须为偶数。二进制内部可以有换行或 JSON 字符，不作分隔。读满 bytes 后才读取下一条 JSON 行。网页添加 WAV 头后交给现有 `transcribe()`。

放弃短录音时发送 `{"type":"cancel","id":"boot1-1"}`。USB 拔出、超长/截断数据或不匹配的采样参数均取消操作。重复 audio 事件不会重复发起识别。正在识别/选择/改图时开始新录音会返回 `busy`，应重录，不缓存排队。

## 网页 → 设备

同样为 JSON 行。连接后网页发送 `{"type":"hello","protocol":1}`，设备必须在 8 秒内回复 hello。每次新握手都会取消上一句的录音、传输或等待，并废弃旧录音 ID；若此时仍按着录音按钮，请松开后重新按下。

```json
{"type":"status","id":"boot1-1","state":"transcribing","message":"正在识别语音…"}
```

state 为 `recording`、`transcribing`、`select`、`applying`、`done`、`error`、`busy`。message 提供最多 160 字的状态详情。配套固件按 state 显示内置中文提示，详细原因和元件列表请看网页。设备必须等到对应 ID 的 `done` 才能显示“操作完成”。
**API Key 不发送到 USB 设备。**

## 取消与冲突

录音开始时绑定当前会话与画布快照；转写期间切换会话、切图、改线或导入历史会取消该录音。改图期间的手动修改由现有快照检查拒绝覆盖。语音请求不读取或清空输入框已有草稿、附件。
AI 错误、非法工具、非法修改、取消或拒绝时，语音工具中间结果不会写入画布。仅允许 `edit_circuit` 和只读 `verify_circuit`，并拒绝对其他图的修改。

## 验证

- `node --test tests/voice-board.test.mjs`：分包与音频边界、指代、多步骤高亮、多图隔离。
- `pnpm type`、`pnpm lint`、`pnpm test`、`pnpm build`。
- 浏览器采用模拟 Web Serial、ASR 与流式 AI 响应检查完整交互；这不能代替实体板的 USB、触屏、麦克风、编译和烧录验收。

参考：[Chrome Web Serial](https://developer.chrome.com/docs/capabilities/serial)、[厂商官方仓库](https://github.com/waveshareteam/ESP32-S3-Touch-LCD-3.5B)。
