# Circuit Lab · 循图问电

**English** · [简体中文](README.zh-CN.md)　|　[Open the lab](https://5km5k6.gicp.fun/) · [Download the single HTML file](https://github.com/mirtabesy821-source/circuit-lab/raw/refs/heads/main/循图问电.html) · [Contribute](CONTRIBUTING.md)

**If you remove one lamp, will the other stay on?** Circuit Lab lets students build a circuit in a browser, predict what will happen, and test their answer. The wiring view and the schematic share the same connections. Move a wire in one view and watch the other update.

![A closed switch powers two lamps in parallel. Physical components appear on the left and the matching schematic on the right. Green arrows show conventional current.](docs/parallel-lamps.png)

*Trace a path from the positive terminal through L₁ and back to the battery without passing through L₂.*

## Try it with two lamps

The interface is in Chinese. The controls below include their on-screen labels. Manual experiments need no account, API key or hardware. To work offline, download the HTML file and open it in a browser.

1. Select **搭建** (Build) → **添加元件** (Add components). Place a battery, a switch and two lamps. Select **双图对照** (Both views).
2. With the switch open, click pairs of terminals to wire the battery, switch, L₁ and L₂ in a single loop. Close the switch and check that both lamps light up.
3. Predict what will happen to L₁. Select L₂, delete it, then use **撤销上一步** (Undo) to restore the circuit.
4. Open the switch. Rewire the lamps across the same two junctions as in the screenshot. Close the switch and remove L₂ again.

| Wiring | What happens to L₁? | What to look for |
| --- | --- | --- |
| Series | It goes out. | Removing L₂ breaks the only path back to the battery. |
| Parallel | It stays on. | The path through L₁ and the closed switch is still complete. |

If the result surprises you, select **检查接线** (Check wiring). Look for a solid dot where wires should join, then check whether the switch controls one branch or both.

## Two more questions for class

**Where does the current go at a junction?** Move one ammeter between the main path and each branch. Compare the three readings. The [guided exercise](tests/inquiry-mode.test.mjs) uses 0.20 A and 0.30 A in the branches and 0.50 A in the main path. The [meter placement tests](tests/parallel-current.test.mjs) show how each connection is checked.

**Why can two measurements of a 100 Ω resistor disagree?** In the [worked simulation](docs/电路绘图验收样图/四图对照.png), the ammeter has 1 Ω of internal resistance and the voltmeter has 1,000 Ω. Measuring the voltage across the resistor and ammeter gives 101 Ω. Measuring across the resistor alone includes the voltmeter current in the ammeter reading, giving about 90.91 Ω. See the [verification notes](docs/电路绘图Skill验收.md) for both circuits.

Use free wiring to explore continuity in single-source circuits. Numerical checks cover supported steady-state circuits. Components such as relays and transformers are schematic representations with limited checks.

## Optional AI and voice guidance

To ask about the current diagram, connect to the internet and configure DeepSeek or an OpenAI-compatible provider under **设置 → 数据管理 → 模型服务** (Settings → Data management → Model service). Select **AI 助学** and try these Chinese prompts in sequence.

> 画一个两灯并联的电路，一个开关同时控制两盏灯。
>
> 把开关移到 L₂ 所在的支路。断开开关，哪盏灯还亮？为什么？

The first prompt asks for a parallel circuit with one shared switch. The second moves the switch to L₂’s branch. Open it on the canvas and check the answer against the current path.

The app fetches [teaching rules](cloudfunctions/middle-school-circuits/) from a cloud service. Prompts and attachments go to the configured provider. Keep student identifiers out of uploads and API keys out of screenshots and issue reports. For voice input, use HTTPS or localhost and allow microphone access. The [ESP32-S3 voice board](docs/USB语音板接入.md) is optional.

## Run locally

Use Node.js 24 and pnpm 12.6.0 to match [CI](.github/workflows/pages.yml).

```sh
git clone https://github.com/mirtabesy821-source/circuit-lab.git
cd circuit-lab
pnpm install --frozen-lockfile
pnpm dev
```

| Where to start | Source |
| --- | --- |
| [Main app](http://localhost:8090/) and the single-file download | Edit [the source HTML](循图问电-动态助手.html). The [build script](scripts/build.mjs) generates both copies. |
| [Standalone workspace](http://localhost:8090/workspace.html) | [Editor, circuit checks and routing](src/features/experiment/) |
| Classroom examples and verification | [Curriculum](cloudfunctions/middle-school-circuits/references/curriculum.md) · [Test suite](tests/) |
| ESP32-S3 hardware | [Voice input](firmware/voice-board-3.5b/) · [USB display](firmware/esp32-35b/) · [Standalone firmware](firmware/standalone-35b/) |

## Contribute a classroom case

Found an equivalent circuit the checker rejects? [Open an issue](https://github.com/mirtabesy821-source/circuit-lab/issues/new) with the initial wiring, switch positions, expected outcome and what you observed. A simple sketch is enough. The [contribution guide](CONTRIBUTING.md) includes a reproducible example and the commands to run before a pull request.

## License and credits

Built on [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo). See the [MIT license](LICENSE) and keep `dist/LICENSE` with distributed builds. Third-party assets retain their own licenses.

Offline Mandarin playback uses recordings by Cheng Yali (程雅丽), edited by Cameron Wong and Silas S. Brown and adapted for this project. See [yali-voice (GPL-3.0-or-later)](https://github.com/ssb22/yali-voice/tree/faf0bd8a1e121243d3ad3a5b380136787c018233) and [pinyin-pro (MIT)](https://github.com/zh-lx/pinyin-pro). The HTML includes attribution and license text in `xiaolu-local-voice-data`.
