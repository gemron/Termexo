# 在无图形界面的系统上运行 Termexo

独立程序 `termexo-server` 内置浏览器工作台。它管理工作区、终端和远程连接，支持 HTTPS 直连、出站自建中继和只读访问。运行时无需显示器、桌面会话、WebView、桌面密钥环或 Node.js。项目使用的 Git、Shell、Agent CLI 和各自的运行时仍需安装在服务器上，供服务账号使用。

- [直接运行](#直接运行)适用于 Linux、Windows 和 macOS。程序在前台运行，方便接入现有的进程管理器。
- [Linux systemd](#linux-systemd) 和 [OpenWrt 或 iStoreOS](#openwrt-或-istoreos) 提供后台运行和开机启动模板。
- [接入自建中继](#接入自建中继)支持与直连同时使用，也可完全关闭直连。
- [从桌面端连接与安装 Agent](#从桌面端连接与安装-agent)适用于自签名 HTTPS 主机和无法下载 CLI 的内网服务器。

浏览器关闭或网络断开后，服务仍保留运行中的终端。**停止或重启服务会结束它管理的终端进程**，工作区记录、凭据和证书保留在磁盘上。服务账号能做的事，控制令牌持有人通常都能通过终端完成。建议使用独立的普通账号，仅授予所需项目目录的权限。

## 下载

在 [GitHub Releases](https://github.com/gemron/Termexo/releases/latest) 的 Assets 中选择以 `Termexo-server_` 开头的压缩包。下载同一版本的 `SHA256SUMS.txt`，核对校验和后解压。

| 目标主机 | 压缩包后缀 |
| --- | --- |
| Linux x86_64 | `linux_x64_musl.tar.gz` |
| Linux ARM64 | `linux_arm64_musl.tar.gz` |
| Windows x64 | `windows_x64.zip` |
| macOS Apple Silicon | `macos_arm64.tar.gz` |
| macOS Intel | `macos_x64.tar.gz` |

Linux 服务为静态 musl 构建，可在匹配架构的 glibc 或 musl 系统上运行。安装 Agent 时仍需匹配主机实际的运行库。桌面安装程序和 npm 包用于启动桌面版。

取得服务压缩包后，解压即可跳到运行或安装步骤。Linux 包内的程序位于 `artifacts/server/termexo-server`。OpenWrt 安装时，将该程序与 `deploy/openwrt/` 中的两个文件放在设备的同一临时目录。

## 构建

在仓库根目录执行。构建机需要项目支持的 Node.js 版本（例如 24.15+）、npm、Rust stable（至少 1.88）及原生 C/C++ 工具链。Linux 构建可预装 `build-essential`、`cmake` 和 `pkg-config`。

```sh
npm --prefix apps/desktop-ui ci
npm run build:server
npm run test:server
```

产物为 `artifacts/server/termexo-server`，Windows 为 `artifacts/server/termexo-server.exe`。测试会创建临时数据目录，验证 HTTPS、工作台资源、重启和令牌轮换。只需复制对应平台的程序。更改前端后要重新构建，服务启动时不会读取源码目录。默认 Cargo 构建仍生成桌面版。

为 ARM64 Linux / musl 设备交叉编译时，可使用已安装 Zig 和 `cargo-zigbuild` 的开发机。下面的命令假设没有覆盖 `CARGO_TARGET_DIR`。

```sh
npm run build
rustup target add aarch64-unknown-linux-musl
cargo zigbuild --manifest-path src-tauri/Cargo.toml --locked --release \
  --no-default-features --bin termexo --target aarch64-unknown-linux-musl
cp src-tauri/target/aarch64-unknown-linux-musl/release/termexo ./termexo-server
```

<a id="queue"></a>
## 关闭浏览器后继续检查

在独立 Server 上打开项目，先保存一个无需输入的「常用操作」。控制端点「主机队列 → 新建检查」，选择操作并查看实际目录、命令和超时限制。确认后由服务进程依次执行。只读端只显示状态，不能读取日志或变更队列。

服务重启时，排队和执行中的检查会显示中断及最后检查点。请先核对实际进程、文件与已经完成的步骤，再决定是否重新提交。任务使用主机服务账号运行。请勿将不可信操作、常驻服务或发布命令作为后台检查。日志仅保留末尾，注意保护服务数据目录。

[检查点、日志和恢复示例](./roadmap-validation.md#server) · [工作中心](./work-center.md)

## 直接运行

以下命令假设程序已放入 `PATH`。也可以使用绝对路径或 `./termexo-server`，PowerShell 下使用 `.\termexo-server.exe`。

```sh
termexo-server serve
# 在同一用户的另一个终端中执行
termexo-server token
```

打开 `https://127.0.0.1:7420/`，核对证书后在登录页输入控制令牌。只读令牌用 `termexo-server token --read-only` 获取。只读访问仍可查看终端内容，请仅提供给受信任的人。首次登录时不需要将令牌写入 URL。

局域网访问时将地址换成本机已配置的 LAN IPv4 地址，例如 `termexo-server serve --bind 192.168.1.20 --port 7420`。浏览器打开 `https://192.168.1.20:7420/`。端口范围为 1024–65535。默认仅监听回环地址，绑定 `0.0.0.0` 会监听所有 IPv4 接口。路由器尤其应绑定具体 LAN 地址，并检查防火墙允许的来源。

程序默认使用服务用户的 `~/.termexo-server`。所有命令都支持 `--data-dir DIR` 和 `--key-file FILE`。使用自定义路径时，查询令牌、注册中继和启动服务应传入相同的参数。Ctrl+C 或 Unix SIGTERM 可停止服务。

## 开发端口只读预览

默认没有授权端口。假设订单页运行在开发机的 `http://127.0.0.1:5173/orders`，测试 API 运行在 3000 端口。保留原有的连接方式，只为需要的端口分别添加参数。

```bash
termexo-server serve --bind 192.168.1.20 --port 7420 --preview-port 5173 --preview-port 3000
```

把示例中的局域网地址换成本机地址。已配置中继的主机也可用 `termexo-server serve --relay-only --preview-port 5173`。参数只对本次服务生效，移除对应参数并重启即可撤销。使用桌面版时，由主机用户在 **远程访问 → 开发端口预览** 逐个允许或撤销，授权会保留到手动撤销为止。

1. 用控制令牌连接 Termexo，打开内容预览，输入 `localhost:5173/orders`。也可以点远程终端底部的 **链接**，从当前画面选一个地址。只有查看权限的连接无法读取开发服务。
2. 主机向 `127.0.0.1` 上的已授权端口发起 HTTP GET。可查看 HTML、同源样式和图片、文本、JSON。不会转发登录凭据，不跟随重定向。脚本、表单提交和热更新不可用。依赖 JavaScript 渲染的页面请在开发机打开，或提供预渲染版本。
3. 修改后点预览中的刷新。服务未启动时，启动后可重试。撤销授权会阻止后续读取，已经交付给设备的内容无法收回。

授权覆盖该端口上所有可读路径，服务变化后仍占用同一授权。仅选择可信、没有敏感数据且读取操作无副作用的服务。不要授权管理接口或带有私有数据的开发服务器。端口范围为 1024–65535，最多 16 个，不能与 Termexo 的监听端口相同。每个资源最多 1,500,000 字节，每页最多额外读取 32 个资源。

## Linux systemd

以下步骤用于首次安装。已存在同名账号时，先核实归属和主目录。模板以 `termexo` 用户运行，systemd 管理 `/var/lib/termexo`，默认数据目录为 `/var/lib/termexo/.termexo-server`。

```sh
sudo useradd --system --user-group --no-create-home --home-dir /var/lib/termexo --shell /bin/sh termexo
sudo install -m 0755 artifacts/server/termexo-server /usr/local/bin/termexo-server
sudo install -m 0644 deploy/systemd/termexo-server.service /etc/systemd/system/termexo-server.service
sudo systemctl daemon-reload
sudo systemctl enable --now termexo-server
sudo systemctl is-active termexo-server
sudo -u termexo -H /usr/local/bin/termexo-server token
```

局域网部署时，编辑 `/etc/default/termexo-server`，将示例 IP 改为服务器的实际地址。保留文件中其他需要的配置。

```ini
TERMEXO_BIND=192.168.1.20
TERMEXO_PORT=7420
```

```sh
sudo systemctl restart termexo-server
sudo systemctl is-enabled termexo-server
sudo journalctl -u termexo-server -n 50 --no-pager
```

服务用户需要能访问项目目录。可在 `/var/lib/termexo` 下建立项目，或授权它访问现有目录。若 Agent 只装在其他用户的主目录，请为服务账号安装，或在环境文件中指定包含可执行程序的完整 `PATH`。

## OpenWrt 或 iStoreOS

### 桌面端 SSH 配置

在桌面端「更多工具 → 远程主机 → SSH 配置」输入路由器的私有 IPv4 地址和 SSH 端口（默认 22）。已有主机提示需要升级时，也可在主机卡片直接进入，地址会自动填好。

1. 使用 root 密码登录。向导先匹配本机 `~/.ssh/known_hosts` 中的主机密钥。首次连接请通过设备管理界面或可信控制台核实指纹，再勾选确认。密钥冲突时会停止。桌面端不保存 SSH 密码，检查结果保留 4 分钟。
2. 检查架构、可用空间、服务版本和项目目录。确认后才会安装或升级。缺少 `/home/proj` 时可以为 termexo 用户创建它。已有目录不会改变归属或权限。向导不会修改工作区列表，首次创建工作区时可选择这个路径。
3. 首次安装使用独立的 termexo 账号，将 HTTPS 服务绑定到填写的局域网地址和端口 7420 并启用开机自启。升级前请先关闭该主机的工作台、终端和 Agent。升级会中断连接，原程序、启动脚本、UCI 配置和服务数据（不含 agents 目录）保存在 `/opt/termexo/backup-<版本>-<随机串>`。启动或证书检查失败时，向导会尝试换回原程序并启动服务。备份含凭据，请妥善保管。
4. 通过 SSH 读取服务证书和控制令牌，再以该证书验证 HTTPS 连接。验证通过后，桌面端保存证书指纹和控制令牌并打开工作台。已有指纹不匹配时停止，不会自动替换。日常打开无需 SSH，网络共享默认关闭。

向导支持使用 procd 的 ARM64 和 x64 设备，要求 `su`、`openssl`、`stat`、`sha256sum`、`mktemp`，新安装另需 `useradd`、`groupadd`、`userdel` 和 `groupdel`。安装或升级至少需要 75 MiB 可用空间，数据较多时需额外预留备份空间。桌面端从 GitHub 获取校验值固定的 v0.27.0 musl 包。已安装 v0.27.0 或更高版本时只配对，不降级。现有服务须按下方模板安装并运行。如使用自定义布局、仅密钥登录、其他架构或中继，请使用手动安装和「添加主机」。

### 手动安装

使用 [procd 脚本](../deploy/openwrt/termexo)和 [UCI 配置](../deploy/openwrt/termexo.config)。确认设备架构、可用内存及持久化存储空间。以下示例假设已有 `groupadd`、`useradd`、`su`，并将对应架构的程序和两个部署文件放在当前目录。仅首次安装创建账号和初始配置。

```sh
groupadd -r termexo
useradd -r -N -M -g termexo -d /opt/termexo/home -s /bin/sh termexo
mkdir -p /opt/termexo/bin /opt/termexo/home
chown termexo:termexo /opt/termexo/home
chmod 0700 /opt/termexo/home
cp termexo-server /opt/termexo/bin/termexo-server
cp termexo /etc/init.d/termexo
cp termexo.config /etc/config/termexo
chown root:root /opt/termexo/bin/termexo-server /etc/init.d/termexo /etc/config/termexo
chmod 0755 /opt/termexo/bin/termexo-server /etc/init.d/termexo
chmod 0644 /etc/config/termexo

# 换成实际 LAN 地址
uci set termexo.server.bind='192.168.1.20'
uci commit termexo
/etc/init.d/termexo enable
/etc/init.d/termexo start
/etc/init.d/termexo status
su -s /bin/sh termexo -c '/opt/termexo/bin/termexo-server token'
```

程序由 root 管理，服务由 `termexo` 用户运行，默认数据目录为 `/opt/termexo/home/.termexo-server`。可用 `/opt/termexo/home` 作为首个终端的工作目录。变更 UCI 配置后执行 `/etc/init.d/termexo restart`。用 `/etc/init.d/termexo enabled` 和 `logread -e termexo` 检查启动配置和日志。

升级前结束需要保留输出的任务。核对新文件的 SHA-256，将新程序放到同一目录下的临时文件并设置 root 所有、权限 0755，然后替换原程序并重启服务。保留 `/etc/config/termexo` 和用户主目录。卸载前执行 `/etc/init.d/termexo stop` 和 `/etc/init.d/termexo disable`。固件升级前单独备份程序、配置、项目和数据。

## 接入自建中继

使用已部署的 [termexo-relay](https://github.com/gemron/termexo-relay) HTTPS 入口。先停止服务，再以服务账号、相同数据目录执行注册。下面在 Bash 中隐藏输入，注册码只通过标准输入传给程序。

```bash
read -rs -p '中继注册码: ' code
printf '\n'
printf '%s\n' "$code" | termexo-server relay-enroll --url https://relay.example.com --name devbox
unset code
```

- 中继账号登录时加 `--username USER`，将上例的注册码换成密码。使用私有证书时，先经可信渠道核实 SHA-256，再用 `--fingerprint` 指定。切勿把密码或注册码写入命令行、服务文件和日志。
- systemd 可先运行 `sudo -u termexo -H /bin/bash` 切换至服务用户，再执行上例。注册完成后退出该 Shell 并启动服务。
- 重新启动 `serve` 后，已登记的服务将主动连接中继，并保留本地 HTTPS 监听。通过中继设备列表打开该设备，或使用 `https://relay.example.com/d/设备ID/`。浏览器仍需通过工作台令牌校验。
- 仅通过中继访问时运行 `termexo-server serve --relay-only`，省略 `--bind` 和 `--port`。OpenWrt 设置 `uci set termexo.server.relay_only='1'`，提交配置后重启。systemd 用 `sudo systemctl edit termexo-server` 设置如下覆盖项，再重启。

```ini
[Service]
ExecStart=
ExecStart=/usr/local/bin/termexo-server serve --relay-only
```

停用中继前先停止服务，运行 `termexo-server relay-disconnect` 清除本地登记，恢复普通启动命令后再启动。如需撤销中继上的设备，同时在中继管理端处理。仅中继模式没有可直连的健康检查端口。

## 从桌面端连接与安装 Agent

![在远程主机管理中为示例 Linux ARM64 主机选择 Claude Code](../website/assets/remote-hosts-v0.22.0-zh.png)

在本机 Termexo 的「更多工具 → 远程主机」中添加服务。可粘贴访问链接，也可分别填地址和令牌。仅输入 `主机名:端口` 或 `IP:端口` 会使用 HTTPS。更改已保存的地址需重新提供令牌，并重新核对该地址的证书。

1. **核对证书**。若使用自签名证书，点击主机卡片中的「核对证书」。通过可信 SSH 会话在服务端运行下方的 OpenSSL 命令，逐字节比对完整 SHA-256 指纹。确认一致后点击「信任并打开」。使用中继时，核对的是中继 HTTPS 入口的证书。
2. **选择 Agent**。使用控制令牌连接到支持安装包传输的新版 Termexo。点击「安装 Agent」，确认检测出的远端操作系统、架构和 Linux 运行库，选择 Codex CLI 或 Claude Code。只读访问和 HTTP 直连不提供安装入口。旧版服务需先升级，升级时保留原数据目录。
3. **选择包来源**。「本机下载官方包」从 npm 官方仓库读取与远端匹配的原生包，下载后在本机校验 SHA-512。[「本地离线包」](../website/assets/offline-install-v0.22.0-zh.png)可选择可信的原生可执行文件或包含相应程序的 `.tgz`、`.tar.gz`，单个文件上限为 512 MiB，展开后上限为 1 GiB。本机会预检文件格式与目标架构。请先核实离线文件来源和厂商公布的摘要。远端会以服务账号执行程序检查版本。
4. **传输并验证**。点击「传输并安装」，等待显示版本和安装路径。传输期间可取消，关闭面板后可重新查看进度。桌面端本次运行期间会保留该任务选择的本地文件路径，方便重试。远端校验 SHA-256 以及程序格式和架构，通过 `--version` 检查后再替换 Termexo 管理的版本。连接中断时未完成的上传会清理。若在最后安装阶段断线，重新打开面板检查结果后再决定是否重试。

对于 Linux ARM64 / musl，Codex 的 npm 原生包为 `@openai/codex@<版本>-linux-arm64`，Claude Code 为 `@anthropic-ai/claude-code-linux-arm64-musl`。通用的 JavaScript 启动包中可能没有程序本体。Windows 本机可直接下载和发送 Linux 原生包。面板会显示远端安装目录所在分区的可用空间。发送前会估算压缩包和解压文件所需的总空间，空间不足时可在释放空间后重试。安装期间保留旧版本。

某些 Codex ARM64 原生包中的可选语音组件或 `rg` 搜索工具仍依赖 glibc。若在纯 musl 系统中遇到文件存在却提示找不到程序的情况，请核对该工具所需的加载器，并选用包含兼容组件的可信离线包。自动下载会获取官方原包，更新时会替换之前安装的组件。

桌面端只为该条主机记录保存证书指纹。证书变化时连接会暂停，需比对新旧指纹并重新确认。此操作不会更改系统或浏览器的证书信任设置。固定证书的窗口使用本机内置的工作台，窗口关闭后专用回环入口会停止。到目标主机的连接仍使用校验证书指纹的 WSS。

服务端将文件装在数据目录的 `agents/codex/bin` 和 `agents/claude/bin`，新建终端可运行 `codex --version` 和 `claude --version` 检查。安装不会覆盖系统包或复制本机的账号、令牌、SSH 密钥和 CLI 配置。使用 Agent 时仍需在远端登录或配置相应模型服务，并确保能访问所需 API。若显式指定了其他 CLI 路径，请检查该路径设置。

## 为远程 Agent 共享本机网络

当桌面电脑可以访问模型服务、服务器无法访问时，可临时借用桌面电脑的网络出口。桌面端与 Termexo Server 都需包含此功能。需要 HTTPS 直连或 HTTPS 中继和控制令牌，普通浏览器和只读连接不能提供网络。

1. 在桌面端「更多工具 → 远程主机」找到已验证的在线服务器。单击「打开并共享」会同时打开工作台并共享本机直连。普通「打开远程」保持共享关闭。
2. 要改用本机代理，展开「共享本机网络」，选择「本机 HTTP 代理」，输入本机 `127.0.0.1` 上的代理端口，例如 `7890`，再点「打开并共享」。工作台已打开时按钮为「开始共享」。需要已运行且无需登录的 HTTP 或混合代理端口，不能填写仅支持 SOCKS 的端口。
3. 远程工作台出现「Agent 代理已开启」后再启动 Agent。所有连接到这台服务器的人新启动的 Agent 都能使用此出口。已有 Agent 需重启，重新附加到已有终端不会改变进程环境。
4. 在主机卡片点击「停止共享」可立即关闭转发。关闭远程窗口、工作台掉线、退出桌面端或令牌失效也会结束共享。断网时需要等待连接超时。恢复连接后需手动开启。使用旧代理的进程不会自动切换网络，请重启这些 Agent。此后新启动的 Agent 使用服务器原来的网络设置。

只向可信的服务器共享。流量会使用你的网络出口，HTTP 明文内容对转发方可见，HTTPS 保留端到端 TLS。每台服务器同时仅接受一台电脑共享。Server 在回环地址上分配临时端口和凭据，经加密会话把请求转给桌面端。桌面端无需对局域网开放代理端口。请勿将包含临时代理凭据的环境变量写入工单或日志。

支持公网 HTTP（80）和 HTTPS CONNECT（443）。桌面端拒绝本机、私有地址字面量和其他非公开地址，直连时还会检查本机 DNS 结果。使用虚拟 DNS 或上游 HTTP 代理时，最终域名解析和访问控制取决于该网络服务。共享不会更改系统代理、普通 Shell 或已保存的网络配置。它通过 HTTP、HTTPS 和 npm 等代理环境变量生效，忽略这些变量或自带网络配置的程序可能仍走服务器网络。

如果提示其他电脑正在共享，请先在原电脑停止。若提示无法连接本机代理，检查代理软件和 HTTP 端口后重试。使用旧版 Server 时，请更新并重新打开工作台。

## 接收邮件并回复终端

用控制令牌通过 HTTPS 登录浏览器工作台，打开 **更多工具 → 邮箱通知**。输入邮箱和授权码，点 **测试并启用**。绑定保存在这台服务主机上，请确认服务用户的网络能连接所选的 SMTP 主机。即使没有浏览器连接，服务也会处理 Agent 钩子事件和进程退出。

连接自建 HTTPS 中继或监听可访问的局域网 HTTPS 地址后，提醒可附带直达运行中终端的 15 分钟一次性链接。拿到链接的人可以查看、操作该终端，请勿转发。仅监听回环地址且未连接中继时，邮件不附链接。详见[邮箱通知与终端快捷回复](email-notifications.md)。

## 证书、数据与运维

初次直连会生成自签名证书。通过可信 SSH 会话核对 SHA-256 指纹，或将公有证书 `remote/cert.pem` 以可信方式复制到客户端。以下示例以服务用户身份运行。地址应替换为实际监听地址。

```sh
data="$HOME/.termexo-server"
openssl x509 -in "$data/remote/cert.pem" -noout -fingerprint -sha256
curl --cacert "$data/remote/cert.pem" https://192.168.1.20:7420/api/health
```

- `/api/health` 返回版本。检查工作台是否能登录、打开终端以及重新连接时能否恢复输出。健康检查成功仅说明 HTTPS 入口可用。
- 凭据使用 AES-256-GCM 加密。默认主密钥为数据目录中的 `master.key`，也可用 `--key-file` 指向其他受保护位置。首次初始化时程序可生成密钥。Unix 数据目录必须为服务账号私有（0700），主密钥不可授予其他用户权限（0600）。Windows 请使用仅服务账号可访问的用户目录或设置相应 ACL。
- 备份前停止服务，保护整个数据目录、主密钥及 `remote/key.pem`。拿到主密钥和加密记录的人可以恢复凭据。不要将这些文件作为部署包分发。密钥遗失或不匹配时，程序会报告错误。
- `token` 可以在运行期间执行。轮换时，先停止服务，以服务用户运行 `termexo-server rotate-token`，再启动服务。控制和只读令牌会同时变更。新令牌需重新从 `token` 命令取得。
- 同一数据目录只允许一个写入进程。如果提示目录锁定，检查已有实例。不要删除运行中进程的锁文件。
- 服务版不创建桌面窗口或托盘。原生文件对话框、桌面通知和桌面 MCP 入口无法在该模式下使用。远程终端选目录时填写服务器上的路径。桌面版配置和系统密钥环不会自动迁移。
