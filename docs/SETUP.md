# Musicio 配置指南

> 本文件记录本机配置步骤。不要把真实 cookie、API key、OAuth token 写进本文或提交到仓库。

## 1. 当前推荐启动方式

公开仓库默认使用 mock provider，先确保 PWA、后端、播放器、WebSocket 都能跑：

```env
AI_PROVIDER=mock
MUSIC_PROVIDER=mock
```

启动：

```bash
npm install
npm start
```

打开：

```txt
http://127.0.0.1:3001
```

诊断接口：

```bash
curl -s http://127.0.0.1:3001/api/providers
curl -s http://127.0.0.1:3001/api/diagnostics
curl -s "http://127.0.0.1:3001/api/context/debug?input=debug"
curl -s -X POST http://127.0.0.1:3001/api/ai/test \
  -H 'Content-Type: application/json' \
  -d '{"message":"测试 AI provider"}'
curl -s -X POST http://127.0.0.1:3001/api/music/test \
  -H 'Content-Type: application/json' \
  -d '{"query":"night"}'
```

## 2. Codex OAuth 配置

Musicio 的 `codex_cli` provider 只调用本机官方 Codex CLI，不读取 OAuth token 文件。

### 安装 / 更新 Codex CLI

```bash
npm i -g @openai/codex
```

### 登录 ChatGPT / Codex OAuth

优先使用：

```bash
codex login
```

或者新版本帮助文档中的 ChatGPT sign-in flow：

```bash
codex --login
```

按浏览器提示选择 “Sign in with ChatGPT”。

### 检查登录状态

```bash
codex login status
```

期望看到：

```txt
Logged in using ChatGPT
```

### 切换 Musicio 到 Codex CLI

编辑 `.env`：

```env
AI_PROVIDER=codex_cli
CODEX_CLI_BIN=codex
AI_TIMEOUT_MS=60000
```

然后重启服务：

```bash
npm start
```

验证：

```bash
curl -s -X POST http://127.0.0.1:3001/api/ai/test \
  -H 'Content-Type: application/json' \
  -d '{"message":"用 Musicio 的口吻生成一句晚上电台播报"}'
```

注意：

- `codex_cli` 是 local-only 实验模式。
- 它会消耗 Codex/账号侧额度或相关 API credit，响应会比 mock 慢。
- 不要把本地服务开放到公网。

## 3. QQ 音乐配置路线

当前 QQ 音乐没有适合个人本地 Node 后端直接使用的通用官方 REST API。腾讯云有 QQ 音乐相关能力，但主要绑定腾讯云 IoT / H5 SDK / AccessToken 场景，不适合直接塞进 Musicio 本地后端。

推荐路线：

```txt
短期：MUSIC_PROVIDER=mock，跑通主链路
中期：实现 server/music/qq.js 本地 adapter
长期：如果 QQ 不稳定，保留本地音乐/NCM/其他 provider fallback
```

### 你需要准备什么

为了做 QQ 本地 adapter，需要你在本机浏览器里登录 QQ 音乐网页版，然后提供本机 cookie 到 `.env`。

步骤：

1. 用浏览器打开 QQ 音乐网页版并登录你的会员账号：

   ```txt
   https://y.qq.com/
   ```

2. 打开开发者工具 Network 面板。

3. 在 QQ 音乐网页里搜索一首歌或打开你的歌单。

4. 找到发往 QQ 音乐域名的请求，例如 `y.qq.com`、`c.y.qq.com`、`u.y.qq.com`。

5. 在请求 headers 里复制 `Cookie` 值。

6. 写入本机 `.env`：

   ```env
   MUSIC_PROVIDER=qq
   QQ_MUSIC_COOKIE=
   QQ_MUSIC_UIN=
   QQ_MUSIC_PROVIDER_MODE=local
   QQ_URL_REFRESH_WINDOW_MS=300000
   QQ_PLAYLIST_FETCH_LIMIT=500
   QQ_PLAYLIST_PAGE_SIZE=100
   QQ_PLAYLIST_PROBE_LIMIT=120
   QQ_PLAYLIST_PROBE_CONCURRENCY=4
   ```

安全要求：

- 不要把 cookie 发到聊天里。
- 不要截图展示 cookie。
- `.env` 已在 `.gitignore`，不要提交。
- 之后接口和日志都不应打印 cookie。

