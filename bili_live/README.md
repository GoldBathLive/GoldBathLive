# B站真实连接器

Node 24 原生 WebSocket、zlib/brotli、crypto，无外部包。通过 `start.sh` 启动后在 `/studio` 配置。配置存于权限 0600 的 `bili_config.json`，已加入 gitignore；状态接口不返回凭据。留空字段保留已有配置，断开后点击连接恢复，服务重新启动会尝试读取已保存配置连接。

- 房间模式：填数字房间号（短号会解析为真实房间号）；可选 SESSDATA。请求官方房间/弹幕接口、WBI 签名与 buvid，收到认证成功包后才显示已连接。B站登录、风控、接口策略可能限制直连；失败会指数退避重试并显示状态。
- 开放平台：填主播身份码、app_id、access_key_id、access_key_secret；实现签名 start / heartbeat / end、WebSocket 认证。需要有效的平台应用权限。

`GET /api/bili/status` 查看连接与事件计数；`POST /api/bili/connect` 配置并连接；`POST /api/bili/disconnect` 停止连接及重试。默认只监听 127.0.0.1:8794，通过主服务 `/api/bili/*` 操作。

普通弹幕、礼物和关注投递到 `/api/event`，SC 作为弹幕问题投递；点歌与切歌转发音乐 API。压缩二进制消息包含长度、递归与解压大小校验。30 秒 WebSocket 心跳、20 秒开放平台场次心跳；超时或断线后重新认证。

环境变量：`BILI_PORT`、`BILI_CONFIG`、`GOLDBACH_LOCAL_URL`。主服务代理会读取 `BILI_PORT` / `MUSIC_PORT`，主服务改端口时请同时设置 `GOLDBACH_LOCAL_URL`。

离线验证：

```sh
node --test --test-isolation=none tests/upgrades.test.mjs tests/player.test.mjs
python3 -m unittest discover -s tests -p 'test_*.py'
python3 tools/patch_minimax_logos.py
```

测试直接驱动真实 HTTP 请求处理器，无需监听端口；不访问 B站、不调用语音或模型，不影响现有直播服务。
