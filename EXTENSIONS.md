# 下载与一起看开发入口

桌面端和房间服务的维护者可以从下表定位代码，在本机验证改动，再与上游 `release` 合并。

| 路径 | 职责 | 当前进度 |
| --- | --- | --- |
| `src/public/mediaRef.ts` | 通过影视服务器、单片或单集 GUID、媒体源 GUID 定位内容 | 下载和房间共用的类型 |
| `src/modules/downloads/` | 管理当前设备上按账户区分的下载任务 | 持久化队列、暂停、续传、重试与本地文件管理 |
| `resource/downloads/` | 在主窗口展示下载列表和分集进度 | 实时进度与速度、本地播放、文件定位与移除 |
| `src/modules/watch_together/` | 连接房间服务，描述同步播放状态 | 服务地址测试、按账户保存昵称和头像、播放状态类型 |
| `services/watch-together/` | 独立构建和运行的 Go 房间服务 | 健康检查、测试和 Docker Compose 启动配置 |

## 本地验证

在仓库根目录运行 `npm install` 和 `npm test`，编译桌面代码并运行测试。在客户端打开电影或单集，点击播放旁的「下载」。从侧栏或系统托盘进入下载中心。切换到其他页面后任务继续运行，退出客户端后可在下次打开时继续。下载文件保存在客户端数据目录的 `downloads/` 下，从「已下载」行末的菜单可以定位文件。

房间服务需要 Go 1.24 或更高版本。可以在两个终端分别运行以下命令。

```sh
cd services/watch-together
go test ./...
go run .
```

```sh
curl --fail http://127.0.0.1:8787/healthz
```

响应中的 `service` 为 `fntv-watch-together`，`version` 为健康检查接口版本。桌面模块的 `checkRoomService` 可验证同一地址。

也可以在服务目录执行 `docker compose up -d`。部署用 Compose 默认映射到局域网可达地址；本机开发可设置 WATCH_TOGETHER_BIND=127.0.0.1。环境变量 `WATCH_TOGETHER_PORT` 可调整宿主机端口。

## 接入上游客户端

- **下载**。在 `src/preload/plugins/` 接入「收藏」下方的下载入口和影片详情按钮。通过 `src/main/handlers/plugins/` 将请求交给下载模块，复用 `src/modules/fn_api/` 的登录态。下载任务按服务器和账户隔离，续传前核对原文件版本。
- **一起看**。在首页工具栏和播放器挂载房间界面。房间服务接入账户验证、成员和同步事件后，再启用加入入口。视频仍由每台设备使用自己的影视账户读取。
- **本地优先播放**。通过 `src/modules/players/` 选取已完成且版本匹配的本地文件。房间消息使用 `MediaRef` 和播放位置，文件路径只在本机使用。