### QQ adapter 验收顺序

等 `server/music/qq.js` 实现后，按这个顺序验：

```txt
1. /api/providers 能看到 QQ provider configured
2. /api/music/test 能搜索普通歌曲
3. /api/music/test 能拿到可播放 URL
4. 验证会员歌曲是否能播放
5. 验证 URL 过期后能刷新
6. 再把 /api/chat 接到 QQ 音乐
```

### QQ 歌单配置

Setup 页面可以粘贴 QQ 音乐歌单链接或纯数字 ID。保存后点击刷新，后端会：

- 拉取歌单明细。
- QQ 歌单会按 100 首分页拉取，默认最多拉取 500 首。
- 过滤缺少歌名、歌手、mid 的异常条目。
- 默认探测前 120 首歌曲直链，避免一次性请求过多触发 QQ 限流。
- 缓存完整歌单元数据到 `cache/playlists/<id>.json`；已探测可播歌曲会优先用于推荐，未探测歌曲会在实际播放前再解析。
- 在 Setup 显示原始数量、缓存数量、检查数量、可播放数量和刷新时间。

命令行诊断：

```bash
curl -s http://127.0.0.1:3001/api/music/playlists

curl -s -X POST http://127.0.0.1:3001/api/music/playlists/refresh \
  -H 'Content-Type: application/json' \
  -d '{"id":"9321715684"}'
```

当前阶段只做配置、健康检查和缓存；把歌单正式接入推荐算法放在下一步。

### QQ 歌词

当前播放歌词：

```bash
curl -s "http://127.0.0.1:3001/api/lyric"
```

指定歌曲歌词：

```bash
curl -s "http://127.0.0.1:3001/api/lyric?q=王菲%20如愿"
```

PWA 播放页的 `LYRICS` 标签会自动加载当前歌曲歌词，并跟随播放进度高亮。

## 4. Weather 配置

Musicio 默认使用 Open-Meteo，不需要 API key：

```env
WEATHER_PROVIDER=open_meteo
WEATHER_CITY=San Francisco
WEATHER_LAT=37.7749
WEATHER_LON=-122.4194
WEATHER_TIMEZONE=America/Los_Angeles
WEATHER_CACHE_TTL_MS=1800000
```

诊断接口：

```bash
curl -s http://127.0.0.1:3001/api/weather
```

天气会自动进入 Context Window，用于 Codex DJ 判断当前环境，不需要前端手动传 `weatherData`。

## 5. Calendar 配置

Calendar 基础版只支持 ICS URL 或本地 `.ics` 文件，不需要 OAuth。默认关闭：

```env
CALENDAR_PROVIDER=none
CALENDAR_ICS_URL=
CALENDAR_ICS_FILE=
CALENDAR_LOOKAHEAD_HOURS=24
CALENDAR_CACHE_TTL_MS=900000
CALENDAR_TIMEZONE=America/Los_Angeles
```

如果你有日历的私密 ICS 订阅地址：

```env
CALENDAR_PROVIDER=ics
CALENDAR_ICS_URL=https://example.com/private/calendar.ics
```

如果你导出了本地 `.ics` 文件：

```env
CALENDAR_PROVIDER=ics
CALENDAR_ICS_FILE=/path/to/calendar.ics
```

诊断接口：

```bash
curl -s http://127.0.0.1:3001/api/calendar
```

配置后，未来 `CALENDAR_LOOKAHEAD_HOURS` 小时内的日程会自动进入 Context Window。未配置时 `/api/calendar` 返回空事件列表，不影响播放和聊天。

## 6. Fish TTS 配置

不配置 Fish 时，Musicio 会跳过 TTS，聊天和音乐仍可用。

配置：

```env
FISH_API_BASE=https://api.fish.audio
FISH_API_KEY=
FISH_TTS_MODEL=s2-pro
FISH_MODEL_ID=
```

`FISH_MODEL_ID` 对应 Fish Audio 的 voice model/reference id；如果使用克隆声音或公开声音库，复制该声音模型的 ID 填入这里。`FISH_TTS_MODEL` 默认用 Fish 当前推荐的 `s2-pro`。

重启后检查：

```bash
curl -s http://127.0.0.1:3001/api/providers
```

TTS 显示 `configured: true` 后，`/api/chat` 会尝试合成播报音频并缓存到 `cache/tts/`。

### 使用 Fish 公开声音

