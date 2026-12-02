# 参与 Termexo 开发

[English](CONTRIBUTING.md) · 简体中文

## 先试一遍工作台

打开[浏览器 Demo](https://www.termexo.com/demo/)，点进示例终端，输入 `help` 并按回车。试试 `git status`、切换工作区，或到「设置 → 外观」换个主题。演示终端返回模拟输出。真实 Shell、本地文件和 Agent CLI 在桌面端运行。

## 选一个入门任务

浏览[开放的 good first issue](https://github.com/gemron/Termexo/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22)，看一下负责人和最近留言。想动手时，可以留言说说准备怎么做，方便大家协调。提问和提交 PR 都可以用中文或英文。

报告问题时，请写明 Termexo 版本、操作系统、复现步骤、预期结果和实际结果，并说明使用的是浏览器 Demo 还是桌面版。分享日志或截图前，请去掉令牌、配对码和私人项目内容。[提交 Issue](https://github.com/gemron/Termexo/issues/new/choose)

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

在开发分支上提交改动并推送到自己的 Fork，再向 `gemron/Termexo:main` 发起 PR。写明用户能看到什么变化、关联的 Issue 以及跑过哪些检查。界面调整可以附上前后截图，方便评审者核对。修改行为时，请补上能覆盖原问题的测试。
