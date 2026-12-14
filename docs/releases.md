# GitHub Actions 自动发布

工作流：`.github/workflows/release.yml`（**Release desktop and npm**）。
推送稳定版本标签 `vX.Y.Z` 后自动执行；也可在 Actions 选择同一个版本标签手动重试。
在分支上手动运行会被版本校验拒绝。

## 发布内容

- Windows x64：NSIS EXE、MSI。
- macOS：Apple Silicon、Intel 的 DMG 与 `.app.tar.gz`。
- Linux x64 和 ARM64（glibc）：`.deb` 与保留完整应用目录的 `.tar.gz`，两个架构均运行原生桌面和 npm 安装测试。
- 独立服务：Windows x64、macOS Apple Silicon / Intel、Linux x64 / ARM64（静态 musl）。在 `.github/workflows/server-build.yml` 中构建并检查架构，解压后测试 HTTPS、工作台、令牌和重启。每个服务压缩包和构建记录单独发布到 GitHub，使用方法见[部署指南](headless.md)。
- npm：`termexo`，内含同一次构建的 Windows 主程序及 ConPTY 组件，以及 macOS 和 Linux 各两种架构的完整应用压缩包。
- GitHub Release：以上文件、各平台构建记录和统一的 `SHA256SUMS.txt`。
- GitHub Packages：`@gemron/termexo`，包含同一版的五种平台载荷。

前端单元测试与所有平台的 Rust 测试通过后，工作流校验安装包和 npm 包的版本、
源码提交、目标架构及校验和，先上传草稿 Release，再发布 npm，最后公开 Release。
npm 使用 OIDC 和来源证明，不需要保存长期 npm 令牌。
发布后会等待 npm 完成处理，并校验公开版本的包完整性，再公开 GitHub Release。

联合发布包含 Windows、Mac 和 Linux x64 / ARM64，可使用 `npx termexo` 或 `npm install --global termexo`。Linux ARM64 从含该架构载荷的版本开始提供。
The npm launcher requires Node.js 18.18 or later. Desktop packages carry no bundled Node.js runtime. The combined npm archive is limited to 180 MB before publication.
Mac 首次启动时按 Node.js 架构选择应用，将其解压到
`~/Library/Caches/Termexo/npm/` 后通过系统 `open` 命令启动。
解压保留权限、符号链接、应用资源和签名，无需运行时下载。
macOS 构建任务会验证解压后的可执行权限、架构和签名。

Linux 保留 `.deb` 中 `usr/bin` 与 `usr/lib/Termexo` 的相对结构，首次启动解压到
`$XDG_CACHE_HOME/Termexo/npm/`（默认 `~/.cache/Termexo/npm/`）。npm 不安装系统库；
GTK 3、WebKitGTK 4.1 和 Secret Service 依赖由发行版包管理器提供，详见 [Linux 说明](linux.md)。
Linux 构建记录与两个压缩包的校验和参与联合发布验证，npm 包中的 Linux 归档也会与构建产物逐字节比对。

## 应用内更新

设置中的「应用更新」可以检查新版本、查看发布说明和后台下载安装包。Windows 在用户选择
「退出并安装」后才关闭应用。macOS 和 Linux 可打开对应安装包，按系统提示安装。

选择「中国大陆加速」会优先使用 npmmirror 下载同版本的 npm 归档。稳定版发布任务会把
NSIS、MSI、两种 macOS DMG 和 Linux DEB 与原生载荷一同放入 npm 归档，并在 npm 官方
元数据中发布安装包的 SHA-256。应用只从官方源读取校验信息，校验 npm 归档的 SHA-512
和安装包的 SHA-256，镜像暂未同步或校验失败时会尝试官方源。

## npm 首次配置

在 npm 包 `termexo` 的 **Settings → Trusted Publisher** 添加：

| 字段                 | 值                  |
| -------------------- | ------------------- |
| Publisher            | GitHub Actions      |
| Organization or user | `gemron`            |
| Repository           | `Termexo`           |
| Workflow filename    | `release.yml`       |
| Environment name     | `npm`               |
| Allowed actions      | Allow `npm publish` |

GitHub 仓库的 `npm` environment 应只允许 `v*` 标签部署。
不需要勾选独立的 `npm dist-tag` 管理权限。

官方说明：[npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)。

## GitHub Packages 同步

稳定版 Release 公开后，`github-packages.yml` 核对 Release 的 SHA-256 和 npm 官网的 SHA-512，
将同一份归档改为 `@gemron/termexo` 后发布，再从 GitHub Packages 下载校验。该任务使用
仓库 Actions 的 `GITHUB_TOKEN`，权限为 `contents: read` 和 `packages: write`。

补发或重试时，在默认分支运行 **Publish GitHub npm package**，填写当前最新稳定 Release 的
标签。已存在的版本会下载比对。安装方式见 [GitHub Packages](../packages/termexo/README.md#github-packages)。

## 每次发布

1. 同步根目录、前端、npm 包、Tauri 和 Cargo 的版本及锁文件。
2. 更新中英文 changelog，并新增 `docs/releases/vX.Y.Z.md` 发布说明。
3. 提交并推送源码，再创建并推送同版本标签，例如：

```bash
git tag -a v0.12.1 -m "Termexo v0.12.1"
git push origin v0.12.1
```

失败后可重跑失败任务。已发布的 npm 版本无法覆盖；重试只接受校验值完全相同的包。
已公开的 GitHub Release 不会被工作流覆盖。

## 签名状态

当前 Windows 安装包未正式签名，macOS 使用 ad-hoc 签名、没有 Apple 公证。
SignPath 审核通过并完成配置后，可设置仓库变量 `RELEASE_SIGN_WINDOWS=true`，
自动发布即改用已准备的签名流程；每次签名仍需在 SignPath 人工批准。
详见 [Windows 签名说明](windows-build.md)与 [macOS 构建说明](macos-build.md)。
