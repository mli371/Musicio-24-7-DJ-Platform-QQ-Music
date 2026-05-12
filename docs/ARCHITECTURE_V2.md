# Musicio V2 架构设计

> Codex + QQ Music 版个人本地 AI 电台。本文替代 V1 成为后续开发基线。

## 1. 定位

Musicio 是一个运行在本机的私人 AI 电台。目标不是做一个普通播放器，而是让系统逐步具备三个能力：

```txt
读懂听歌习惯 -> 规划声音 -> 像 DJ 一样播报和切歌
```

V2 的重点是从“能跑 demo”推进到“可长期使用的本地电台系统”：

- 音乐源以 QQ 音乐为主，适配用户已有 QQ 音乐会员。
- AI 大脑以 Codex CLI OAuth bridge 为主，只用于本机个人实验。
- 推荐策略由 QQ 推荐流、用户歌单缓存、本地反馈记忆共同决定。
- PWA 负责播放、控制、队列、设置和状态可视化。
- TTS、天气、日历、音箱投放作为 I/O 能力逐步接入。

## 2. 边界

- 默认只监听 `127.0.0.1`，不做公网服务。
- 不把 Codex Pro/OAuth 包装成对外 API。
- 不读取、不复制、不解析 Codex OAuth token 文件，只调用本机已登录 CLI。
- QQ cookie、uin、会员态只保存在本机 `.env` 或本地配置，不进前端、不进日志、不进 SQLite。
- Fish API key 只保存在本机 `.env`，不写入日志。
- QQ 播放 URL 不作为长期资产持久化，只在播放前解析或短期缓存。

## 3. 四层架构

```txt
第一层 外部上下文
├── USER            user/*.md + user/playlists.json
├── BRAIN           Codex CLI OAuth bridge
├── MUSIC           QQ Music: search / song_url / recommend / playlist / lyric
└── VOICE + I/O     Fish TTS / Weather / Calendar / UPnP / Feishu

第二层 本地大脑
├── router.js       意图分流
├── context.js      prompt/context 组装
├── ai/*            Codex provider / mock provider
├── music/*         QQ provider / mock / ncm fallback
├── playlists.js    QQ 歌单配置、分页拉取、健康检查、元数据缓存
├── recommender.js  QQ 推荐 + 歌单 + 本地记忆的推荐策略
├── player.js       播放队列、直链解析、WS 广播
├── scheduler.js    电台节律调度
├── tts.js          语音合成与缓存
└── state.js        SQLite 状态记忆

第三层 运行时聚合
└── Context Window  每次触发拼 6 块上下文进入 AI 或推荐策略

第四层 交互层
├── pwa/            Radio / Log / Setup / Queue
└── HTTP + WS       REST API + WebSocket event stream
```

## 4. 当前状态总览

| 模块 | 状态 | 当前说明 | 下一步 |
| --- | --- | --- | --- |
| Codex CLI provider | 已完成 | `server/ai/codex-cli.js` 可调用本机 Codex CLI，并解析 JSON 决策。 | 增加更强的错误分类和超时降级。 |
| QQ 搜索 | 已完成 | `searchQQSong()` 已可用。 | 增加搜索质量评分和更细的版本过滤。 |
| QQ 播放 URL | 已完成基础版 | 使用 `mediaMid` 解析并探测直链，内存短 TTL cache，播放前过期重解。 | 后续观察会员/版权失败分类。 |
| QQ 推荐流 | 已完成 | 雷达推荐、猜你喜欢已接入 `recommender.js`。 | 和用户歌单缓存融合。 |
| QQ 歌单 | 已完成基础版 | 已可配置、分页拉取、健康检查、元数据缓存，并接入推荐候选。 | 后续做自动刷新和更细画像。 |
| QQ 歌词 | 已完成基础版 | `getQQLyric()`、`/api/lyric` 和 PWA 歌词视图已接入。 | 后续把歌词片段注入 DJ 串词上下文。 |
| 本地推荐算法 | 已完成基础版 | 可按时段、模式、feedback、QQ 推荐流、歌单缓存打分，并输出来源 reason/trace。 | 加入更完整的长期偏好和负反馈解释。 |
| Context Window | 已完成基础版 | 已拼 persona、user md、环境、recent plays、feedback、歌单画像、nowPlaying、queue、tool results、trace，并提供 `/api/context/debug`。 | 后续压缩上下文长度。 |
| SQLite 状态 | 部分完成 | messages、plays、plan、prefs、feedback 已有。 | 加 tracks、url_cache、playlist_stats 可选表。 |
| Player/Queue | 已完成基础版 | nowPlaying、queue、切歌、队列播放/移除/替换、低水位补队列、URL 过期重解、失败恢复/切歌、WS 广播已可用。 | 继续观察真实 QQ 版权/会员失败样本。 |
| PWA | 部分完成 | Radio/Log/Setup/Queue 已可用，视觉已重构，Setup 已加入诊断摘要。 | 补移动端 QA 和更完整的诊断页。 |
| Fish TTS | 暂缓 | API key、声音搜索、试听、余额检查已做；余额不足暂停。 | 主链路稳定后决定充值 Fish 或换 TTS。 |
| Scheduler | 已完成基础版 | 默认关闭；支持状态查询、手动触发 plan/morning/hourly；自动 cron 由 env 开启。 | 观察稳定后再打开自动调度。 |
| Weather | 已完成基础版 | Open-Meteo provider、`/api/weather`、Context Window 自动注入已接入。 | 后续把天气影响细化到推荐策略。 |
| Calendar | 已完成基础版 | ICS URL / 本地 `.ics` provider、`/api/calendar`、Context Window 自动注入已接入。 | 后续如需双向同步再接 Google Calendar OAuth provider。 |
| UPnP/Naim | TODO | 未接。 | 作为后续客厅音箱输出。 |
| Feishu/Lark | TODO | 未接。 | 作为通知和日程输入输出。 |

