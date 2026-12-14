# Contributing to Circuit Lab · 参与循图问电

[English overview](README.md) · [中文首页](README.zh-CN.md) · [Open an issue / 提交反馈](https://github.com/mirtabesy821-source/circuit-lab/issues/new)

## Share an experiment · 分享实验

Teachers and students can contribute a circuit, a confusing explanation or an equivalent wiring the checker missed. Write in English or Chinese. A sketch and a short description are enough.

欢迎师生用中文或英文分享一道题、一种等效接法，或一句容易误解的讲解。可按下表描述问题。示例是一项可复现的检查，提交时请填入你自己的观察。

| Include / 请说明 | Example / 示例 |
| --- | --- |
| Starting state / 初始状态 | One battery, two lamps in parallel, main switch S closed. 一节电池，两灯并联，总开关 S 闭合。 |
| Action / 操作 | Remove L₂ without changing the L₁ branch. 保留 L₁ 支路，移除 L₂。 |
| Prediction / 预期 | L₁ stays lit because its loop is complete. L₁ 所在回路仍然闭合，灯应继续亮。 |
| Observation / 实际结果 | Record the lamp state in both views and any warning. 写下两种视图中的灯态和检查提示。 |
| Environment / 环境 | Include browser, device and whether you used the website, downloaded HTML or local workspace. 注明浏览器、设备和使用入口。 |

Remove API keys, names, faces and other personal information before posting. For a measurement, include units, meter ranges and switch positions.

公开前请移除密钥、姓名、人脸等个人信息。若涉及读数，请写明单位、量程和开关状态。

## Test a change · 验证改动

Follow the [local setup](README.md#run-locally) or [本地运行说明](README.zh-CN.md#本地运行). Use the smallest test that covers the behavior first. For example, check branch currents and prediction exercises with this command.

先运行与改动相关的测试。例如，检查并联电流与预测实验时可执行以下命令。

```sh
node --test tests/parallel-current.test.mjs tests/inquiry-mode.test.mjs
```

For code changes, run the project checks and repeat the experiment in the browser. Include the steps and results in your pull request. For documentation, preview both READMEs and open the affected links.

修改代码后运行项目检查，在浏览器里重做实验，并在拉取请求中记录步骤和结果。修改文档时，预览两个语言版本并检查涉及的链接。

```sh
pnpm type
pnpm lint
pnpm test
pnpm build
```

Edit [the source page](循图问电-动态助手.html) for the main app or [src/](src/) for the independent workspace. The build generates `循图问电.html`. For a circuit change, add a [regression test](tests/) that checks the connections or readings even if the drawing layout changes.

原站改动请编辑[源页面](循图问电-动态助手.html)，独立工作区改动请编辑 [src/](src/)。下载版 `循图问电.html` 由构建生成。修改电路逻辑时，请补充[回归测试](tests/)，用连接关系或读数验证结果，让等效画法也能通过。
