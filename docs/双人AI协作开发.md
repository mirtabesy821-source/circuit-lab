# 《一句话搭电路》双人 AI 开发指南

两位成员各自用 AI 写代码，**A 统一向 GitHub 推送、集成和部署，B 用自己的授权账号拉取源码、在本地提交并把 Git 补丁交给 A**。补丁带有 B 的作者身份，可以把多个提交、文件新增、删除以及二进制资源一起交付。首次合作按第 1–6 节走一遍；日常复用第 4–7 节。

| 项目 | 约定 |
| --- | --- |
| 团队仓库 | [mirtabesy821-source/circuit-lab](https://github.com/mirtabesy821-source/circuit-lab)，Git 远程名为 `origin` |
| 官方底座 | [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo)，本次导入基线为 [v0.1.4 对应提交](https://github.com/deepseek-ai/chat-demo/commit/cdf9617c5f265d58e0e1805635b2c10a3d41284d) |
| 共同版本 | A 发布的 `origin/main`。A 将同一个完整提交号发给 B，双方从约定基点开始 |
| 功能与接口 | [系统架构与分工](系统架构与分工.md) 是职责、模块边界和接口约定的共同依据 |
| 项目资料 | [上游中文运行说明](../README.zh-CN.md)、[项目命令](../package.json)、[许可证](../LICENSE) |

## 1. 仓库所有者邀请另一人

1. 另一位成员注册或登录自己的 GitHub 账号，将**用户名**发给仓库所有者。
2. 所有者进入团队仓库，打开 **Settings → Collaborators → Add people**，核对用户名后发送邀请。
3. 被邀请者用收到邀请的账号在 GitHub 通知或邀请邮件中选择 **Accept invitation**。随后在浏览器打开上面的仓库链接，应能看到 `src/`、`pnpm-lock.yaml` 和本指南。私库返回 404 时，先检查当前账号以及邀请是否已经接受。
4. 双方确认 A 是唯一推送和部署的人。个人私库邀请通常会授予协作者写权限；B 在本项目只做 clone、fetch 和 pull，代码通过下面的补丁交付。A 和 B 各自用自己的账号登录、自己的署名提交。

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

## 4. A 发任务，双方并行开发

A 在仓库根目录执行 `git fetch origin`、`git rev-parse origin/main`，把**完整提交号**、任务、验收用例发给 B。分工和接口以[系统架构与分工](系统架构与分工.md)为准。

两人先用 `git status --short --branch` 确认上次工作已保存。随后分别打开 Git Bash，把下方引号中的文字替换为同一个 SHA。任务首次开始时建分支；第二天继续工作用 `git switch 分支名`。

**A 的电脑**（开发和接收补丁）

```bash
TASK_BASE="填本轮的40位提交号"
git fetch origin
git switch --no-track -c integrate/lesson-01 "$TASK_BASE"
```

**B 的电脑**（本地开发）

```bash
TASK_BASE="填A发来的40位提交号"
git fetch origin
git switch --no-track -c work/b-circuit-01 "$TASK_BASE"
```

双方各自在自己的分支上写代码、验证和提交。用 `git diff` 看改动，`git add -- 实际文件路径` 选择本次任务文件，再用 `git diff --cached` 检查并 `git commit -m "写清完成的行为"`。B 的提交保留在 B 的电脑，下一节说明怎样交给 A。

**给 A 的 AI**

> 读取 docs/系统架构与分工.md 和 docs/双人AI协作开发.md。核对当前 Git 分支，在本轮集成分支完成 A 的任务并运行对应检查。收到 B 的补丁后用 git am --3way 导入，核实作者、接口和验收用例。向我报告提交号、验证结果和拟推送的分支，按本轮授权统一推送或部署。

**给 B 的 AI**

> 读取 docs/系统架构与分工.md 和 docs/双人AI协作开发.md。核对 A 发来的完整基点，在我自己的本地分支完成 B 的任务并测试。用我的提交署名提交，只导出本批改动，给我补丁文件、基点、截止提交号和测试记录。GitHub 推送、集成和部署由 A 统一处理。

## 5. B 把本次代码交给 A

B 先完成本地提交，确认 `git status --short` 为空。**第一次交付**把 BASE 设为 A 发的起始提交号；**同一任务第二次交付**把 BASE 设为上一批 **A 已确认收到并集成的 B 原始 TIP**。这样只会导出新写的提交。

在 B 的 Git Bash、项目根目录执行：

```bash
BASE="填本批基点的40位提交号"
TIP=$(git rev-parse HEAD)
git log --reverse --oneline "$BASE..$TIP"
```

看到列表中只有本轮应交的提交后，执行：

```bash
PATCH="../circuit-B-${BASE:0:12}-${TIP:0:12}.mbox"
git format-patch --binary --full-index --stdout "$BASE..$TIP" > "$PATCH"
printf '基点 %s\n截止 %s\n文件 %s\n' "$BASE" "$TIP" "$PATCH"
```

通过双方约定的私密渠道把 **`.mbox` 原文件 + 基点 BASE + 截止 TIP + 测试记录** 发给 A。测试记录可以很短，例如“开关与断灯用例通过，手机端未测”。文件保存在仓库的上一级。保留自己的分支，收到回执后才把这批 TIP 用作下一批的基点。

遇到提交列表为空、出现已交过的提交、含有合并提交或改过分支历史时，先停下并向 A 核对上一批回执。若必须换到更新的主线，先保留旧分支，从 A 给的新 SHA 另开分支，只把双方确认尚未接收的提交逐个 `git cherry-pick 提交号`，重新测试，再按第一批导出。

## 6. A 接收、推送，两台电脑同步

A 把 `.mbox` 放到仓库上一级，确认正在本轮集成分支上、自己的修改都已提交。先对照上一批回执：第一批 BASE 应等于本轮基点；增量 BASE 应等于已集成的 B 原始 TIP。同一个 TIP 已有回执时，直接把回执发给 B。

```bash
git switch integrate/lesson-01
git status --short --branch
BEFORE=$(git rev-parse HEAD)
git am --3way "../填B发来的实际文件名.mbox"
```

**如果有冲突**，运行 `git status` 和 `git am --show-current-patch=diff` 定位；两人确认应保留的行为后，A 修改文件，执行 `git add -- 已解决的文件` 和 `git am --continue`。需要重选批次时，用 `git am --abort` 回到导入前的状态。

导入成功后查看作者和改动，再跑第 3 节的检查及本轮业务用例。A 能在作者栏看到 B 的名字。

```bash
git log --reverse --format='%h %an <%ae> %s' "$BEFORE..HEAD"
git diff --stat "$BEFORE" HEAD
git rev-parse HEAD
```

A 回执示例：“已集成你交付的 TIP ……，对应我的集成提交 ……，灯态用例通过。”A 导入后的提交号可能和 B 的原始 TIP 不同。B 下一批在自己的电脑上使用**自己的原始 TIP**。

验收通过后由 A 执行 `git push -u origin integrate/lesson-01`，从该分支向 `main` 开 PR，并选 **Create a merge commit** 保留 B 的各次提交。若 `main` 中途前进，A 在当前集成分支执行 `git fetch origin`、`git merge origin/main`，重新验收再更新 PR。遇到非快进提示时查看两侧历史，保留已有提交，避免强制推送。

A 合并后，把 `git fetch origin` 后的 `git rev-parse origin/main` 输出及测试结果发给 B。两人各自在干净的工作区执行：

```bash
git switch main
git pull --ff-only origin main
git rev-parse HEAD
```

两台电脑的 SHA 与 A 发出的相同，即已同步。若 `--ff-only` 中止，先运行 `git log --left-right --oneline main...origin/main` 核对本地主线是否有尚未交付的提交。保留原分支，可从 `origin/main` 另开分支继续，或请 A 协助核对。

## 7. 验收、部署和下一次交接

A 记录已发布的完整提交 SHA、已验证用例和剩余问题。B 拉取后在第二台电脑复测同一学生任务，并将操作、现象和期望反馈给 A。功能分工和验收场景以[系统架构与分工](系统架构与分工.md)为准。

由 A 选定通过验收的提交，把第 3 节构建的 `dist/` 内容（含 `LICENSE`）部署到约定的 CloudBase 测试路径。部署前核对环境、测试路径与上个可用版本，部署后请 B 用手机打开真实网址并比对发布记录。仓库保留的 `.github/workflows/pages.yml` 监听 `main`，针对 GitHub Pages。只需 CloudBase 时 A 可在 **Actions → Deploy GitHub Pages** 的菜单中停用该工作流。腾讯云是否更新，以腾讯云部署记录和真实网址为准。

仓库和补丁只同步已提交的内容。两台电脑各自安装依赖，使用各自的 GitHub 登录身份和 AI 工具。浏览器聊天历史、未提交文件、私人 AI 对话和钥匙不会随 Git 交付。项目 DeepSeek Key 保存在云函数服务端；交接材料使用示例数据，敏感信息不写进代码、补丁或 AI 对话。每轮结束时留下“任务号、B 原始 BASE/TIP、A 集成 SHA、发布 SHA 和网址、已验证项、下一人第一步”。这份记录同时供下一次 AI 会话恢复上下文。
