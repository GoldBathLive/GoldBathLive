# Goldbach Live Studio（专属 B站 + 抖音 OBS 直播套件）

独立于主仓库的本地 OBS 直播看板与代理服务（零第三方 Python 依赖，只需 Python 3）。

## 一、快速启动

```bash
cd ~/source/goldbach-live
./start.sh
```

- 默认拉取线上 `https://www.goldbach.tech` 实时数据（自动兜底 `https://www.movan.tech/goldbach`）。
- 如需离线调试画面、测试 OBS 布局或演示效果，可加 `--demo`：

```bash
./start.sh --demo
```

启动后打开浏览器访问：
- **导播台（双屏同览 + 遥控开关）**：`http://127.0.0.1:8787/`
- **B站 16:9 横屏 OBS 源**：`http://127.0.0.1:8787/bilibili`
- **抖音 9:16 竖屏 OBS 源**：`http://127.0.0.1:8787/douyin`

> 如需在 OBS 源里直接开启语音播报或静音，可在 URL 后附加参数：
> - 开启中文 TTS 播报：`http://127.0.0.1:8787/bilibili?tts=1`
> - 仅画面静音（避免双路重复出声）：`http://127.0.0.1:8787/douyin?mute=1`
> - 查看抖音安全区参考线：`http://127.0.0.1:8787/douyin?guides=1`

---

## 二、本地 OBS「B站 + 抖音」同时开播配置

### 1. B站 16:9 横屏（主画布）
1. OBS `设置 → 视频`：基础与输出分辨率设为 `1920x1080`，帧率 `30`（看板类 24/30 fps 足够流畅且省 CPU）。
2. 新建场景「B站横屏」，添加 **来源 → 浏览器**：
   - URL：`http://127.0.0.1:8787/bilibili`
   - 宽度：`1920`，高度：`1080`
   - 勾选「通过 OBS 控制音频」（这样可在混音器里单独调节提示音/TTS音量）。
3. 叠加一轨无版权 Lo-fi / 轻钢琴背景音乐（媒体源循环播放，音量压到 `-24 dB` 左右）。
4. 在 B站直播后台获取服务器地址 + 串流密钥，填入 OBS `设置 → 推流` 即可开播。

### 2. 抖音 9:16 竖屏（两种常用做法）

**方式 A（最推荐，单 OBS 同时推双平台）**：
1. 给 OBS 安装免费插件 **Aitum Vertical**（内置独立 1080×1920 竖屏画布 + 独立推流配置）。
2. 在竖屏场景添加 **浏览器源**：
   - URL：`http://127.0.0.1:8787/douyin?mute=1`（声音复用主轨或单独开启）
   - 宽度：`1080`，高度：`1920`
3. 勾选导播台的「抖音显示安全区辅助线」，核对画面不会撞到抖音底部弹幕和右侧点赞区，调好后取消勾选。
4. 在 Aitum Vertical 设置里填入抖音推流码（若个人号无第三方推流码，改用下方方式 B）。

**方式 B（搭配抖音直播伴侣，零推流码门槛）**：
1. 电脑直接运行「抖音直播伴侣」，选择 **竖屏直播**。
2. 在素材里直接添加 **网页/浏览器源**：`http://127.0.0.1:8787/douyin`，尺寸拉满 `1080x1920` 即可；或者用 OBS 虚拟摄像头输出竖屏画面给抖音直播伴侣。

---

## 三、平台合规与防风控清单

1. **抖音页面已做专门合规隔离**：`/douyin` 界面不含任何网址、GitHub 链接、二维码或站外引流文案，避免触发抖音站外引流断播。
2. **防“低质无人直播”**：
   - B站建议选择 `知识 · 科学科普` 或 `科技` 分区，标题注明“AI 协作实时数据看板”。
   - 抖音建议采用 **“白天数据慢直播 + 晚间 1 小时真人开麦/复盘当日攻克的数学引理”** 组合模式，账号权重和留存都会好很多。
3. **音频防重音**：如果同一台电脑同时跑 B站和抖音两个浏览器源，建议一路开音效（`/bilibili`），另一路加 `?mute=1`（`/douyin?mute=1`），由系统或 OBS 统一混音。

---

## 四、B站画面素材说明（宣纸朱砂版）

B站 16:9 画面已独立为 `web/bilibili.html` + `web/bili.css` + `web/bili.js`，不再依赖抖音竖屏使用的 `live.css` / `live.js`，两路画面互不影响。

