# 《一句话搭电路》双人 AI 开发指南

两位成员各用自己的 GitHub 账号、自己的电脑和自己的 AI 助手，在同一个私有仓库交付代码。A 负责把学生的话转换为实验指令，B 负责把指令变成可操作、可验证的电路。第一版共同验收的场景是：输入“两盏灯并联，一个总开关控制”，页面出现电路，断开一盏灯的接点，另一盏仍能发光。

| 项目 | 约定 |
| --- | --- |
| 团队仓库 | [mirtabesy821-source/circuit-lab](https://github.com/mirtabesy821-source/circuit-lab)，Git 远程名为 `origin` |
| 官方底座 | [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo)，本次导入基线为 [v0.1.4 对应提交](https://github.com/deepseek-ai/chat-demo/commit/cdf9617c5f265d58e0e1805635b2c10a3d41284d) |
| 共同版本 | `main`。每一项功能从最新的 `main` 新开分支，使用拉取请求（PR）合并 |
| 项目资料 | [上游中文运行说明](../README.zh-CN.md)、[项目命令](../package.json)、[许可证](../LICENSE) |

## 1. 仓库所有者邀请另一人

1. 另一位成员注册或登录自己的 GitHub 账号，将**用户名**发给仓库所有者。
2. 所有者进入团队仓库，打开 **Settings → Collaborators → Add people**，核对用户名后发送邀请。
3. 被邀请者用收到邀请的账号在 GitHub 通知或邀请邮件中选择 **Accept invitation**。随后在浏览器打开上面的仓库链接，应能看到 `src/`、`pnpm-lock.yaml` 和本指南。私库返回 404 时，先检查当前账号以及邀请是否已经接受。
4. 双方约定谁承担本轮的 A 和 B，并把自己的 GitHub 用户名写在对应任务里。一个人用自己的 AI 修改、检查和提交自己的分支，由另一人审阅。

## 2. 把项目放到自己的电脑

Windows 安装 Git for Windows，在想存放项目的父文件夹中打开 **Git Bash**。新电脑执行下列三行。已有本项目工作副本的成员直接进入原目录，执行最后一行核对远程地址。

```bash
git clone https://github.com/mirtabesy821-source/circuit-lab.git
cd circuit-lab
git remote -v
```

`origin` 的 fetch 和 push 地址都应指向团队仓库。Git 提示身份验证时，通过 Git Credential Manager 的浏览器登录流程选择自己的 GitHub 账号。每个工作副本执行一次以下配置，将引号内文字换成本人的资料，邮箱可以用自己 GitHub 设置中提供的隐私邮箱。

```bash
git config --local user.name "你的署名"
git config --local user.email "你的GitHub提交邮箱"
git status --short --branch
```

此时在自己的 Codex 或其他 AI 编程工具中打开刚克隆的 **`circuit-lab` 文件夹**。请它先报告当前目录、远程地址和分支。使用有 `.git`、`src/`、`package.json` 的这个目录。腾讯云展示首页所在的父文件夹是另一个工作位置。

## 3. 两台电脑各自跑通原版

上游 README 给出的 Node.js 最低版本是 22.12。两人建议直接对齐仓库 [CI 配置](../.github/workflows/pages.yml) 的 **Node.js 24 和 pnpm 12.6.0**。安装 Node.js 后，在 Git Bash 中执行以下命令。已有匹配版本的电脑可跳过安装 pnpm 的一行。

```bash
node --version
npm install --global pnpm@12.6.0
pnpm --version
pnpm install --frozen-lockfile
pnpm dev
```

浏览器打开 [本机预览页](http://localhost:8090)，确认出现中文聊天页面。在启动服务的终端按 **Ctrl+C** 可停止。两台电脑的 localhost 各自指向本机，B 要看到 A 的改动，需要先拉取含有该改动的提交再刷新本机预览。原版页面预览和电路逻辑测试均可先进行；原版实际请求 DeepSeek 需要有效的 API Key。

在项目根目录做发布前检查：

```bash
pnpm type
pnpm lint
NODE_ENV=production pnpm exec rspack build -c rspack.config.ts
```

Windows Git Bash 中的最后一行直接调用上游构建器，能避开 Windows 包管理器运行脚本时对 POSIX 语法的差异。Rspack 会清理并重新生成 `dist/`，请把手工编辑的源文件放在 `src/` 或 `docs/`。Linux 或上游 CI 使用 `pnpm build`。构建后应看到 `dist/index.html` 和 `dist/LICENSE`。上游当前没有统一的 `pnpm test` 脚本；新增电路逻辑时，提交者需提供该项测试的实际运行命令。

## 4. 对齐首个接口，再并行开发

双方用一个 GitHub Issue 记录本轮输入、期望输出和验收用例。下列指令是**首轮接口提案**。A 和 B 确认字段后，在第一个小 PR 中提交共享的 TypeScript 类型及示例，合并后再分别实现。后续修改字段时，要让双方看到同一份变更。

```json
{
  "action": "open_experiment",
  "circuit": "two_lamps_parallel",
  "switchPosition": "main"
}
```

| 负责人 | 本轮交付物 | 验收方法 |
| --- | --- | --- |
| A | 学生输入 → 云函数调用 DeepSeek → 返回约定指令或澄清问题。负责请求校验、超时提示、项目调用额度、接入页面入口 | 三种并联的同义说法进入同一实验。对“帮我搭两盏灯”先澄清接法。未知指令和服务不可用均给出明确提示 |
| B | 电路指令 → 电源、开关、灯和连接关系 → 可操作的电路和实验记录。负责计算和画面，可在新建的 `src/features/circuit/` 下组织代码 | 在串联和并联两种接法中切换总开关、断开一盏灯接点、复位。B 的测试直接传入示例指令，用户页面根据真实输入运行 |
| A 与 B | A 接页面入口，B 确认电路行为；各用自己的电脑跑完整流程 | 同样是“同时亮灭”，学生能通过断开一盏灯判断另一盏是否仍有闭合通路；换一张布局后还能独立判断 |

首轮同步接口可以集中在一项任务里。随后两人从同一版 `main` 开始。A 优先读 `src/services/api/`、`src/services/chat/` 和 `src/app/`；B 优先读前端组件、样式和双方约定的指令。新增目录属于项目计划。若两边都要修改公共入口、依赖或类型，先在任务中指定一人负责该处，再由对方审查。

## 5. 两个 AI 同时工作的日常操作

每天开始时各自在项目目录执行下面三行。若状态显示有上次未完成的修改，先回到原任务继续提交，或请自己的 AI 检查并解释这些改动，再切换任务。

```bash
git status --short --branch
git switch main
git pull --ff-only origin main
```

**A 的电脑**执行 `git switch -c feature/chat-command`。**B 的电脑**执行 `git switch -c feature/circuit-panel`。每个名字只在该任务首次执行；第二天继续同一项任务使用 `git switch 分支名`。在 AI 编程工具中分别贴入对应指令，可直接附上任务链接。

**给 A 电脑上 AI 的任务**

> 读取 docs/双人AI协作开发.md、当前任务和上游 API 调用代码。核对 origin、当前分支和未提交改动。在 feature/chat-command 完成学生输入到共享实验指令的转换，含糊输入需要追问，错误或超时明确提示。课程的首个输入是“两灯并联，一个总开关”。保留 B 的电路实现，页面入口由 A 集成。先给最小改动范围，按约定执行后跑类型检查、lint 和相关用例，逐条报告实际结果和未验证项。提交本任务涉及的文件并推送自己的分支，准备 PR。线上部署另行安排。

**给 B 电脑上 AI 的任务**

> 读取 docs/双人AI协作开发.md 和已合并的指令定义，核对 origin、当前分支和未提交改动。在 feature/circuit-panel 实现两灯串联、干路开关控制的两灯并联，以及开合、断开一灯接点、复位。灯态由连接关系和开关状态计算。使用共享指令独立测通组件，向 A 给出组件调用方式。补充覆盖两种接法和操作顺序的测试，跑类型检查、lint 和相关用例。提交本任务涉及的文件并推送自己的分支，准备 PR。线上部署另行安排。

**两人分别交付自己的修改。** 先看一遍工作区差异，再选定文件。以下 `git add` 是 B 的示例；A 替换成自己实际改过的路径，测试文件位于其他目录时也要一并选入。

```bash
git status --short
git diff
git add -- src/features/circuit/
git diff --cached
git commit -m "实现两灯电路的开关和断灯验证"
git push -u origin HEAD
```

首次推送后，后续修改只需提交并执行 `git push`。GitHub 页面选择 **Pull requests → New pull request**，`base` 选 `main`，`compare` 选自己的功能分支。在 PR 中写四项：完成的行为、怎么复现、哪些检查已通过、需要对方重点检查什么。贴图时使用示例输入。然后把 **PR 链接**发给另一人。

## 6. 审查、合并、冲突和同步

1. 对方在 PR 的 **Files changed** 里检查范围。A 为 B 核对电路状态是否与预期相同；B 为 A 用新的说法和含糊说法试用。双方用各自账号留下审查结论。
2. 想在本机试对方的分支时，先保存自己的工作，再执行 `git fetch origin`。例如 A 要试 B 的首次提交，可执行 `git switch --track origin/feature/circuit-panel`；本地已存在该分支时执行 `git switch feature/circuit-panel` 和 `git pull --ff-only`。试完再切回自己的分支。
3. 对方已合并到 `main`，自己仍在开发时，先提交手头改动，然后在**自己的功能分支**执行 `git fetch origin`、`git merge origin/main`。若遇冲突，运行 `git status` 看涉及哪些文件，和该文件的另一位作者确认两边意图，逐段整合、验证后 `git add -- 文件路径`、`git commit`、`git push`。需要退出本次冲突处理时可用 `git merge --abort`。让 AI 解释冲突时，要求保留双方需求，给出实际验证结果。
4. PR 通过后点击 **Merge pull request**。合并顺序建议为共享类型 → 两个功能分支 → A 的集成 PR。两台电脑均执行 `git switch main`、`git pull --ff-only origin main`、`git rev-parse --short HEAD`。两人看到相同提交号，即可按同一用例验收。

## 7. 试用网址、凭据和下一次交接

GitHub 保存源码和提交历史。合并到 `main` 后，由当次发布者选定提交，完成上述检查、构建及手机验证，再将 `dist/` **内的文件连同 LICENSE** 发布到 CloudBase 约定的测试路径。当前展示首页和实验测试路径应先分别核对，发布前记下上个可用版本、提交号和部署目标。另一人在自己的手机用实际测试网址复测，记录网址、提交号、设备以及操作结果。

仓库沿用的 `.github/workflows/pages.yml` 是 GitHub Pages 工作流，会响应 `main` 推送。其运行状态与腾讯云发布分开查看。团队若只用 CloudBase，可由所有者在 **Actions → Deploy GitHub Pages** 的菜单中停用该工作流。腾讯云是否已更新，以指定环境的实际发布记录和测试网址为准。

Git 会同步已提交的源代码、课例、指令和测试。两台电脑需要各自安装依赖。浏览器聊天历史、AI 工具中的私人对话、本地未提交改动、GitHub 登录状态和 API 凭据都随各自设备管理。共享上下文放在 Issue、PR 或本指南。项目使用的 DeepSeek Key 配在云函数服务端，由负责人在控制台填写；开发记录和仓库使用占位符。小范围试用使用匿名编号与模拟输入，课堂结果按已获授权的范围保存。

新电脑第一次联调成功的判据：能用自己的账号推送分支并打开 PR；另一人能拉取同一提交并复现结果；发布者能指出手机上测试的是哪一个提交。以后每轮结束时，在 PR 或 Issue 留下“提交号、已验证行为、剩余问题、下一位负责人的第一步”，下一次的 AI 对话便有共同的起点。
