# 参与 Termexo 开发

[English](CONTRIBUTING.md) · 简体中文

## 先试一遍工作台

打开[浏览器 Demo](https://www.termexo.com/demo/)，点进示例终端，输入 `help` 并按回车。试试 `git status`、切换工作区，或到「设置 → 外观」换个主题。演示终端返回模拟输出。真实 Shell、本地文件和 Agent CLI 在桌面端运行。

Demo 里的「亮点演示」可以打开[演示目录](https://www.termexo.com/#demo-highlights)，观看 Fleet 与悬浮窗视频，或动手体验 MCP 指令示例。

## 选一个入门任务

浏览[开放的 good first issue](https://github.com/gemron/Termexo/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22)，看一下负责人和最近留言。想动手时，可以留言说说准备怎么做，方便大家协调。提问和提交 PR 都可以用中文或英文。

报告问题时，请写明 Termexo 版本、操作系统、复现步骤、预期结果和实际结果，并说明使用的是浏览器 Demo 还是桌面版。分享日志或截图前，请去掉令牌、配对码和私人项目内容。[提交 Issue](https://github.com/gemron/Termexo/issues/new/choose)

想直接动手，可以先筛选[尚未分配的入门任务](https://github.com/gemron/Termexo/issues?q=is%3Aissue%20is%3Aopen%20no%3Aassignee%20label%3A%22good%20first%20issue%22)，再看有没有关联的 PR。已有贡献者开始时，可以问对方需要什么帮助；尚无人跟进时，可以留言「我想试试这个任务，准备先从……开始」，完成后贴上 PR 链接。

### 直接在浏览器里改文档

在 GitHub 打开要改的 Markdown 文件，点击铅笔图标。编辑后到 **Preview** 核对排版，再点 **Commit changes**，把改动提交到自己 Fork 的分支。GitHub 可以引导你创建 Fork。确认目标分支为 `gemron/Termexo:main`，即可打开 PR。这条路径只需要 GitHub 账号。

## 在本地运行第一处改动

开发浏览器界面只需要 Git 和 Node.js 24.15 或更新的 24.x。先在 GitHub 上 Fork 仓库，再在终端运行以下命令，将 `YOUR-USERNAME` 换成自己的 GitHub 用户名。

```sh
git clone https://github.com/YOUR-USERNAME/Termexo.git
cd Termexo
git switch -c my-first-change
npm --prefix apps/desktop-ui ci
npm run dev
```

打开 <http://127.0.0.1:4200>。修改 `apps/desktop-ui/src/app/` 下的代码后，页面会自动刷新。这个流程无需配置 Rust 或 Agent 账号。

| 改动方向 | 从哪里开始 | 怎么验证 |
| --- | --- | --- |
| 工作台或终端界面 | [Angular 应用](apps/desktop-ui/src/app) | 在仓库根目录执行 `npm test` 和 `npm run build`，再在预览中实际操作一次。 |
| 官网或使用说明 | [官网维护说明](website/README.md) | 在根目录运行 `node --test scripts/website-guide.test.mjs scripts/website-hero.test.mjs`。 |
| 桌面端或终端进程 | [桌面端构建说明](README.cn.md#从源码构建) | 运行 `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked`，再在桌面端复验。 |

## 提交 Pull Request

如果在本地改动，先核对当前分支上的文件，只暂存本次要提交的路径，再提交并推送。例如只修改中文贡献指南时：

```sh
git status --short
git add CONTRIBUTING.cn.md
git diff --cached
git commit -m "docs: clarify the local preview steps"
git push -u origin HEAD
```

在自己的 Fork 上点击 **Compare & pull request**，目标选 `gemron/Termexo:main`，来源选自己的开发分支。完整解决某个 Issue 时，可在描述中写 `Closes #123`；只完成一部分则用 `Refs #123`。收到评审意见后，将修改推到同一分支即可更新原 PR。

在 PR 模板里写明用户能看到什么变化，以及跑过哪些检查。界面调整可以附上前后截图，方便评审者核对。修改行为时，请补上能覆盖原问题的测试。
