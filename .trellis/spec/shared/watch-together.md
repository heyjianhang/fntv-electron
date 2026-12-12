# 一起看房间协议与回归测试

## 适用范围

桌面端和 Go 服务的维护者在修改房间接口、播放器事件或本地下载拦截时，使用本文核对跨端行为。部署方式见[服务说明](../../../services/watch-together/README.md)。

## 接口

- `GET /healthz` 返回 `service`、`version`、`rooms`、`photos`、`keyRequired` 和 `release`。仅支持健康检查的旧服务没有 `rooms: 1`。
- `POST /v1/rooms/{op}` 接受 JSON。操作有 `list`、`create`、`inspect`、`join`、`watch`、`control`、`avatar` 和 `leave`。
- 桌面端 `room:enter({code})` 或 `room:enter({hidden,index,state?})` 返回播放器相对路径。空字符串表示留在当前播放器。其他 IPC 入口见 `src/main/handlers/plugins/watchTogether.ts`。

## 数据约定

`X-FNTV-Library` 是去掉尾部斜杠的影视地址的 SHA-256 小写十六进制摘要，只用于分组。客户端通过自己的飞牛登录态检查 `getPlayInfo` 和 `getStreamList`。服务端不能证明昵称或账号的真实性。

开启连接密钥时，客户端在 HTTPS 请求头 `X-FNTV-Room-Key` 提供共享密钥。私有证书仅限当前连接使用，仍须校验主机名、签发链和有效期。主进程以系统安全存储加密密钥并核对影视服务器、房间地址。配置文件只在受信任的成员之间传递。`WATCH_TOGETHER_SINGLE_NAS=1` 必须搭配密钥才允许启动，启用时各影视地址共用同一个房间列表。

```json
{
  "nickname": "小北",
  "avatar": "fox",
  "private": true,
  "movie": {"item":"ep1","media":"m1","title":"测试影片","position":12,"paused":true,"rate":1}
}
```

上例为建房请求。加入请求包含 `code`、`nickname` 和 `avatar`。两者返回成员标识、房间快照和独立的 `token`。令牌仅保存在主进程，用于后续请求的 `Authorization: Bearer` 头。房间请求中禁止携带 NAS 凭证、本地路径或视频地址。

图片头像由桌面端裁剪为 96 × 96 的 JPEG，以最多 16384 字符的 data URL 在建房或加入时发送。服务端验证并重新编码，成员列表和事件中只传 `avatar: "photo"`。按需请求 `avatar` 并传 `code,member`，成功返回 `image`，已退出的成员返回 404。禁止发送原图和路径。

`watch` 传入 `code`、`since`，无变更时最多等待 4 秒。快照包含 `code,private,members,position,paused,rate,version,events`。位置以秒计，播放时计入服务端经过的时间。事件仅保留最近 32 条。以快照恢复状态，以事件显示提示。

`control` 传入 `code,seq,action,state`。每位成员的 `seq` 单调递增，过期序号仅返回快照。支持 `play,pause,seek,rate,ended`。服务端将向后跳转的事件标为 `rewind`。退出传 `code`，以成员令牌确认身份。

## 校验和错误处理

| 条件 | 预期 |
| --- | --- |
| 未知 JSON 字段、越界位置或倍速 | HTTP 400。位置范围 0 至 604800 秒，倍速 0.1 至 8 |
| 启用连接密钥后房间请求缺少密钥或密钥错误 | HTTP 403 |
| 成员令牌无效或超时，仍有其他成员 | HTTP 401，解绑同步 |
| 房间关闭、跨影视地址访问 | HTTP 404 |
| 房间已有 32 人 | HTTP 409 |
| 服务已有 128 间房 | HTTP 429 |
| 当前账号没有同一片源 | 桌面端在加入前停止，不增加成员数 |

## 常见场景

- 常规播放时，房主返回后其他成员继续播放，最后一人离开时房间关闭。
- 短时掉线后继续长轮询，按最新快照校准暂停、位置和倍速。超过 30 秒未活动的成员在后续请求时移除。
- 加入暂停中的房间时，个人续播点和自动播放可能晚于元数据事件到达。初始化阶段保留房间暂停点，首次键盘或指针输入后立即允许主动控播。

## 必测项目

1. 服务目录执行 `go test -race ./...`，检查私密房间不可发现、令牌和序号、跨库隔离、过期与清房。
2. 仓库根目录执行 `npm test`，检查两端长轮询、远程跳转不回传、旧版服务拒绝和自动播放冲突。
3. 执行 `npm run test:rooms:desktop`，检查入口位置、建房与邀请码、断网恢复、图片上传、重新加载、另一端读取、头像折叠、本地原片和两种返回方式。可选设置 `ROOM_TEST_CONFIG` 指向私密配置，额外验证导入和外部连接。

## 本地原片验证的误判

仅断言 NAS 的请求数没有增长会把浏览器缓存命中算成本地文件播放。测试时给每次播放使用不同的查询参数，结合 Node 的 `http.server.response.finish` 事件确认本机流服务实际返回 200 或 206，并核对 NAS 没有重复提供视频。
