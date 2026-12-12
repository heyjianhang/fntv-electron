# 一起看服务部署与使用

供家庭影视库管理员部署房间服务，以及使用桌面端的成员共享观看状态和加入。请使用 room.8 客户端和 room.7 或更高版本的服务。整组成员共用一个服务实例。服务使用 HTTP 长轮询，容器监听 TCP 8787。默认配置没有访问密钥，只适合可信内网。若要使用公网 TCP 穿透，请先按后文配置 TLS 与密钥，再开放入口。

## 选择部署方式

### 从本地预览包离线部署

按运行 Docker 的设备选择目录。Intel 和 AMD 设备使用 `docker-amd64`，64 位 ARM 设备使用 `docker-arm64`。将同一目录的 `watch-together.tar` 和 `compose.yaml` 放到目标设备，先在 Docker 中导入镜像，再导入 Compose 配置。也可在该目录执行以下命令。

```sh
docker image load -i watch-together.tar
docker compose up -d
```

### 从当前源码构建

在仓库的 `services/watch-together` 目录执行以下命令。适合尚未发布镜像时试用。

```sh
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

### 从正式发布页部署

在发布页选择与客户端匹配的版本，将该版本的 `compose.yaml` 导入 Docker Compose，或在文件所在目录执行 `docker compose pull` 和 `docker compose up -d`。不要把旧的 room.5 镜像用于建房。

## 在可信内网验证默认配置

1. 在服务所在设备运行 `curl --fail http://127.0.0.1:8787/healthz`，确认响应包含 `"rooms":1`。端口冲突时可修改 Compose 中映射到容器 8787 的宿主端口。
2. 两台客户端用相同的影视服务器地址登录，各自使用有播放权限的飞牛影视账号。影视服务器地址的协议、域名或 IP、端口要一致。不同的地址默认进入不同的房间列表。单台 NAS 可用下文的专用模式。
3. 在「设置 → 一起看」中填写同一个房间服务地址，例如 `http://192.168.1.20:8787`。点「测试连接」后保存。跨设备使用时将示例 IP 换成服务所在设备的局域网地址。
4. 在同一页设置昵称，点「上传图片」选择 JPG、PNG 或 WebP（8 MB 以内，最多 4000 万像素）。确认预览后点「保存资料」，下次建房或加入时生效。未设置昵称时，其他房间成员以及公开列表中的用户可看到影视账号名。资料仅保存在当前设备，按影视服务器和账号区分。

## 使用 TCP 穿透和 HTTPS

本节适用于一台 NAS 有多个访问地址，且管理员可控制穿透规则的家庭。隧道只需把一个 TCP 端口转发到宿主机的 8787 端口。影视登录和播放仍需每台设备单独连通影视服务器。不要把 NAS 密码当作房间密钥。

### 准备服务

1. 将 `compose.yaml`、`compose.tls.yaml` 放在一个只有管理员可访问的目录。用本地源码构建时还需要 `compose.build.yaml` 和服务源码。
2. 服务器证书及私钥分别放在 `tls/cert.pem` 和 `tls/key.pem`。证书的 SAN 要包含实际访问的域名或 IP。若需内外网分别直连，将两个地址都写入 SAN。容器以 UID 65532 运行，确保该用户能读取挂载的文件，避免其他用户读取私钥。
3. 新建受保护的 `.env`，设置 `WATCH_TOGETHER_KEY` 为随机 48 位十六进制字符串，例如用 `openssl rand -hex 24` 生成。已有配置请保留原值。若只服务于一台 NAS，可同时设置 `WATCH_TOGETHER_SINGLE_NAS=1`，允许影视内外网地址不同的用户进入同一房间列表。该选项会合并所有地址，仅供单台 NAS 专用实例。需要限制监听地址时，将 `WATCH_TOGETHER_BIND` 设为宿主机对应的局域网 IP。
4. 使用以下命令启动。升级现有容器会中断当前房间。后续更新也需带上 TLS 配置文件。

```sh
# 正式镜像
docker compose -f compose.yaml -f compose.tls.yaml up -d

# 或从当前分支构建并启动
docker compose -f compose.yaml -f compose.build.yaml -f compose.tls.yaml up -d --build
```

