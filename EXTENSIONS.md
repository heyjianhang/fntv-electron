# 下载与一起看开发入口

桌面端和房间服务的维护者可以从下表定位代码，在本机验证改动，再与上游 `release` 合并。

| 路径 | 职责 | 当前进度 |
| --- | --- | --- |
| `src/public/mediaRef.ts` | 通过影视服务器、单片或单集 GUID、媒体源 GUID 定位内容 | 下载和房间共用的类型 |
| `src/modules/downloads/` | 管理当前设备上按账户区分的下载任务 | 持久化队列、暂停、续传、重试与本地文件管理 |
| `resource/downloads/` | 在主窗口展示下载列表和分集进度 | 实时进度与速度、本地播放、文件定位与移除 |
| `src/modules/watch_together/` | 连接房间服务，描述同步播放状态 | 共享观看状态、直接加入、状态同步、断线恢复、昵称与头像 |
| `services/watch-together/` | 独立构建和运行的 Go 房间服务 | 房间成员管理、播放事件、心跳和 Docker 部署 |

Windows 交接参阅[构建与验收](WINDOWS-BUILD.md)。房间服务的 HTTPS、共享连接密钥与专用 NAS 模式参阅[部署指南](services/watch-together/README.md)。

## 本地验证

在仓库根目录运行 `npm install` 和 `npm test`，编译桌面代码并运行测试。在客户端打开电影或单集，点击播放旁的「下载」。从侧栏或系统托盘进入下载中心。切换到其他页面后任务继续运行，退出客户端后可在下次打开时继续。下载文件保存在客户端数据目录的 `downloads/` 下，从「已下载」行末的菜单可以定位文件。

桌面端联调需要 Go 1.24 或更高版本和可用的图形桌面。在仓库根目录执行 `npm run test:rooms:desktop`，测试会使用临时目录、模拟的飞牛影视接口、测试视频和真实的 Go 服务，不需要 NAS 账号。两个终端可分别用以下命令验证服务。

```sh
cd services/watch-together
go test ./...
go run .
```

```sh
curl --fail http://127.0.0.1:8787/healthz
```

响应中的 `service` 为 `fntv-watch-together`，`version` 为健康检查接口版本，`rooms` 为房间协议版本，两者均应为 `1`。桌面模块的 `checkRoomService` 可验证同一地址。

需要测试当前源码时，在服务目录执行 `WATCH_TOGETHER_BIND=127.0.0.1 docker compose -f compose.yaml -f compose.build.yaml up -d --build`。`WATCH_TOGETHER_PORT` 可调整宿主机端口。详细步骤见[房间部署与使用](services/watch-together/README.md)。

## 接入上游客户端

- **下载**。在 `src/preload/plugins/` 接入「收藏」下方的下载入口和影片详情按钮。通过 `src/main/handlers/plugins/` 将请求交给下载模块，复用 `src/modules/fn_api/` 的登录态。下载任务按服务器和账户隔离，续传前核对原文件版本。
- **一起看**。`src/preload/plugins/watchTogether.ts` 提供首页、详情和播放器入口。`src/main/handlers/plugins/watchTogether.ts` 复用当前账号核对片源，并保管房间凭证。服务端默认按影视地址摘要分组，专用 NAS 模式将持有连接密钥的用户归入同一组。服务端不校验飞牛身份。视频由每台设备使用自己的影视账号读取。
- **本地优先播放**。通过 `src/modules/players/` 选取已完成且版本匹配的本地文件。一起看使用内置网页播放器，由 `downloadStream.ts` 拦截匹配的原片请求。房间消息使用影片和媒体标识，文件路径只在本机使用。