- **模型 / 工具图标**：`assets/models/*.svg` 来自 lobe-icons（MIT）。凡有官方彩色标识的厂商一律用彩色版（`*-color.svg`），其余按官方单色标识、以其品牌主色着色（如 Anthropic 橙、Groq 橙红），没有品牌主色的用墨色——**各家一视同仁，不做任何厂商的特殊高亮**。新增厂商时把 svg 放进该目录，并在 `web/bili.js` 的 `ICON_RULES` 里加一条「名称前缀 → 图标名」映射（按前缀长度降序匹配），有彩色版的同时加进 `COLOR_ICONS`。
- **名称大小写**：`bili.js` 的 `NAME_EXACT` / `NAME_PREFIX` 负责把原始 ID 还原成官方写法（如 `minimax-m78` → `MiniMax M78`、`gpt-6` → `GPT-6`）。
- **未识别厂商**：显示为金色首字印章，不会出现错误的品牌标识。
- `assets/sponsor/` 里保留了 MiniMax 官网原始标识文件（深色版与白色版，未经改动），当前页面**没有使用**；如需赞助位再启用。
### 语音与 AI 台词（可选服务）

`./start.sh` 会在有 node 的机器上顺带拉起两个本机服务，端口只绑 `127.0.0.1`；没装 node 就跳过，页面自动回落。

- **实时语音（edge-tts）**：`tts/server.mjs`（依赖 `msedge-tts`，已在 `tts/` 里装好）。`serve.py` 把 `/api/tts` 代理过去，页面用 `<audio>` 播放，口型跟随播放状态。服务没起或合成失败时回落到浏览器内置语音。是否启用仍由 `?tts=1` 或导播台「中文语音播报」开关决定；`?mute=1` 静音（写 `?mute=0` 视为不静音）。默认音色 `zh-CN-XiaoxiaoNeural`，可用环境变量 `TTS_VOICE` 换。
- **AI 台词（DSH）**：`dsh/bridge.mjs` 每次事件执行一次 `dsh --profile headless`，让 DeepSeek Harness 生成一句不超过 30 字的口语播报；`serve.py` 把 `/api/anchor-say` 代理过去。页面先等 DSH 1.2 秒，没结果先说模板台词，DSH 稍后返回则作为下一句补上；12 秒内最多调用一次。
  - **需要你先配置 DeepSeek 凭据**：DSH 报 `MISSING_CREDENTIAL` 时桥接返回 502，页面照常用模板台词。在 DSH 的 Models 页面写入密钥，或给桥接进程导出 `DEEPSEEK_API_KEY`（不要把密钥贴到对话里）。
  - 每次调用消耗 DeepSeek 额度；路径可用环境变量 `DSH_BIN` / `NODE_BIN` 指定。
- 状态自检：`curl http://127.0.0.1:8787/api/services` → `{"tts":true,"dsh":true}`。

### AI 主播（右栏）

右栏按优先级自动选择渲染方式，任何一档加载失败都会回退到下一档，不影响开播：

0. **V4 素材包运行时（当前默认）** — `anchor-v4/`（解压自 `resources/Minimax_AI_Live_V4.zip`），由 `anchor-v4/live_server.py` 提供（端口 8765，只听本机），`web/anchor-v4.js` 负责接入：
   - 透明画面页：`serve.py` 把 `/anchor/obs` 代理过去（带 `overlay=1` 强制透明模式），以 iframe 嵌进右栏，按 600×660 设计尺寸等比缩放。
   - 事件与字幕：`POST /api/event`（serve.py 同名代理）。映射——核验通过 / 整百里程碑 → `gift`（比心致谢）；提交被驳回 → `thinking`（扶下巴）；完成度上升 / 阶段播报 → `chat`（读弹幕）。
   - 语音口型：朗读时按 `answer.start → answer.level(0–1, 20 次/秒) → answer.end` 推送，音量取自 edge-tts 音频的实时分析器（取不到时用正弦近似）。
   - 字幕由主播页自己显示，此时卡片气泡隐藏；副标题显示「实时播报 · AI 主播」。
   - V4 素材包不是 Cubism 模型（说明里写明原生模型仍需自行绑网格与参数），所以这一档**不依赖 Live2D SDK**。

**主播播报策略**（导播台「主播播报策略」下拉，控制项 `anchor_policy`）——每条通过都播会淹没直播，所以默认"正常"：