## 5. 第一层：外部上下文

### 5.1 USER

当前文件：

```txt
user/taste.md
user/routines.md
user/mood-rules.md
user/playlists.json
cache/playlists/<id>.json
```

职责：

- `taste.md`：长期口味、喜欢/不喜欢的风格。
- `routines.md`：作息、时段偏好。
- `mood-rules.md`：情绪到音乐策略的映射。
- `playlists.json`：用户 QQ 歌单配置。
- `cache/playlists/*.json`：歌单分页拉取后的歌曲元数据缓存，部分曲目带可播探测状态。

V2 需要补：

- 从歌单缓存生成 `playlist_profile`，例如常见歌手、语种、年代、曲风、常见 BPM/时长。
- 把 feedback 聚合成正负偏好，而不是只在推荐时做单曲扣分。

### 5.2 BRAIN

当前实现：

```txt
server/ai/index.js
server/ai/codex-cli.js
server/ai/prompt.js
server/ai/decision.schema.json
server/ai/mock.js
```

职责：

- `ai/index.js` 统一选择 provider。
- `codex-cli.js` spawn 本机 Codex CLI。
- `prompt.js` 构造 prompt、解析和 normalize JSON。
- `mock.js` 作为无模型开发模式。

约束：

- Codex CLI bridge 只用于本机个人实验。
- 后续如果需要稳定后台 AI API，应新增正式 `openai_api` provider，而不是把 CLI 包装成服务。

### 5.3 MUSIC

当前实现：

```txt
server/music/index.js
server/music/qq.js
server/music/mock.js
server/music/ncm.js
server/music/normalize.js
server/playlists.js
```

QQ provider 当前能力：

- 搜索：已可用。
- 播放 URL：已可用，播放前探测真实音频。
- URL cache：已做内存短 TTL cache，不写入 SQLite；队列播放前会按 `expiresAt` 重解临近过期 URL。
- 推荐：QQ 雷达推荐、猜你喜欢已可用。
- 歌单：已可分页拉取、配置、健康检查、缓存元数据和可播探测状态。
- 歌词：已接入 QQ lyric endpoint，返回 LRC 和结构化时间轴。

V2 需要补：

- 把 `getQQLyric(track)` 的关键歌词片段注入 DJ 串词上下文。
- URL TTL cache。
- 歌单缓存进入推荐策略。
- 更完整的异常分类：cookie 失效、会员不可播、版权不可播、接口限流。

### 5.4 VOICE + I/O

当前实现：

```txt
server/tts.js
server/voice/fish.js
server/voice/fish-error.js
```

状态：

- Fish API key 保存、声音搜索、试听、余额检查已实现。
- 当前因 Fish 余额不足，TTS 暂缓。
- Weather 已用 Open-Meteo 接入；Calendar 已用 ICS hook 接入；UPnP/Naim、Feishu/Lark 未接。

