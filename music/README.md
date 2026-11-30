# 拉普拉斯点歌服务

Node 24 原生运行，无需 npm 安装。`start.sh` 会同时启动 B站连接器（127.0.0.1:8794）和音乐服务（127.0.0.1:8793），由主服务代理。修改后统一重启一次即可，导播台 `/studio` 可配置连接、测试点歌和查看队列。

将 `.mp3/.ogg/.m4a/.wav` 放入 `music/playlist/`；文件名作为歌名，服务启动或点歌时重新扫描。空闲时循环本地歌单，用户点歌优先。仓库不附带音乐文件。

在线搜索会尝试网易云公开搜索及可播外链，下载成功才入队；版权、登录或地区限制导致不可播时会明确返回失败，允许改用本地歌曲或外部工具注入：

```json
{"title":"歌名","artist":"歌手","url":"https://example.org/audio.mp3","user":"观众"}
```

POST `/api/music/request`；普通弹幕点歌格式为 `点歌 歌名` 或 `#点歌 歌名`，`切歌` / `#切歌` 切歌。每位用户点歌间隔 15 秒、切歌间隔 10 秒，最多等待 15 首。返回的 `position: 0` 表示已经开始播放，1 起表示等待位置。音频限 80MB，公网 HTTP(S) 地址，成功缓存复用 24 小时；音频播放及 Range 请求统一经本地 `/api/music/stream`。

`GET /api/music/state` 查看状态；`POST /api/music/control` 接受 `paused`、0–1 的 `volume`、`clear`（仅清等待队列）；`POST /api/music/skip` 切歌。播放结束使用 `play_id` 防止多个页面重复切歌。`/bilibili?mute=1` 的导播预览不播放音乐、不触发结束切歌；正式 OBS 浏览器源不要加此参数。浏览器阻止自动播放时，点击正在播放微标启用音乐。语音开始/结束会在 300ms 内压到 0.06 / 恢复导播设定音量（默认 0.24）。

环境变量：`MUSIC_PORT`、`MUSIC_PLAYLIST`、`MUSIC_CACHE`、`GOLDBACH_LOCAL_URL`。主服务非默认端口时需将 `GOLDBACH_LOCAL_URL` 指向它。`cache/music/` 是可删除的下载缓存。