Fish 的 `FISH_TTS_MODEL` 是后端 TTS 模型，默认使用 `s2-pro`。`FISH_MODEL_ID` 是具体声音模型 ID，也就是 TTS 请求里的 `reference_id`。

Musicio 提供本机配置入口：

- `GET /api/voice/models`：搜索 Fish 公开 voice models。
- `POST /api/voice/preview`：用某个 voice model 试听一句。
- `POST /api/voice/config`：把选中的 voice model 写入 `.env` 的 `FISH_MODEL_ID`。
- `GET /api/voice/billing`：检查当前 Fish API credit/package 状态。
- PWA 的“我的 / Fish 语音”面板可以保存 API key、搜索声音、试听和选用。

## 7. Scheduler 节律调度

Scheduler 默认关闭，避免测试阶段后台自动切歌或调用 AI：

```env
SCHEDULER_ENABLED=false
SCHEDULER_TIMEZONE=America/Los_Angeles
QUEUE_LOW_WATER=3
QUEUE_TARGET_SIZE=6
PLAYER_URL_REFRESH_WINDOW_MS=180000
PLAYER_URL_RECOVERY_COOLDOWN_MS=30000
```

本机诊断接口：

```bash
curl -s http://127.0.0.1:3001/api/scheduler/status

curl -s -X POST http://127.0.0.1:3001/api/scheduler/trigger \
  -H 'Content-Type: application/json' \
  -d '{"type":"plan"}'

curl -s -X POST http://127.0.0.1:3001/api/scheduler/trigger \
  -H 'Content-Type: application/json' \
  -d '{"type":"morning"}'

curl -s -X POST http://127.0.0.1:3001/api/scheduler/trigger \
  -H 'Content-Type: application/json' \
  -d '{"type":"hourly"}'
```

`plan` 只生成今日声音规划，不切歌。`morning` 和 `hourly` 会走推荐算法并进入播放队列。

队列策略：

- `/api/next` 消费队列后，如果剩余队列少于 `QUEUE_LOW_WATER`，会自动调用推荐算法补到 `QUEUE_TARGET_SIZE` 附近。
- 队列歌曲真正播放前，如果 URL 已过期或临近过期，会重新解析 QQ 播放链接。
- 前端音频加载失败时调用 `/api/player/failed-next`；后端会先按失败类型尝试刷新当前曲 URL，恢复失败才记录 `feedback=failed` 并切到下一首。

## 8. Diagnostics

诊断接口只允许本机同源访问，用于排查 AI、QQ、推荐、队列、URL 和 Context Window：

```bash
curl -s http://127.0.0.1:3001/api/diagnostics
curl -s "http://127.0.0.1:3001/api/context/debug?input=为什么这首"
```

`/api/context/debug` 默认只返回 prompt 片段摘要和 preview，不返回完整 system prompt。需要完整 prompt 时可加 `raw=true`，仅用于本机调试：

```bash
curl -s "http://127.0.0.1:3001/api/context/debug?input=debug&raw=true"
```

PWA 的 Setup 面板会展示诊断摘要：prompt 大小、队列来源、歌单缓存、feedback 数量、当前播放和 health warnings。

## 9. 本机配置基线

公开仓库建议 demo 配置：

```env
HOST=127.0.0.1
PORT=3001
SCHEDULER_ENABLED=false
SCHEDULER_TIMEZONE=America/Los_Angeles
QUEUE_LOW_WATER=3
QUEUE_TARGET_SIZE=6
PLAYER_URL_REFRESH_WINDOW_MS=180000
PLAYER_URL_RECOVERY_COOLDOWN_MS=30000
WEATHER_PROVIDER=open_meteo
WEATHER_CITY=San Francisco
WEATHER_LAT=37.7749
WEATHER_LON=-122.4194
WEATHER_TIMEZONE=America/Los_Angeles
CALENDAR_PROVIDER=none
CALENDAR_LOOKAHEAD_HOURS=24
CALENDAR_TIMEZONE=America/Los_Angeles

AI_PROVIDER=mock
MUSIC_PROVIDER=mock
```

下一步推荐：

```txt
1. 先稳定 QQ 播放、切歌、推荐队列
2. 再观察 scheduler 手动触发稳定性
3. Fish TTS 暂列 TODO，等主链路稳定后再决定充值或换 TTS provider
```
