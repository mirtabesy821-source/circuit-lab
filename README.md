# 循图问电 · circuit-lab

[打开循图问电](https://circuit-lab.mirtabesy821.chatgpt.site/)。访客可以直接使用电路画布，开发分支每次成功发布后，刷新此网址即可看到新版。

[下载单文件演示版](https://github.com/mirtabesy821-source/circuit-lab/raw/refs/heads/main/循图问电.html)。保存后双击 HTML 即可手动搭电路。AI 画图和追问需要联网，并在设置中填写自己的 DeepSeek API Key。

一个为初中物理《串联和并联》设计的个人项目，基于 [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo)。学生用中文描述电路，在同一画布查看电路图和实物电路示意图，并操作开关观察两灯电路或家庭用电的闭合通路。

[系统架构、开发顺序与上线验收](docs/系统架构.md) · [聊天底座中文说明](README.zh-CN.md)

## 本地运行

使用与仓库 CI 一致的 Node.js 24 和 pnpm 12.6.0。首次在新电脑开发时，在 Git Bash 中执行以下命令。已有本地副本时，直接进入项目目录。

```sh
git clone https://github.com/mirtabesy821-source/circuit-lab.git
cd circuit-lab
pnpm install --frozen-lockfile
pnpm dev
```

打开 [本地网页](http://localhost:8090)，在设置中配置 DeepSeek API Key。在画布底部输入「我家有微波炉、冰箱和电视，它们组成的电路是什么样的？」。生成完成后，画布左侧显示实物图，右侧显示电路图。继续发送「去掉电视」，两张图会一起更新。从历史记录打开会话可以回看最后一次成功生成的电路。

从右侧元件栏拖入电池、开关和灯泡，依次点击两个接线端即可连线。左右图共用一套接线，任一侧都能移动元件或选中导线删除。闭合开关后，接线问题会在电路图对应端子旁编号。点击编号后，说明框会在编号附近寻找空白，并用虚线指向对应位置。在底部追问「这里为什么不亮？」，原因和改法会显示在该编号的说明区。继续说「帮我补上这根线」，AI 会根据最新画布修改。当前自由接线模拟用于单电源电路的通断观察。

每次完成一个可操作的功能就运行类型检查、代码检查，并在浏览器走一遍对应实验。

```sh
pnpm type
pnpm lint
pnpm build
```

本机运行 `pnpm dev` 时，保存前端改动会刷新仓库根目录的 `循图问电.html`。`pnpm build` 会生成同一份单文件和 `dist/` 网站。需要额外的本地副本时，在忽略提交的 `.env.standalone` 中设置 `HTML_COPY_PATH` 为目标 HTML 的绝对路径。

`integrate/lesson-01` 是演示版的源码分支。推送更新后，GitHub Actions 从该分支构建，并把同一份 HTML 写入开发分支和 `main`。上方的下载链接始终指向 `main`。

## 中学物理绘图技能

布线器按整图规划两侧相同的导线，给无电气连接的跨线留隙，在分支端子绘制实心点。右栏的「实验元件与仪表」包含定值电阻、双掷开关、电表、变阻器以及电磁元件。双控灯可以逐一拨动两只开关观察四种状态；仪表、继电器、变压器等使用可编辑教学原理图，画布只核对可判定的接线问题。课内题型、接线与测量判据见[中学电学选图与接线](cloudfunctions/middle-school-circuits/references/curriculum.md)。

每轮画图先从 CloudBase 云函数 `circuit-teaching-skill` 读取课堂规则，再把规则作为系统指令发给 DeepSeek。追问后的修改和重新生成也走同一入口。读取失败可重试，画布保留上一张图。技能服务只提供规则，学生的提示词和个人 API Key 沿用原有模型通道。

维护时修改[技能正文](cloudfunctions/middle-school-circuits/SKILL.md)，按[教材图例与验收题](cloudfunctions/middle-school-circuits/references/教材图例.md)核对接法，运行 `node --test tests/*.test.mjs`。将 `cloudfunctions/middle-school-circuits/` 中的文件作为云函数代码包根目录，入口为 `index.main`，更新既有函数后，下一次请求即读取新版。[运行中的技能接口](https://strong-dormouse-d9f7ezk93f481fbf-1529811017.ap-shanghai.app.tcloudbase.com/circuit-teaching-skill)

## 许可证

项目使用 [MIT 许可证](LICENSE)。分发构建产物时请保留 `dist/LICENSE`。第三方依赖遵循各自的许可证。
