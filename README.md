# 循图问电 · circuit-lab

[打开循图问电（花生壳）](https://5km5k6.gicp.fun/)。访客可以直接使用电路画布，开发分支每次成功发布后，刷新此网址即可看到新版。

[下载单文件演示版](https://github.com/mirtabesy821-source/circuit-lab/raw/refs/heads/main/循图问电.html)。保存后双击 HTML 即可手动搭电路。AI 画图和追问需要联网，并在设置中填写自己的 DeepSeek API Key。

`main` 是完整源码入口，包含网页版、课堂实验、小路助手及三套开发板固件。首次下载或开始开发时使用这个分支。

一个为初中物理《串联和并联》设计的个人项目，基于 [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo)。学生用中文描述电路，在同一画布查看电路图和实物电路示意图，并操作开关观察两灯电路或家庭用电的闭合通路。

[系统架构、开发顺序与上线验收](docs/系统架构.md) · [聊天底座中文说明](README.zh-CN.md)

## 仓库导航

| 要做什么 | 从哪里开始 |
| --- | --- |
| 修改原站首页、小路和语音交互 | [小路网页源文件](循图问电-动态助手.html)，构建时生成首页和下载版 |
| 修改独立画布工作区和小屏布局 | [前端源码](src/)，本地预览路径为 `/workspace.html` |
| 修改课堂电路规则或回归用例 | [教学云函数](cloudfunctions/middle-school-circuits/) · [网页测试](tests/) |
| 让 USB 语音板控制网页 | [语音板固件及接入说明](firmware/voice-board-3.5b/README.md) |
| 在 ESP32-S3 3.5B 上使用电路实验 | [USB 镜像显示与触控](firmware/esp32-35b/) · [独立运行的电路实验固件](firmware/standalone-35b/) |

队友的功能分支先合入 `hackathon` 做比赛验收，`integrate/lesson-01` 用于发布原站。发布工作流会同步 `main` 上的下载文件。每轮发布后，再将已验收的发布提交合入 `main`，同步源码、测试和素材。可用 `git log --oneline origin/main..origin/integrate/lesson-01` 检查还有哪些发布提交待合入。

## 本地运行

使用与仓库 CI 一致的 Node.js 24 和 pnpm 12.6.0。首次在新电脑开发时，在 Git Bash 中执行以下命令。已有本地副本时，直接进入项目目录。

```sh
git clone https://github.com/mirtabesy821-source/circuit-lab.git
cd circuit-lab
pnpm install --frozen-lockfile
pnpm dev
```

打开 [本地网页](http://localhost:8090)，在设置中配置 DeepSeek API Key。在画布底部输入「我家有微波炉、冰箱和电视，它们组成的电路是什么样的？」。生成后可在「实物图」「电路图」「双图对照」间切换。宽屏并排对照，窄屏上下对照；按「+」查看接线细节，按「适合窗口」回到全图宽度。继续发送「去掉电视」，两种视图会一起更新。从历史记录打开会话可以回看最后一次成功生成的电路。

点顶栏「添加元件」，可点选或拖入电池、开关和灯泡。依次点两个接线端即可连线，也可以选中第一个端子后切图，再点第二个。两种视图共用一套接线，均可移动元件或选中导线删除。闭合开关后，接线问题会在当前视图对应端子旁编号。点击编号后，说明框会在编号附近寻找空白，并用虚线指向对应位置。在底部追问「这里为什么不亮？」，原因和改法会显示在该编号的说明区。继续说「帮我补上这根线」，AI 会根据最新画布修改。当前自由接线模拟用于单电源电路的通断观察。

每次完成一个可操作的功能就运行类型检查、代码检查，并在浏览器走一遍对应实验。

```sh
pnpm type
pnpm lint
pnpm test
pnpm build
```

本地预览、原站首页和下载文件使用同一份 `循图问电-动态助手.html`。修改小路时编辑这份原页。`pnpm build` 会将其原样写入 `dist/index.html` 和 `循图问电.html`。从 `src/` 构建的工作区继续通过 `/workspace.html` 访问。需要额外的本地副本时，在忽略提交的 `.env.standalone` 中设置 `HTML_COPY_PATH` 为目标 HTML 的绝对路径。

## 网页语音对话

通过 HTTPS 或 localhost 打开网页，点击小路并允许麦克风访问即可语音交流。可以拖动小路换位置，语音提问或请它操作当前电路。小路默认朗读新回答，可在设置中关闭朗读或调整是否走动。网页会记住之前的选择。关麦会释放麦克风。普通语音提问保留输入框中的草稿和待发附件。

小路支持浏览器原生语音识别及 DeepSeek ASR。模型回答使用设置中选定的聊天服务。首页、工作台和下载版均内置同一套普通话女声。用户点击网页后，浏览器用 Web Audio 本地合成新回答，朗读过程可以断网使用。

音库使用程雅丽录制的普通话音节，由 Cameron Wong 和 Silas S. Brown 编辑。本项目调整了音高、时长和采样率。汉字及词组读音取自 pinyin-pro 3.29.5。来源和完整许可随网页保存在 `xiaolu-local-voice-data` 中。[原始 WAV 和 GPL-3.0-or-later 许可](https://github.com/ssb22/yali-voice/tree/faf0bd8a1e121243d3ad3a5b380136787c018233) · [注音词典及 MIT 许可](https://github.com/zh-lx/pinyin-pro)

## USB 语音板

网页画布可独立使用。要用 ESP32-S3-Touch-LCD-3.5B 语音改图，请在电脑 Chrome/Edge 通过 HTTPS 或 localhost 打开网页，从顶栏「连接语音板」选择已运行配套协议固件的设备。按住说话、松开后自动转写并修改当前电路，指代不清时先选择元件，整句改动可一键撤销。浏览器不支持 Web Serial 时，面板会显示兼容提示，画布仍可正常搭建。详见[接入协议与使用说明](docs/USB语音板接入.md)及[配套固件源码](firmware/voice-board-3.5b/README.md)。

## 中学物理绘图技能

在 AI 模式输入「生成伏安法测量电阻的电路图」，标准图会接入待测电阻、两只电表和用于限流的滑动变阻器。默认示例用电流表外接法，电压表只跨待测电阻。输入「画电流表内接的伏安法测电阻电路」时，电压表跨电流表与待测电阻。两图均可改线，对支持的稳态电路可检查电压、电流和测量电阻。见[限流、分压和伏安法四图对照](docs/电路绘图验收样图/四图对照.png)和[验图记录](docs/电路绘图Skill验收.md)。

布线器按整图规划两种视图的导线，给无电气连接的跨线留隙，在分支端子绘制实心点。在「添加元件」中展开「实验元件与仪表」，可选择定值电阻、双掷开关、电表、变阻器以及电磁元件。双控灯可以逐一拨动两只开关观察四种状态；多端元件可以按接线柱分组建图。继电器、变压器等仅作示意的器件可核对端子，数值验图会明确返回未验证原因。课内题型、接线与测量判据见[中学电学选图与接线](cloudfunctions/middle-school-circuits/references/curriculum.md)。

每轮画图先从 CloudBase 云函数 `circuit-teaching-skill` 读取课堂规则，再把规则作为系统指令发给 DeepSeek。追问后的修改和重新生成也走同一入口。读取失败可重试，画布保留上一张图。技能服务只提供规则，学生的提示词和个人 API Key 沿用原有模型通道。

维护时修改[技能正文](cloudfunctions/middle-school-circuits/SKILL.md)，按[教材图例与验收题](cloudfunctions/middle-school-circuits/references/教材图例.md)核对接法，运行 `node --test tests/*.test.mjs`。将 `cloudfunctions/middle-school-circuits/` 中的文件作为云函数代码包根目录，入口为 `index.main`，更新既有函数后，下一次请求即读取新版。[运行中的技能接口](https://strong-dormouse-d9f7ezk93f481fbf-1529811017.ap-shanghai.app.tcloudbase.com/circuit-teaching-skill)

## 许可证

项目使用 [MIT 许可证](LICENSE)。分发构建产物时请保留 `dist/LICENSE`。第三方依赖遵循各自的许可证。