V2 判断：

- TTS 不阻塞音乐主链路。
- Weather/Calendar 是提高“电台感”的关键上下文；天气和 ICS 日历已进入 Context Window。
- UPnP/Naim、Feishu/Lark 属于增强输出，不阻塞 V2 核心。

## 6. 第二层：本地大脑

### 6.1 router.js

职责：

- 简单命令直连：暂停、继续、下一首、正在播放。
- 明确点歌：例如 `要周杰伦演唱的`，直接走 QQ 搜索和歌手过滤。
- 推荐意图：日推、猜你喜欢、夜晚慢听、专注、华语经典。
- 音乐搜索意图：搜索候选后交给 AI 或本地补队列。
- 自然语言：走 Codex 决策。

当前状态：已完成基础分流，但还需要持续补中文自然表达。

### 6.2 recommender.js

职责：

- 把输入变成 profile：mode、mood、time slot、是否随机、是否跳过。
- 从 QQ 推荐流和搜索 seeds 收集候选。
- 根据播放历史、feedback、口味关键词、低质量版本规则打分。
- 输出可播放队列。

V2 目标：

```txt
QQ 推荐流 + 用户歌单缓存 + 本地 feedback = Musicio 推荐策略
```

具体要做：

- 随机/日推：QQ 推荐流为主，歌单画像加权。
- 夜晚慢听/专注：优先从歌单缓存找符合模式的种子，再扩展相似歌。
- 点歌后队列：同歌手/同风格补队列。
- 负反馈：减少同歌、同歌手、同模式下相似曲目。

### 6.3 context.js

参考图里的第三层是关键。V2 规定每次需要拼 6 块：

| 片段 | 内容 | 当前状态 |
| --- | --- | --- |
| ① 系统提示词 | `prompts/dj-persona.md` | 已有 |
| ② 用户语料 | `user/taste.md`、`routines.md`、`mood-rules.md` | 已有 |
| ③ 环境注入 | 时间、天气、日历、当前状态 | 部分 |
| ④ 已检索记忆 | 最近播放、feedback、歌单画像 | 部分 |
| ⑤ 用户输入/工具结果 | 当前输入、QQ 搜索结果、推荐候选 | 部分 |
| ⑥ 执行轨迹 | scheduler、webhook、当前队列、上次动作 | 部分 |

当前 `buildContext()` 只覆盖了 persona、user md、时间、可传入天气、今日计划、最近播放、trace。V2 要把它扩展成更明确的数据结构：

```js
buildContext({
  userInput,
  weatherData,
  calendarEvents,
  nowPlaying,
  queue,
  musicResults,
  playlistProfile,
  feedbackSummary,
  trace,
})
```

### 6.4 player.js

职责：

- 接收决策 `play[]`。
- 解析 QQ URL。
- 第一首进入 nowPlaying。
- 其余进入 queue。
- 记录 plays。
- WebSocket 广播 play/queue/scheduled。

当前状态：基础播放链路已完成。

已实现：

- `ingestDecision()` 统一接收 AI/推荐决策。
- `advance()` 消费队列并广播播放事件。
- 队列播放、移除、替换。
- 队列低于 `QUEUE_LOW_WATER` 时由 `/api/next` 自动补到 `QUEUE_TARGET_SIZE` 附近。
- 前端 audio error 会调用 `/api/player/failed-next`，后端记录 `feedback=failed` 并切到下一首。
- URL 临近过期或浏览器报可恢复错误时，`/api/player/failed-next` 会先尝试刷新当前曲 URL；刷新失败才切歌。

V2 需要补：

- 失败原因分类：URL 过期、会员不可播、版权不可播、网络错误。

### 6.5 state.js

当前表：

```txt
messages
plays
plan
prefs
feedback
```

V2 可选新增：

```txt
tracks        歌曲元数据缓存
url_cache     播放 URL 短 TTL 缓存
playlist_stats 歌单画像统计
```

原则：

- 不存 token、cookie、API key。
- 能从 QQ 重新获取的数据不要永久依赖。
- 用 SQLite 存行为记忆和低敏元数据。

### 6.6 scheduler.js

当前状态：

- 代码存在。
- 默认 `SCHEDULER_ENABLED=false`。
- 有 07:00 规划、09:00 早安、每 3 小时检查的雏形。

V2 恢复条件：

