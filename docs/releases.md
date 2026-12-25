# GitHub Actions 自动发布

工作流：`.github/workflows/release.yml`（**Release desktop and npm**）。
推送测试版标签 `vX.Y.Z-beta.N` 或正式版标签 `vX.Y.Z` 后自动执行。也可在 Actions 选择同一标签重试。
在分支上手动运行会被版本校验拒绝。

## 发布与更新渠道

默认发布测试版。只有明确要求“正式版”时才发布正式版。

| 渠道 | Git 标签示例 | GitHub Release | npm 和 GitHub Packages |
| --- | --- | --- | --- |
| 测试版 | `v0.30.0-beta.1` | Pre-release | `beta` |
| 正式版 | `v0.30.0` | Latest | `latest` |

用户在「设置 → 应用更新 → 更新渠道」中选择。新用户和没有渠道配置的旧用户默认只接收正式版。
选择测试版会同时检查两个渠道，按版本号取最新。例如 `0.30.0-beta.10` 高于 `0.30.0-beta.2`，
同版本的 `0.30.0` 正式版又高于所有 `0.30.0-beta.N`。转正后保留渠道偏好。
切回正式版只影响后续检查。如果最新正式版较旧，保留已安装的测试版，直到同版本或更高的正式版发布。
选择渠道后会立即检查，下载和安装仍需用户主动操作。下载源和自动检查偏好独立保存。

官网默认链接和 `npx termexo` 继续指向正式版。可用 `npx termexo@beta` 直接启动测试版。
MSI 内部使用数字主版本号，如 `0.30.0`。Debian 包内部用 `0.30.0~beta.1` 保证转正顺序。
发布文件名、应用显示版本和 Git 标签统一使用完整的 `0.30.0-beta.1` 形式。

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

选择「中国大陆加速」会优先使用 npmmirror 下载同版本的 npm 归档。两个渠道的发布任务都会把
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

两个渠道的 Release 公开后，`github-packages.yml` 核对 Release 的 SHA-256 和 npm 官网的 SHA-512，
将同一份归档改为 `@gemron/termexo` 后发布，再从 GitHub Packages 下载校验。该任务使用
仓库 Actions 的 `GITHUB_TOKEN`，权限为 `contents: read` 和 `packages: write`。

补发或重试时，在默认分支运行 **Publish GitHub npm package**，填写对应渠道当前最新 Release 的
标签。已存在的版本会下载比对。安装方式见 [GitHub Packages](../packages/termexo/README.md#github-packages)。

## 每次发布

先在仓库根目录按渠道选择一条准备命令。

- 测试版运行 `npm run release:prepare`，同步应用、npm、Tauri、Cargo 及锁文件。从正式版开始默认增加一个补丁版本并生成 `-beta.1`，从测试版继续则递增序号。指定目标可用 `npm run release:prepare -- 0.30.0`，结果仍是测试版。追加 `--dry-run` 可先预览。
- 仅在明确发布正式版时运行 `npm run release:prepare -- --stable`。从测试版转正时去掉后缀，从正式版开始默认增加一个补丁版本。也可以显式指定目标，如 `npm run release:prepare -- 0.30.0 --stable`。

1. 为本次发布更新中英文 changelog，按完整版本号添加发布说明，如 `docs/releases/v0.30.0-beta.1.md`。测试版保留官网正式版下载入口。正式版同步更新官网和指南并运行 `node --test scripts/website-guide.test.mjs`。
2. 核对版本、测试并提交推送源码。准备命令不会创建或推送标签。按准备结果推送同名标签，例如测试版可执行

```bash
git tag -a v0.30.0-beta.1 -m "Termexo v0.30.0-beta.1"
git push origin v0.30.0-beta.1
```

失败后可重跑失败任务。已发布的 npm 版本无法覆盖；重试只接受校验值完全相同的包。
已公开的 GitHub Release 不会被工作流覆盖。

## 签名状态

当前 Windows 安装包未正式签名，macOS 使用 ad-hoc 签名、没有 Apple 公证。
SignPath 审核通过并完成配置后，可设置仓库变量 `RELEASE_SIGN_WINDOWS=true`，
自动发布即改用已准备的签名流程；每次签名仍需在 SignPath 人工批准。
详见 [Windows 签名说明](windows-build.md)与 [macOS 构建说明](macos-build.md)。