| 模式 | 行为 |
| --- | --- |
| 正常（默认） | 里程碑（整百条）立即播；普通通过先累计，**满 3 分钟后合并成一句**（"过去 X 分钟有 N 条通过…"）；驳回只计数；每 15 分钟一次概况 |
| 精简 | 只播里程碑 + 每 15 分钟概况 |
| 关闭 | 不主动播报数据，只响应弹幕 / 礼物 / 关注 |

观众互动（弹幕 / 礼物 / 关注）不受此限制，由主播服务自己排队（最多 8 条）。实测：6 分钟内注入约 90 条通过事件，主播只播报了 2 次（1 次即时 + 1 次 3 分钟合并）。

**主播怎么接数据**（都在 `web/bili.js`，台词经 `anchorSay` 排队，按优先级插队、到点回落到常态播报；TTS 开启时朗读，口型跟随浏览器语音状态）：

| 数据事件 | 主播反应 |
| --- | --- |
| 新引理通过（records 出现新的 ACCEPTED） | 欢呼 + 「刚刚，@某某 通过 Lean 4 核验…」+ 喜报 + 音效 |
| 新提交被驳回（activities 里新的 rejected/error，30 秒节流） | 歪头眯眼的思考表情 + 「有一条提交被 Lean 驳回了，Agent 正在调整后重试。」 |
| 已证引理每满 100 条 | 欢呼 + 「已证引理突破 N 条！」 |
| 完成度每涨 1 个百分点 | 「完成度达到 N%！」 |
| 每 5 分钟 | 阶段播报概况 |
| 常态 | 气泡显示当前概况（已通过 / 完成度 / 在线 Agent） |

1. **分层部件渲染（当前默认）** — `assets/anchor/live2d/parts/`（58 层官方分层部件 + `manifest.json`），由 `web/anchor-parts.js` 驱动：待机歪头 + 眨眼 + 视线游移、TTS 说话时口型张合、有新引理通过时跳起欢呼；耳环与工牌有摆动。调试参数 `?props=Recorder,Windscreen,Shell` 可显示默认关闭的道具层。
2. **Live2D 模型（完整支持）** — 把 Cubism Editor 导出的整套文件放到 `assets/anchor/live2d/`，入口命名 `anchor.model3.json`（或用 `?live2d=<路径>` 指定），由 `web/anchor-live2d.js` 加载，加载成功后自动关掉部件渲染，卡片副标题显示「实时播报 · Live2D」。运行时已本地化在 `assets/anchor/live2d/runtime/`（Live2D Cubism Core 专有许可，附 LICENSE；pixi.js 与 pixi-live2d-display 为 MIT）。

   已实现的行为：
   - **加载与适配**：等比适配、底边贴地、顶部给气泡留位；**贴图预检**——入口引用的贴图缺任何一张就保持回退，避免半截渲染（素材分批到位时很有用）。
   - **待机**：有 `Idle`/`通常`/`Wait` 动作组就循环播放；没有动作组时用参数自己驱动呼吸与转头（`ParamAngleX/Y/Z`、`ParamBodyAngleX`、`ParamBreath`）。
   - **眨眼**：`ParamEyeLOpen/ParamEyeROpen`。
   - **口型**：`ParamMouthOpenY` 跟随 edge-tts 的**真实音量**（WebAudio 分析器）；分析器取不到数据时回落到正弦。
   - **欢呼**：优先播 `Cheer`/`Joy`/`Special`/`Tap` 动作组 → 尝试 `happy` 表情 → 叠加一次程序化跳起。
   - **思考**（提交被驳回）：歪头 + 眯眼。
   - 调试：控制台执行 `AnchorLive2D.info()` 可看模型路径、动作组、参数列表。

   模型建议：Cubism 4/5 导出（model3.json + moc3 + 贴图 + motions + physics）；动作组命名用 `Idle`（待机）和 `Cheer`（欢呼）即可被自动识别。
3. **2.5D 立绘（兜底）** — `assets/anchor/minimax-anchor.png`，CSS 呼吸摆动。

素材说明：分层部件来自「MINIMAX 正面立绘｜分层原画 v1」，官方说明里网页端就是用二维变换演示部件运动，正式面捕仍需在 Cubism 中完成网格与参数绑定；对照图见 `assets/anchor/live2d/Front.reference.png`。

- **AI 主播**（右栏）：`assets/anchor/minimax-anchor.png` 是形象参考图抠出的透明底立绘，目前是 **2.5D 待机动效**（呼吸 + 轻微摆动，有新通过时欢呼），气泡里播报实时数据。形象参考原图与三视图也一并保留在 `assets/anchor/`。后续若生成出 3D 模型（GLB），把 `bilibili.html` 里的 `<img id="anchor-figure">` 换成 Three.js 画布即可，`renderAnchor` / `cheer` 的接口不用改。