- 推荐算法接入歌单缓存。
- Context Window 能包含当前播放、队列和今日计划。
- TTS 决策明确：无 TTS 也能文字播报，有 TTS 则先播语音再播歌。

## 7. 第三层：运行时链路

V2 标准链路：

```txt
触发源
  ├── PWA command
  ├── scheduler
  └── webhook

-> router
  ├── simple command
  ├── specific song request
  ├── recommendation request
  └── natural language

-> tools
  ├── QQ search
  ├── QQ recommend
  ├── playlist cache
  ├── history / feedback
  └── weather / calendar

-> context window

-> AI decision or local recommender decision

-> player
  ├── resolve URL
  ├── nowPlaying
  ├── queue
  └── record state

-> TTS optional

-> WebSocket + HTTP response

-> PWA playback
```

## 8. AI 决策合同

AI provider 必须返回严格 JSON：

```json
{
  "say": "DJ 播报文字，中文口语，60字以内",
  "play": [
    {
      "provider": "qq",
      "id": "歌曲数字 id",
      "mid": "QQ songmid",
      "mediaMid": "QQ media_mid",
      "name": "歌名",
      "artist": "歌手"
    }
  ],
  "reason": "内部选歌理由，不直接播出",
  "segue": "过渡语，可为空"
}
```

约束：

- 没有候选歌曲时，`play` 必须是 `[]`。
- 有候选歌曲时，AI 只能复制候选，不允许编歌名、改 id、改歌手。
- 明确点歌优先由 router 和 QQ 搜索处理，不依赖 AI 猜。
- 本地推荐可以直接生成同样格式的 decision，不必每次调用 AI。

## 9. HTTP 与 WebSocket 合同

当前已实现或部分实现：

```txt
POST /api/chat
GET  /api/now
POST /api/next
POST /api/queue/play
POST /api/queue/remove
POST /api/queue/replace
POST /api/feedback
GET  /api/taste
GET  /api/plan/today
GET  /api/history
GET  /api/providers
GET  /api/weather
GET  /api/calendar
GET  /api/context/debug
GET  /api/diagnostics
POST /api/ai/test
POST /api/music/test
GET  /api/music/recommend/test
POST /api/music/playlist/test
GET  /api/music/playlists
POST /api/music/playlists/config
POST /api/music/playlists/refresh
GET  /api/scheduler/status
POST /api/scheduler/trigger
GET  /api/voice/status
GET  /api/voice/billing
GET  /api/voice/models
POST /api/voice/api-key
POST /api/voice/config
POST /api/voice/preview
WS   /stream
```

V2 可新增：

```txt
GET  /api/music/lyric/:provider/:id
POST /api/playlists/profile/rebuild
```

## 10. 前端职责

PWA 当前视图：

- `Radio`：主播放台、nowPlaying、视觉波形、反馈按钮。
- `Log`：聊天命令和响应。
- `Setup`：provider 状态、诊断摘要、QQ 歌单、Fish TTS、今日计划、历史。
- `Queue`：在 Studio panel 中展示和操作。

V2 需要补：

- 更完整的独立 diagnostics view。
- 歌单画像重建入口。
- 移动端和竖屏桌面的持续 QA。

## 11. V2 开发优先级

### P0：把可用 demo 变成个人电台

1. 歌单缓存接入推荐算法。`已完成基础版`
2. Context Window 补齐 6 块。`已完成基础版`
3. AI DJ 文案去重复，加入当前歌曲、队列和推荐来源。`已完成基础版`

### P1：恢复 24/7 电台能力

4. Scheduler 恢复：日计划、早安、时段过渡。`已完成基础版`
5. 队列低水位自动补歌。`已完成基础版`
6. 播放失败自动记录并换歌。`已完成基础版`
7. QQ URL 过期重解。`已完成基础版`

### P2：补外部 I/O

8. QQ 歌词。`已完成基础版`
9. 天气 provider。`已完成基础版`
10. 日历 hook。`已完成基础版`
11. TTS provider 决策：Fish 充值验证或替换。

### P3：增强输出

12. UPnP/Naim 客厅音箱。
13. Feishu/Lark 通知。
14. 本地音乐 fallback。

## 12. 下一步实施建议

下一次 coding 建议做诊断和可观测性：

```txt
独立 diagnostics view + context raw toggle
```

验收：

- Setup 摘要之外，单独视图能展开完整 context、queue、feedback、playlist profile。
- 默认不暴露敏感配置，仍只允许本机访问。