### 验证与分发

以下示例以独立的自签名服务器证书和随机十六进制密钥为例。在服务目录执行，替换 `ROOM_URL` 为实际访问地址。请先验证局域网，启用 TCP 映射后再从外部网络验证。`/healthz` 可匿名读取，期望 `rooms`、`photos` 都为 1 且 `keyRequired` 为 true。下方不带密钥的房间请求应返回 403。

```sh
ROOM_URL=https://rooms.example.org:8787
curl --fail --cacert tls/cert.pem "$ROOM_URL/healthz"
curl --cacert tls/cert.pem -o /dev/null -w '%{http_code}\n' \
  -H 'Content-Type: application/json' -d '{}' "$ROOM_URL/v1/rooms/list"
```

在装有 Node.js 22 的受信任管理环境中，用同一地址生成私密配置。命令读取 `.env` 和公开证书，不读取 TLS 私钥。更换地址时为不同的配置使用不同文件名。已有文件不会被覆盖。

```sh
ROOM_URL="$ROOM_URL" node --env-file=.env <<'JS'
const fs = require('node:fs')
const { X509Certificate } = require('node:crypto')
const secret = process.env.WATCH_TOGETHER_KEY
const address = process.env.ROOM_URL
if (!secret || !/^[0-9a-f]{48}$/i.test(secret) || new URL(address).protocol !== 'https:') {
  throw Error('请检查 HTTPS 地址与密钥')
}
const cert = new X509Certificate(fs.readFileSync('tls/cert.pem'))
const key = ['fntv1', secret, cert.raw.toString('base64')].join('.')
fs.writeFileSync('private.fntv-room.json', JSON.stringify({address,key}), {mode:0o600,flag:'wx'})
JS
```

请把生成的文件私下发给受邀成员。成员登录飞牛影视后，打开「设置 → 一起看 → 导入配置」，核对地址，点击「保存地址」。客户端保留系统证书校验，仅对相应连接信任导入的证书。若自签名证书更新，请重新生成配置并导入。使用受信任的公有证书时，可直接填写 HTTPS 地址和连接密钥。

## 一起看一部影片

- 点击首页搜索旁的双人图标，打开「共享我的观看状态」。开关按本机影视账号和房间服务地址生效，默认关闭。浏览详情页不会共享。开启后，内置网页播放器播放时自动共享，暂停仍可加入。播放时也可从右上角开启共享。
- 其他成员从首页点同一个图标，可看到正在共享的昵称、头像、片名和集数。点「加入」跟随该片源的进度。主动加入后你会出现在该组的成员中，加入操作不会改变自己平时的共享开关。
- 发起共享后，可在播放页点击右上角的头像关闭共享，本机播放不受影响。若仍有其他人一起观看，他们可以继续播放。
- 每位成员都能播放、暂停、快进、快退和调整倍速。点头像可查看完整成员列表。点返回自动退房，其他成员可以继续观看。最后一人离开后房间关闭。已开共享的用户切集后自动共享新一集。仍在原来一集的朋友需返回首页重新加入。
- 客户端通过当前账号核对片源，分别读取影片。原片请求优先使用该账号已下载且版本匹配的文件，转码请求仍由影视服务器处理。观看记录由内置播放器按账号上报。外部播放器和 MPV 独立播放。
- 短时掉线会重试并重新对齐，超过 30 秒未收到心跳的成员会过期，需要重新加入。重启服务会清空内存中的房间。

## 服务边界

服务接收影视服务器地址的摘要、影片和片源标识、片名、房间昵称、头像选项或 96 × 96 的 JPEG 缩略图和播放状态。服务不接收飞牛密码、账号令牌、本地文件路径或视频流。未设置昵称时会将账号名作为昵称发送。

影视服务器地址摘要只用于分组。房间服务不验证飞牛账号身份，能访问服务并知道影视地址的人可自行构造请求查看公开房间、提供昵称或加入公开房间。不要将默认无密钥服务直接映射到公网。私密配置等同于这一组的通行凭证，使用单独的安全渠道分发。若怀疑泄露，立即更换密钥，重建容器并重新下发配置。