---

## 五、Linux 硬编推流 + Windows 直播姬零重编转发实践（24H 架构）

对于 Linux 宿主机产出画面、Windows 端（或 KVM 虚拟机 `dockurr/windows`）运行 B 站直播姬开播的场景，本仓库已沉淀一套**低负载零二次编码**推流链路：

```text
Linux 播出机 (Xvfb + 无头 Chrome 30fps + PipeWire 隔离虚拟声卡 + VAAPI 硬编 ffmpeg)
   │  rtmp://127.0.0.1:1935/live/goldbach (H.264 1080p@30fps 4500k + AAC 48kHz)
   ▼
本地 RTMP 中继 (MediaMTX 容器，监听 0.0.0.0:1935)
   │  rtmp://<LINUX_HOST>:1935/live/goldbach
   ▼
Windows / KVM 虚拟机 PowerShell 中继 (assets/win-tools/relay.ps1, ffmpeg -c copy 零重编)
   │  rtmp://127.0.0.1:1935/live/livehime
   ▼
B 站直播姬「第三方推流模式」→ B 站直播间
```

### 1. Linux 播出机端
1. 安装依赖与 PM2 守护：
   ```bash
   npm install
   ./tools/setup-vendor.sh   # 拉取中文敏感词库与可选旁挂场控工具
   pm2 start ecosystem.config.cjs
   ```
2. 启动本地 `MediaMTX` RTMP 服务器（示例）：
   ```bash
   podman run -d --name goldbach-rtmp --restart unless-stopped \
     -p 1935:1935 bluenviron/mediamtx:latest
   ```
3. 在导播台（`http://127.0.0.1:8787/`）配置推流地址为 `rtmp://127.0.0.1:1935/live`、串流密钥 `goldbach`，点击启动即可由 [streamer/manager.py](streamer/manager.py) 自动拉起 Xvfb + 无头 Chrome（含 `127.0.0.1:9222` CDP）+ PipeWire 虚拟声卡 + `h264_vaapi` 硬编推流。
4. 后续修改前端页面后，在导播台点击 **「不断播热刷新直播画面」**（调用 `POST /api/stream/reload`），仅通过 CDP 刷新页面而不中断 `ffmpeg` 推流。

### 2. Windows 接收端（`assets/win-tools/relay.ps1`）
1. 在 B 站直播姬左上角切换到 **「第三方推流模式」** 并开播（直播姬会在本机 `127.0.0.1:1935` 监听推流码 `livehime`）。
2. 如 Windows 未预装 `ffmpeg`，可将 Windows 版 `ffmpeg.exe` 放至 Linux 宿主机的 `assets/win-tools/ffmpeg.exe`（已被 `.gitignore` 忽略），脚本会自动从宿主机拉取。
3. 在 Windows PowerShell 中直接运行：
   ```powershell
   # KVM (dockurr/windows) 默认宿主机网桥为 169.254.1.2，跨机部署可先设 $env:GOLDBACH_HOST='<宿主机IP>'
   irm http://169.254.1.2:8787/assets/win-tools/relay.ps1 | iex
   ```
   脚本使用 `ffmpeg -c copy` 纯流复制转发（**CPU 占用极低，几乎零二次编码损耗**），断线自动每 2 秒重连，并自动兼容直播姬两种 RTMP 路径写法。

### 3. 本地多机位舞台与 L2 离线视频主播
- **三机位自动轮播**：主总览（150s）↔ 全景攻关路线图与八大猜想（30s）+ 新引理通过自动 10s 捷报特写，均可在导播台手动切换。
- **L2 透明循环视频主播**：由 [tools/render_anchor_videos.py](tools/render_anchor_videos.py) **100% 离线**基于 `assets/anchor-hd/*.png` 逐帧合成至 `assets/anchor-video/{idle,speaking,happy,curious}.webm`（`yuva420p` 透明 VP9），可随时本地重渲：
  ```bash
  python3 tools/render_anchor_videos.py
  ```
- **高并发防护与流式问答**：内置 `@q78kg/mint-filter` 敏感词过滤、`rate-limiter-flexible` 限流、`lru-cache` 缓存与磁盘持久化、FIFO 点歌队列（上限 15 首、3 票切歌）、以及支持 `Gemini` 原生 SSE / `mcode acp` + `MediaSource` 流式 TTS 播报。
