# LiangTV 项目规范

## 项目简介
- **项目名称**：LiangTV（基于 LibreTV 定制的在线视频搜索与播放平台）
- **线上地址**：`https://video.520326.xyz`
- **部署方式**：Cloudflare Pages（推送 `main` 分支自动部署），依赖 `functions/_middleware.js`（注入 `PASSWORD` 哈希）与 `functions/proxy/[[path]].js`（服务端代理）
- **技术栈**：纯前端静态页面（HTML + Tailwind CSS + 原生 ES/JS）+ Cloudflare Pages Functions

## 目录结构约定
- `index.html` / `player.html` / `watch.html` / `about.html`：前端页面入口
- `js/config.js`：全局配置与内置影视采集源（`API_SITES`、`API_CONFIG`）
- `js/customer_site.js`：额外扩展采集源
- `js/search.js`：单源分页搜索请求逻辑
- `js/app.js`：数据源选择、搜索聚合、结果过滤与排序、详情展示
- `js/api.js`：拦截 `/api/*` 请求并转发到 `/proxy/*`（含详情页集数提取）
- `js/douban.js`：首页豆瓣热门推荐与海报加载
- `js/proxy-auth.js` / `js/password.js`：访问密码与代理请求鉴权
- `functions/proxy/[[path]].js`：Cloudflare Pages 代理函数（同时代理 JSON 接口、M3U8 播放列表、以及二进制图片/媒体流）
- `functions/api/sync.js` / `js/cloud-sync.js`：方案 B 私人暗号多端云同步（绑定 Cloudflare KV `LIANGTV_SYNC_KV` / 命名空间 `liangtv-sync`）与「想看清单」收藏管理；前端对暗号做加盐 SHA-256、服务端校验 `PASSWORD` 哈希后再二次加盐作为 KV 键，彼此完全不可见，且带内容指纹去重与节流保护 KV 免费写额度
- `functions/tvbox/douban.js` / `functions/tvbox/img.js`：为极米影视仓提供的专属「海东青┃豆瓣榜单」标准 `type: 1` 接口（含热门/高分/经典/TOP250/热门剧集/国产高分剧，点开详情自动聚合 4 个高清站 m3u8 播放源，带 Cloudflare `caches.default` 边缘缓存；网页端首页豆瓣 TOP250 同步复用）与豆瓣海报白名单边缘缓存代理（网页端首页豆瓣海报同步复用）
- `css/tailwind.built.css` / `tailwind.config.js` / `css/tailwind.input.css`：预编译静态 Tailwind CSS（替代 398 KB 运行时脚本），新增 Tailwind 类后需重新执行 `npx -y tailwindcss@3.4.17 -c tailwind.config.js -i css/tailwind.input.css -o css/tailwind.built.css --minify`
- `_headers`：Cloudflare Pages 静态资源强缓存规则（`/libs/*`、`/css/*`、`/js/*` 设 `max-age=31536000, immutable`；改动任意 CSS/JS 后务必在 HTML 引用处递增 `?v=` 参数）
- `config.json` / `dc.json` / `spider.jar`：极米影视仓 / TVBox 独立接口配置（**不**被网页端 `js/config.js` 读取）

## 关键踩坑记录
- **豆瓣海报防盗链与代理损坏**：豆瓣对无 Referer 的图片直连返回 `418`，兜底走 `/proxy/` 时前端必须通过 `ProxyAuth.addAuthToProxyUrl()` 附带鉴权参数；服务端代理对图片等二进制响应**禁止**调用 `response.text()`（会破坏 JPEG/PNG 字节头），必须透传二进制流，且回源 `doubanio.com` 时需带 `Referer: https://movie.douban.com/`。
- **采集源分页风暴与无关结果**：部分采集源（如 `zuid` 忽略 `wd`、`bfzy`/`lzi` 拆字模糊匹配）会返回几十到几千页不相关结果；前端必须限制 `maxPages` 并对结果按搜索词做相关性过滤与置顶排序。
- **多播放源取 m3u8 组**：采集站 JSON 的 `vod_play_url` 用 `$$$` 分隔多个播放组，第 1 组有时是网页链接而非 `.m3u8`，应优先选取包含 `.m3u8` 的播放组。

## 改动类型 → 必跑命令（证据门槛）

| 改动类型 | 必跑验证命令 |
|---|---|
| 修改 `js/*.js` 前端脚本 | `node --check <改动文件>`（逐个检查语法）+ 本地模拟/单元测试验证核心函数逻辑 |
| 修改 `functions/proxy/[[path]].js` 代理函数 | `node --check functions/proxy/[[path]].js` + 用 Node 加载 `onRequest` 实测二进制图片透传、鉴权拒绝与 M3U8/JSON 代理 |
| 增删/修改 `js/config.js` 视频源 | 实测保留的所有视频源搜索接口与详情接口返回可用数据 |
| 仅修改文档（`AGENTS.md`/`ROADMAP.md`） | 无需跑代码验证命令 |
