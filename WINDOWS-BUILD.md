# 在 Windows 构建飞牛影视

本指南供接手的 Windows 开发者或构建 Agent 使用。目标是从个人仓库生成可安装的 x64 NSIS 安装程序，验证安装和一起看功能，交付安装包、提交号与 SHA-256。只构建客户端即可，已有的房间服务可以继续使用。

## 1. 准备 Windows x64 环境

安装 Git for Windows（含 Git Bash）、Node.js 22 x64（含 npm）和 Go 1.26 x64。需要 Windows PowerShell、能打开图形窗口的桌面会话，以及访问 npm、Go 模块和 GitHub Releases 的网络。使用本机 Windows 工具链，所有 Bash 命令都在 **Git Bash** 中执行。尽量使用较短的本地路径，例如 `C:\src`。

```bash
git --version
node -p "process.platform + ' ' + process.arch + ' ' + process.version"
npm --version
go version
go env GOOS GOARCH
powershell.exe -NoProfile -Command '$PSVersionTable.PSVersion'
```

确认 Node 输出 `win32 x64 v22...`，Go 目标为 `windows amd64`。若路径指向 WSL 或旧工具链，先修正 PATH 并重新打开 Git Bash。

## 2. 获取个人分支

第一次构建时执行以下命令。

```bash
git clone --single-branch --branch feat/desktop-extensions https://github.com/heyjianhang/fntv-electron.git
cd fntv-electron
```

复用工作区时，先用 `git remote get-url origin` 和 `git status --short --branch` 确认是上述个人仓库且没有未保存的改动。若有本地改动，保留现场并另选空目录克隆。干净的仓库可直接更新。

```bash
git fetch origin
git switch feat/desktop-extensions
git pull --ff-only origin feat/desktop-extensions
```

在仓库根目录执行 `git rev-parse HEAD` 和 `node -p "require('./package.json').version"`，记录实际提交号和版本。本次版本为 `2.6.2-room.8`。

## 3. 测试并构建

在仓库根目录运行下列脚本。任一步失败即停下检查，避免用到上一次的产物。脚本使用锁文件安装依赖，校验 MPV 资源，编译 Go 代理和 TypeScript，随后由 electron-builder 生成安装程序。无需 Docker、NAS 密码、GitHub 发布令牌或签名证书。

```bash
set -e
export OS=Windows_NT
export CSC_IDENTITY_AUTO_DISCOVERY=false
npm ci --no-audit --no-fund
npm run clean
bash ./scripts/prepare-player.sh
test -f third_party/fntv-mpv/mpv.exe
test -d third_party/fntv-mpv/portable_config
(cd services/watch-together && go test ./...)
npm test
npm run test:rooms:desktop
npm run build:win
version=$(node -p "require('./package.json').version")
installer="release/飞牛影视_${version}_win_x64.exe"
test -s "$installer"
sha256sum "$installer" | tee "$installer.sha256"
```

桌面测试在临时目录运行模拟影视服务器与真实的本地房间服务。需要可交互桌面。构建命令带 `--publish never`，本次交接无需创建标签或发布 Release。

## 4. 验收并交付

1. 这版安装程序应为 `release/飞牛影视_2.6.2-room.8_win_x64.exe`。在 PowerShell 里还可用 `Get-FileHash -Algorithm SHA256 '.\release\飞牛影视_2.6.2-room.8_win_x64.exe'` 复核。交付安装程序和同名 `.sha256` 文件。`win-unpacked` 仅供调试。
2. 在测试设备或新用户环境运行安装包。使用空安装目录以免覆盖其他版本。此包没有受信任的发布者签名，安装前核对来源与校验值，遵守设备策略。
3. 确认安装目录中有 `飞牛影视.exe`、`resources/app.asar`、`third_party/fntv-mpv/mpv.exe` 和 `third_party/proxy/proxy.exe`。启动后应显示「飞牛影视」，能登录媒体库并播放视频。
4. 有实机联调条件时，从管理员私下获取 `.fntv-room.json`。先用自己的影视地址和账号登录，再进入「设置 → 一起看 → 导入配置」，确认地址后点「保存地址」。上传 JPG、PNG 或 WebP，点「保存资料」，重新打开设置确认头像仍在。
5. 用另一台设备的独立账号登录同一个影视库。双方都需有同一片源的播放权限。一端从首页双人图标打开「共享我的观看状态」，用内置网页播放器正常播放。另一端从同一入口核对头像、片名和集数，直接点「加入」。验证暂停、跳转、恢复、返回退出和标题栏显隐。关闭共享后再次播放，确认不再出现在另一端的列表。房间服务只同步状态，不能代替影视服务提供影片。
6. 交接时记录分支、提交号、版本、安装包路径、SHA-256、各项测试结果和未验证项。私密配置、密钥和 NAS 凭证都应留在仓库、安装包和测试报告之外。

## 常见问题

- **找不到 MPV 或 portable_config**。核对 Git Bash 的 `echo "$OS"` 为 `Windows_NT`，确认 `cygpath`、`powershell.exe` 可用并重新运行准备脚本。若下载校验失败，检查网络和代理，保留脚本中的校验步骤。
- **打包时文件被占用**。退出开发版和测试版，检查其代理、播放器是否已结束，再重试构建。
- **解压签名工具时报符号链接权限不足**。使用组织允许创建符号链接的 Windows 构建环境，或改用 Actions 的「一起看构建与发布」手动选择 `windows`。
- **没有可用的房间服务**。先完成本机自动测试和安装验证，将实机联调标明为未测。需要新建服务时参阅[部署文档](services/watch-together/README.md)。
