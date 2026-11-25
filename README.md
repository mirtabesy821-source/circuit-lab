# 循图问电 · circuit-lab

[打开循图问电](https://circuit-lab.mirtabesy821.chatgpt.site/)。访客可以直接使用电路画布，开发分支每次成功发布后，刷新此网址即可看到新版。

[下载单文件演示版](https://github.com/mirtabesy821-source/circuit-lab/raw/refs/heads/main/循图问电.html)。保存后双击 HTML 即可手动搭电路。AI 画图和追问需要联网，并在设置中填写自己的 DeepSeek API Key。

`integrate/lesson-01` 是演示版的源码分支。推送更新后，GitHub Actions 从该分支构建，并把同一份 HTML 写入开发分支和 `main`。上方的下载链接始终指向 `main`。

一个为初中物理《串联和并联》设计的个人项目，基于 [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo)。首版目标是让学生用中文描述接法，先预测，再操作两盏灯和一个总开关，最后用闭合通路解释观察到的现象。

[系统架构、开发顺序与上线验收](docs/系统架构.md) · [聊天底座中文说明](README.zh-CN.md)

## 本地运行

使用与仓库 CI 一致的 Node.js 24 和 pnpm 12.6.0。首次在新电脑开发时，在 Git Bash 中执行以下命令。已有本地副本时，直接进入项目目录。

```sh
git clone https://github.com/mirtabesy821-source/circuit-lab.git
cd circuit-lab
pnpm install --frozen-lockfile
pnpm dev
```

打开 [本地网页](http://localhost:8090)。每次完成一个可操作的功能就运行类型检查、代码检查，并在浏览器走一遍对应实验。

```sh
pnpm type
pnpm lint
NODE_ENV=production pnpm exec rspack build -c rspack.config.ts
```

构建产物在 `dist/`。课堂版计划通过 CloudBase 云函数访问 DeepSeek，项目密钥配置在服务端。

## 许可证

项目使用 [MIT 许可证](LICENSE)。分发构建产物时请保留 `dist/LICENSE`。第三方依赖遵循各自的许可证。
