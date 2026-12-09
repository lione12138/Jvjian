# 句间问题反馈服务

扩展向 Worker 的 `/feedback` 提交匿名反馈，向 `/feedback/reply` 提交带回复邮箱的文字反馈，添加图片时使用 `/feedback/images`。旧版扩展仍可通过 `/feedback/image` 提交单张图片。带图反馈可选填说明和回复邮箱。服务端接收 PNG 或 JPEG，单张压缩后上限为 768 KiB，同一条反馈的图片合计上限为 6 MiB。若图片超过 Apps Script 每封邮件的 250 件附件配额，则把图片放进一个 ZIP 附件。Worker 限制请求大小和发送频率，再调用 Google Apps Script。Apps Script 向配置好的收件人发送反馈内容。带邮箱的反馈会把该地址设为邮件的 `Reply-To`。开发者在邮箱里点击「回复」后，对方能看到开发者用于发出回复的邮箱地址。

1. 将 `Code.gs` 放入独立的 Google Apps Script 项目。把收件地址和随机生成的中转密钥分别保存为脚本属性 `FEEDBACK_TO` 和 `FEEDBACK_TOKEN`。
2. 将脚本部署为网页应用，执行身份设为项目所有者，访问范围设为「任何人」，并由所有者授予发信权限。脚本会在发信前检查中转密钥。
3. 在仓库根目录运行 `npx wrangler deploy --config feedback-worker/wrangler.jsonc`。在 Worker 的密钥设置中添加 `APPS_SCRIPT_URL` 和 `FEEDBACK_TOKEN`，分别填写网页应用的 `/exec` 地址和同一中转密钥。
4. 将 Worker 的 HTTPS 地址加上 `/feedback` 填入 `src/service-worker.js` 的 `FEEDBACK_ENDPOINT`。发一条测试反馈，确认收到邮件后再打包发布。

## 更新现有服务

先在现有 Apps Script 项目保存新版 `Code.gs`，再在「部署 → 管理部署」编辑当前网页应用部署，选择「新版本」并部署，继续使用原有 `/exec` 地址。然后部署新版 Worker，最后发布扩展。保留已有脚本属性和 Worker 密钥。新版 Worker 会等待 Apps Script 确认附件已加入邮件，并在用户留下邮箱时确认已设置回复地址。仅支持文字的旧版服务会拒绝带图请求，普通匿名反馈可以继续走原接口。
