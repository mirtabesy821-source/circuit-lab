# 循图问电 · Circuit Lab

[English](README.md) · **简体中文**　|　[在线实验室](https://5km5k6.gicp.fun/) · [下载单文件版](https://github.com/mirtabesy821-source/circuit-lab/raw/refs/heads/main/循图问电.html) · [参与项目](CONTRIBUTING.md)

**取下一只灯泡，另一只还会亮吗？** 循图问电让中学生在浏览器里搭电路、做预测，再用开关和导线检验自己的判断。实物图和电路图共用一套接线，改动一边，另一边同步更新。

![循图问电双图对照。总开关 S 闭合，两条并联支路上的灯泡都亮，绿色箭头标出电流方向。](docs/parallel-lamps.png)

*左边看接线柱，右边找电流路径。试着沿箭头绕一圈，只经过 L₁，不经过 L₂。*

## 第一个实验：两盏灯，一次断路

打开[在线实验室](https://5km5k6.gicp.fun/)，或下载并双击 `循图问电.html`。手动搭建无需登录、API Key 或开发板，下载后可以离线操作。

1. 选「搭建」→「添加元件」，放入一节电池、一个开关和两只灯泡。点「双图对照」。
2. 保持开关断开。依次点击两个接线柱连线，先把电池、开关、L₁ 和 L₂ 串成一个回路。闭合开关，确认两灯都亮。
3. 预测取下 L₂ 后 L₁ 的状态，再选中 L₂ 并删除。点「撤销上一步」恢复电路。
4. 断开开关，按上图改接并联，让两灯的左端接在同一节点，右端接在另一节点。合上总开关，再删除 L₂。

| 接法 | 删除 L₂ 后 | 怎么从图上判断 |
| --- | --- | --- |
| 串联 | L₁ 熄灭 | 唯一的回路在 L₂ 处断开 |
| 并联 | L₁ 仍亮 | 从电池正极经过开关和 L₁，仍能回到负极 |

如果结果和预测不同，点「检查接线」，根据编号找到对应端子。先看导线交叉处有没有实心接点，再检查开关在干路还是支路。

## 再做两个实验

| 课堂问题 | 操作与可核对的依据 |
| --- | --- |
| 干路电流等于两条支路的电流之和吗？ | 依次把同一只电流表串入干路和两条支路，保持其他条件不变。对照[三种接法的测试](tests/parallel-current.test.mjs)和[读数练习](tests/inquiry-mode.test.mjs)。 |
| 同一只 100 Ω 电阻，为什么会测出两个阻值？ | 对照[伏安法接线图](docs/电路绘图验收样图/四图对照.png)。在[仿真示例](docs/电路绘图Skill验收.md)中，电流表内阻为 1 Ω，电压表内阻为 1 000 Ω。电流表内接时算入了它的电阻，得到 101 Ω。外接时算入了电压表支路的电流，得到约 90.91 Ω。 |

自由接线适合观察单电源电路的通断。数值检查只覆盖受支持的稳态电路。继电器、变压器等示意元件可核对接线，不能据此推算实际器件的工作参数。

## 用中文提问和改图

需要 AI 时，联网打开「设置」→「数据管理」→「模型服务」，配置自己的 DeepSeek 或兼容 OpenAI 接口的服务。选「AI 助学」，试着连续提问：

> 画一个两灯并联的电路，一个开关同时控制两盏灯。
>
> 把开关移到 L₂ 所在的支路。断开开关，哪盏灯还亮？为什么？

先在图上追踪电流，再核对回答。提问和附件会发送到配置的服务。请勿上传带有学生姓名、人脸或其他身份信息的材料，也不要在公开反馈中粘贴密钥。

[查看教学规则](cloudfunctions/middle-school-circuits/SKILL.md) · [课程题型与接线判据](cloudfunctions/middle-school-circuits/references/curriculum.md) · [提交教学反馈](https://github.com/mirtabesy821-source/circuit-lab/issues/new)

## 开发与贡献

欢迎提交可复现的错接案例、教材中的等效画法或界面问题。请附上初始接线、操作、预期与实际结果。详见[贡献指南](CONTRIBUTING.md)。

[架构设计](docs/系统架构.md) · [上游聊天底座](docs/chat-demo.zh-CN.md) · [测试目录](tests/)

| 要做什么 | 从哪里开始 |
| --- | --- |
| 修改原站首页、小路和语音交互 | [小路网页源文件](循图问电-动态助手.html)，构建时生成首页和下载版 |
| 修改独立画布工作区和小屏布局 | [前端源码](src/)，本地预览路径为 `/workspace.html` |
| 修改课堂电路规则或回归用例 | [教学云函数](cloudfunctions/middle-school-circuits/) · [网页测试](tests/) |
| 让 USB 语音板控制网页 | [语音板固件及接入说明](firmware/voice-board-3.5b/README.md) |
| 在 ESP32-S3 3.5B 上使用电路实验 | [USB 镜像显示与触控](firmware/esp32-35b/) · [独立运行的电路实验固件](firmware/standalone-35b/) |

### 本地运行

使用与 [CI](.github/workflows/pages.yml) 一致的 Node.js 24 和 pnpm 12.6.0。

```sh
git clone https://github.com/mirtabesy821-source/circuit-lab.git
cd circuit-lab
pnpm install --frozen-lockfile
pnpm dev
```

打开[本地首页](http://localhost:8090/)或[独立工作区](http://localhost:8090/workspace.html)。修改后运行以下检查，再在浏览器里复现实验。

```sh
pnpm type
pnpm lint
pnpm test
pnpm build
```

本地预览、原站首页和下载文件使用同一份 `循图问电-动态助手.html`。修改小路时编辑这份原页。`pnpm build` 会将其原样写入 `dist/index.html` 和 `循图问电.html`。从 `src/` 构建的工作区继续通过 `/workspace.html` 访问。需要额外的本地副本时，在忽略提交的 `.env.standalone` 中设置 `HTML_COPY_PATH` 为目标 HTML 的绝对路径。

<details>
<summary>维护者说明 · 分支、构建和教学规则</summary>

队友的功能分支先合入 `hackathon` 做比赛验收，`integrate/lesson-01` 用于发布原站。发布工作流会同步 `main` 上的下载文件。每轮发布后，再将已验收的发布提交合入 `main`，同步源码、测试和素材。可用 `git log --oneline origin/main..origin/integrate/lesson-01` 检查还有哪些发布提交待合入。

每轮画图先从 CloudBase 云函数 `circuit-teaching-skill` 读取课堂规则，再把规则作为系统指令交给所选模型。追问后的修改和重新生成也走同一入口。读取失败可重试，画布保留上一张图。技能服务只提供规则，学生的提示词和个人 API Key 沿用原有模型通道。

维护时修改[技能正文](cloudfunctions/middle-school-circuits/SKILL.md)，按[教材图例与验收题](cloudfunctions/middle-school-circuits/references/教材图例.md)核对接法，运行 `node --test tests/*.test.mjs`。将 `cloudfunctions/middle-school-circuits/` 中的文件作为云函数代码包根目录，入口为 `index.main`，更新既有函数后，下一次请求即读取新版。[运行中的技能接口](https://strong-dormouse-d9f7ezk93f481fbf-1529811017.ap-shanghai.app.tcloudbase.com/circuit-teaching-skill)

</details>

<details>
<summary>更多操作 · 对照视图、家庭用电和伏安法</summary>

在画布底部输入「我家有微波炉、冰箱和电视，它们组成的电路是什么样的？」。生成后可在「实物图」「电路图」「双图对照」间切换。宽屏并排对照，窄屏上下对照；按「+」查看接线细节，按「适合窗口」回到全图宽度。继续发送「去掉电视」，两种视图会一起更新。从历史记录打开会话可以回看最后一次成功生成的电路。

点顶栏「添加元件」，可点选或拖入电池、开关和灯泡。依次点两个接线端即可连线，也可以选中第一个端子后切图，再点第二个。两种视图共用一套接线，均可移动元件或选中导线删除。闭合开关后，接线问题会在当前视图对应端子旁编号。点击编号后，说明框会在编号附近寻找空白，并用虚线指向对应位置。在底部追问「这里为什么不亮？」，原因和改法会显示在该编号的说明区。继续说「帮我补上这根线」，AI 会根据最新画布修改。当前自由接线模拟用于单电源电路的通断观察。

在 AI 模式输入「生成伏安法测量电阻的电路图」，标准图会接入待测电阻、两只电表和用于限流的滑动变阻器。默认示例用电流表外接法，电压表只跨待测电阻。输入「画电流表内接的伏安法测电阻电路」时，电压表跨电流表与待测电阻。两图均可改线，对支持的稳态电路可检查电压、电流和测量电阻。见[限流、分压和伏安法四图对照](docs/电路绘图验收样图/四图对照.png)和[验图记录](docs/电路绘图Skill验收.md)。

布线器按整图规划两种视图的导线，给无电气连接的跨线留隙，在分支端子绘制实心点。在「添加元件」中展开「实验元件与仪表」，可选择定值电阻、双掷开关、电表、变阻器以及电磁元件。双控灯可以逐一拨动两只开关观察四种状态；多端元件可以按接线柱分组建图。继电器、变压器等仅作示意的器件可核对端子，数值验图会明确返回未验证原因。课内题型、接线与测量判据见[中学电学选图与接线](cloudfunctions/middle-school-circuits/references/curriculum.md)。

</details>

## 语音与开发板

通过 HTTPS 或 localhost 打开网页，点击小路并允许麦克风访问即可语音交流。可以拖动小路换位置，语音提问或请它操作当前电路。小路默认朗读新回答，可在设置中关闭朗读或调整是否走动。网页会记住之前的选择。关麦会释放麦克风。普通语音提问保留输入框中的草稿和待发附件。

小路支持浏览器原生语音识别及 DeepSeek ASR。模型回答使用设置中选定的聊天服务。首页、工作台和下载版均内置同一套普通话女声。用户点击网页后，浏览器用 Web Audio 本地合成新回答，朗读过程可以断网使用。

网页画布可独立使用。要用 ESP32-S3-Touch-LCD-3.5B 语音改图，请在电脑 Chrome/Edge 通过 HTTPS 或 localhost 打开网页，从顶栏「连接语音板」选择已运行配套协议固件的设备。按住说话、松开后自动转写并修改当前电路，指代不清时先选择元件，整句改动可一键撤销。浏览器不支持 Web Serial 时，面板会显示兼容提示，画布仍可正常搭建。详见[接入协议与使用说明](docs/USB语音板接入.md)及[配套固件源码](firmware/voice-board-3.5b/README.md)。

## 许可与致谢

循图问电基于 [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo) 开发。项目使用 [MIT 许可证](LICENSE)。分发构建产物时请保留 `dist/LICENSE`。第三方依赖遵循各自的许可证。

音库使用程雅丽录制的普通话音节，由 Cameron Wong 和 Silas S. Brown 编辑。本项目调整了音高、时长和采样率。汉字及词组读音取自 pinyin-pro 3.29.5。来源和完整许可随网页保存在 `xiaolu-local-voice-data` 中。[原始 WAV 和 GPL-3.0-or-later 许可](https://github.com/ssb22/yali-voice/tree/faf0bd8a1e121243d3ad3a5b380136787c018233) · [注音词典及 MIT 许可](https://github.com/zh-lx/pinyin-pro)
