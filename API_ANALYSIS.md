# TYTY 扩展接口分析与本地化方案

原扩展通过 `chrome.runtime.onMessageExternal` 暴露网页调用接口，网页向扩展发送 `{ action, payload }`。核心能力包括账号密码登录、二维码登录、用户信息、家庭云、文件列表、新建、重命名、删除、下载、上传、分享、订阅和回收站。

本项目不依赖扩展，改为本地 Node.js 后端直接实现天翼云请求签名和接口访问。前端是 `public/index.html` 单文件静态页面；后端提供 `/api/*`。

当前已落地接口：

- `POST /api/login`
- `POST /api/logout`
- `POST /api/qr/init`
- `POST /api/qr/poll`
- `GET /api/me`
- `GET /api/member`
- `GET /api/families`
- `GET /api/files`
- `POST /api/mkdir`
- `POST /api/rename`
- `POST /api/delete`
- `GET /api/recycle`
- `POST /api/recycle/clear`
- `POST /api/recycle/delete`
- `POST /api/recycle/restore`
- `GET /api/download`
- `POST /api/share`

登录后的天翼云 token 使用 `tyy_token` HttpOnly Cookie 存在浏览器侧，后端不把 token 写入本地文件或数据库。

会员状态通过 `GET https://cloud.189.cn/api/order/queryUserLogo.action?sessionKey=...` 查询。`data.vipInfoList` 中存在有效且未过期（`status=1`）的条目时判定为会员；`/api/me` 同时返回 `isMember`、`member` 和完整的 `membership` 信息。
