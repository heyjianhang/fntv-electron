### 下载安装

- Apple 芯片的 Mac 选 `mac_arm64.dmg`，Intel Mac 选 `mac_x64.dmg`。拖到「应用程序」后首次打开，如提示无法验证开发者，确认来源后到「系统设置 → 隐私与安全性 → 仍要打开」。本版使用本地签名，未经 Apple 公证。
- Windows 64 位选 `win_x64.exe`。未签名安装程序可能触发 SmartScreen，个人设备允许时可选择「更多信息 → 仍要运行」。
- 下载是桌面端功能。一起看目前支持服务连接测试、房间昵称和内置头像设置。建房和同步播放在后续版本提供。

### 部署一起看服务

下载同一发布页的 `compose.yaml`，在飞牛 Docker 的 Compose 中导入，或在文件所在目录运行 `docker compose up -d`。镜像支持 AMD64 和 ARM64，默认局域网端口为 8787。升级时使用新版本的 Compose，执行 `docker compose pull` 和 `docker compose up -d`。

在桌面端进入「设置 → 一起看」，填写 `http://NAS的局域网IP:8787`，点「测试连接」后保存。房间服务地址跟随当前 NAS，昵称和头像按当前设备上的影视账号保存。

`watch-together-image.tar` 是同版本双架构 OCI 镜像归档；如设备无法访问 GHCR，可使用支持 OCI 归档的工具导入。`SHA256SUMS` 用于核对发布文件。
