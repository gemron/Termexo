# 官网维护与访问统计

官网为静态 HTML/CSS/JavaScript；生产域名为 https://www.termexo.com/ 。
GitHub Pages 从 `gh-pages` 分支根目录发布。仅修改 `main` 下的 `website/` 不会自动上线。
发布时将经过验证的官网文件同步到 `gh-pages`，保留 CNAME 和 .nojekyll，等待 Pages 构建成功。
修改首页、订单示例或指南的脚本和样式后，先运行 `node scripts/version-website-assets.mjs` 更新对应 HTML 页面引用的内容版本，
再将这些页面与对应资源一起发布，避免回访用户拿到新页面和缓存中的旧脚本或样式。

## 37 笔订单进阶题

[免安装示例](https://www.termexo.com/order-audit.html?lang=zh) 只在浏览器内核对模拟订单。首页通过 `?lang=en` 和 `?lang=zh` 指定语言。
修改数据时，同步检查 `examples/order-audit/check.mjs` 的 `balanced` 和 `paid` 两组输出。前者有 37 行、编号总和 703，却只有 35 个不同的编号。后者的 37 个编号各出现一次。

## 在线工作台 Demo

[在线体验](https://www.termexo.com/demo/) 使用桌面应用的 Angular 浏览器预览模式，终端命令返回示例数据。访客可以输入 `help`、`git status`，切换工作区或主题。

在要发布的源码版本根目录运行：

```sh
npm --prefix apps/desktop-ui ci
npm --prefix apps/desktop-ui run build:demo
```

将 `apps/desktop-ui/dist/demo/browser/` 的内容同步到 `gh-pages` 的 `demo/`，同时复制构建目录中的 `3rdpartylicenses.txt` 到 `demo/`。构建已将资源基址设为 `/demo/`。发布后打开上方网址，输入 `help`，并刷新页面确认仍能加载。首页与指南按原流程独立更新。

## 公开访问计数器

使用[不蒜子原版服务](https://busuanzi.ibruce.info/)，无需注册、站点 ID 或 API 密钥。
页脚显示服务返回的累计访问次数（PV），提供中英文标签与第三方统计说明。

- `analytics.js` 只在 `www.termexo.com` 和 `termexo.com` 加载服务，本地预览、局域网地址不计数。
- 使用官方 HTTPS 异步脚本，数字写入 `busuanzi_value_site_pv`。
- 每次页面访问可能增加 PV；PV 不是独立访客数，也不是 GitHub Star 或下载量。
- 首次接入前的历史访问量无法补算；不手动填充或抬高计数。
- 初始值为“—”，服务慢、不可用或被拦截时保留该占位，不伪造为 0。
- 统计请求直接发往第三方服务，会暴露正常网络请求信息（例如 IP 与官网来源）。
  此脚本只存在于宣传官网，不进入桌面应用或远程工作台，也不读取应用会话或凭据。
- 数值依赖第三方可用性及其统计口径，不能用作精确结算或审计数据。
- 当前没有访问来源后台、UTM 活动报表或下载事件统计；如需这些指标应另行接入分析服务。
- 官网域名尽量统一为 www.termexo.com，服务可能按不同来源主机名分别计数。

[官方用法及 PV 说明](https://ibruce.info/2015/04/04/busuanzi/)。

## 推广归因

渠道链接见 `docs/promotion/campaign-2026-09.md`。
这些 UTM 参数为后续分析约定命名；公开 PV 计数器不会生成渠道转化报表。
官网顶部和支持按钮跳转 GitHub 使用 `noopener` 与仅发送来源域名的 Referrer-Policy，
便于 GitHub Traffic 识别官网来源。新增 Star 应单独从仓库统计。

## 使用说明与 PDF

- 中文在线入口：`https://www.termexo.com/guide.html`；英文入口：`https://www.termexo.com/guide.en.html`。
- 中文 PDF：`https://www.termexo.com/downloads/termexo-user-guide.pdf`；英文 PDF：
  `https://www.termexo.com/downloads/termexo-user-guide-en.pdf`。
- `guide.html` / `guide.en.html` 分别是中英文正文源；`guide.css` 提供共用阅读、手机和打印布局。
- 每页菜单、正文、PDF 均为该页语言；互链使用真实链接，禁用 JavaScript 仍可阅读和下载。
  `guide.js` 记录语言偏好并在切换时保留章节锚点。显式访问的语言网址优先，不按旧偏好重定向。
- 首页导航和页脚的使用说明链接随首页语言变化，与文档共用 `termexo.website.language` 偏好。
- 更新正文时同步维护两个语言版本，运行 `scripts/build-user-guide.py --language zh` / `--language en`
  从对应 HTML 重新生成 PDF；不要单独修改 PDF 内容。
- 构建需要 Python 与 `reportlab`，中文默认使用 Windows 微软雅黑，英文使用 Arial，均嵌入字体子集；其他系统用
  `--font` / `--bold-font` 指定支持中文且允许嵌入的 TrueType 字体。
- 版本变更时同时更新正文版本及下载文件名；PDF 页脚和元数据自动读取根目录 `package.json` 版本。使用 `data-pdf-page` 控制 PDF 分页。
- 发布前将 PDF 每页渲染成图片检查中文与分页，并确认目录链接、下载文件、正文版本一致。
- `scripts/verify-user-guide.py` 使用 `pypdf` 验证正文完整性、书签和中文文本，使用 `pymupdf`
  检查页面文字边界；传入 `--render-dir` 可渲染全部页面供人工检查。
- 部署需要同步两份指南 HTML、`guide.css`、`guide.js` 和整个 `downloads/` 文档目录，保留其余官网资源。
  两份页面各有独立 canonical 和互相对应的 hreflang，并包含在 sitemap 中。

```powershell
python scripts/build-user-guide.py
python scripts/build-user-guide.py --language en
python scripts/verify-user-guide.py --render-dir .tooling/guide-qa
python scripts/verify-user-guide.py --language en --render-dir .tooling/guide-qa-en
node --test scripts/website-guide.test.mjs
```

## 官网展示与素材维护

首页和中英文指南使用深绿色页头、暖白阅读区与系统字体。首页样式在 `home.css`，指南样式在 `guide.css`。英文正文直接写入静态 HTML，中英文切换由 `app.js` 提供。更改入口或按钮时，同时检查对应语言的文案、替代文本和指南章节链接。

首页参考了 [Amp](https://ampcode.com/) 把产品操作放在介绍旁边的做法。Termexo 用三段实录展示开发者如何在不同终端和 Agent 之间切换。访客可点击或用方向键切换分屏、交接和悬浮窗，也可通过锚点直达某段演示。首屏背景使用原创玻璃终端叠层插画。装饰动效可以暂停，也遵循系统的减少动态效果设置。

`signals.js` 按当前演示绘制两束光，分屏时分流，交接时交汇，切到悬浮窗时向上抬起。播放首屏视频、首屏滚出视口、切到后台或开启减少动态效果时停止连续绘制。演示转场和 Claude Code 到 Codex 的交接动效在 `home.css` 中。调整这些文件后运行 `node scripts/version-website-assets.mjs`，并检查快速切换标签、暂停后刷新和键盘播放。

| 官网入口 | 展示内容 |
| --- | --- |
| `#workbench-demo` | 工作台演示，包括分屏、标签切换和打开会话配置。终端内的输出从本地只读命令回放。 |
| `#session-handoff` | 开发版近景实录，从当前 Claude Code 终端交接给 Codex，原终端保留。 |
| `#handoff-guide` | 正式版会话中心的交接方法，附开发版演示、可放大的配置窗口截图和指南。 |
| `#floating-hud-promo` | 从紧凑悬浮窗展开活动、查看通知并返回的操作录像。 |
| `#fleet-promo` | Fleet 配套应用的 Mission Deck 示例，展示任务预设、路由预测和终端抽屉。 |
| `#ai-control` | 交互式 MCP 示例，可逐步查看指令与示例输出，或打开本地连接说明。 |
| `#orders` | 「消失的 37 笔订单」44 秒中英文情景短片。下方可切换统计日期，比较两个月的示例笔数。模拟回复只在页面内切换，不连接终端。测试代码见 [讨论 #64](https://github.com/gemron/Termexo/discussions/64)。 |
| `#v31-beta` / `quickmark.html` | `v0.31.0-beta.1` 全功能概览与 QuickMark 端到端交互式导览（含中英文 1080p 有声演示与沙盒互动），默认桌面/服务下载入口仍保留正式版 `v0.30.0`。 |

短片按需播放。切换演示或滚出可见区域时暂停，关闭 JavaScript 也可使用原生播放器。工作台截图同时作为中英文 README 主图与分享卡片的图片。重新录制与素材来源见[官网演示录制说明](demo-recording.md)。

## 校验与发布命令

```powershell
node --check website/app.js
node --check website/signals.js
node --check website/analytics.js
node --test scripts/website-hero.test.mjs scripts/website-guide.test.mjs scripts/website-analytics.test.mjs
```

安装桌面前端依赖后，用支持 HTTP Range 的静态服务在本机提供 `website/`。运行 `node apps/desktop-ui/scripts/website-tour-smoke.mjs` 检查中英文桌面、手机布局、外部直达链接、失败重试、键盘控制和大图缩放。默认访问 `http://127.0.0.1:4590/`，也可用 `TERMEXO_SITE_URL` 指定其他本地端口。

在本地验证布局与未加载第三方脚本；使用模拟响应验证中英文切换不会改动数字。
上线后正常打开官网一次，确认服务请求成功并显示数字，避免通过重复刷新制造测试流量。
`robots.txt` 和 `sitemap.xml` 用于发现官网；结构化数据不保证搜索引擎收录或展示增强结果。
