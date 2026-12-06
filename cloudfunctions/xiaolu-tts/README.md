# 小路语音代理云函数（`xiaolu-tts`）

用于为在线站点（如 `https://5km5k6.gicp.fun/`）转发硅基流动 CosyVoice2 语音合成请求，使访客无需在浏览器填写个人 API Key 即可使用小路的克隆音色。

## 部署步骤（腾讯云 CloudBase HTTP 云函数）

1. **创建/上传云函数**：
   将 `cloudfunctions/xiaolu-tts/` 作为云函数代码根目录部署为 **Node.js Web 函数**（入口为 `scf_bootstrap`，监听 `0.0.0.0:9000`），并开启 HTTP 访问服务（路径建议设为 `/xiaolu-tts`）。
2. **配置环境变量**：
   - `SILICONFLOW_API_KEY`（必填）：你的硅基流动 API Key（不要提交到 Git 仓库）。
   - `SILICONFLOW_VOICE`（可选）：默认已设为克隆音色 `speech:xiaolu-yuanqi:d909da5sssvc73dpjmsg:lvzxykbalxgdmyhzidsk`。
   - `ALLOWED_ORIGINS`（可选）：允许跨域调用的站点来源列表，默认 `https://5km5k6.gicp.fun,http://localhost:8090,http://127.0.0.1:8090`。
3. **接入前端**：
   打开网页「设置 → 通用设置 → 小路 → 专属音色 → 代理地址（可选）」，填入 CloudBase 生成的 HTTP 访问地址（例如 `https://<env>.ap-shanghai.app.tcloudbase.com/xiaolu-tts`），点击「保存音色」并「试听一句」即可。
