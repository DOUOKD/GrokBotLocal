# GrokBot Local

本地运行、Grok Bot 风格的 AI 同事团队。默认三个 Bot：**Claude** 是主 Bot，由 Claude Code CLI 驱动（经 CC Switch / DeepSeek 中转，不走官方登录）；**Antigravity** 负责重活、可调用工具；**Codex** 负责在这台电脑上实际动手。所有对话都在各自的主会话里继续，不会每句话新建会话。

## 默认的三个 Bot

| Bot | 引擎 | 职责 |
|-----|------|------|
| Claude | Claude Code CLI（CC Switch 中转） | 主 Bot：判断需求、拆任务、给结论、验收 |
| Antigravity | Antigravity agent（Gemini，可用工具） | 批量生成/改写、长搜索、需要工具的重活 |
| Codex | Codex CLI | 操控这台电脑：跑命令、改文件、桌面操作 |

## 安装与启动

- 安装包：`dist/GrokBot Local Setup 3.3.9.exe`（NSIS，可选安装目录，自动创建带版本号桌面快捷方式）
- 开发模式：在项目根目录执行 `npm install` 后运行 `npm run dev`
- 校验与测试：`npm run typecheck`、`npm test`、`npm run build`
- 打包发行：`npm run release`（自动打包并同步到发布与更新服务及桌面安装包目录与 `.zip`）
- 新电脑首次上手：安装包不包含 `Claude Code CLI` / `Codex CLI` 二进制，首次打开可通过内置「新手上手指南」一键扫描本机 Agent 或下载 CLI，也可直接在 **⚡ 内置 CC Switch 网关** 中填写自定义 HTTP API（DeepSeek / OpenAI / Anthropic）即刻使用。

### v3.3.9 亮点
- **离线语音输入大幅提速（RTX GPU 加速 + 后台静默预热 + 解码优化）**：
  - [electron/voice_worker.py](electron/voice_worker.py) 启用自适应解码（CUDA GPU 用 `beam_size=5` 兼顾最高准确率与 ~180ms 响应，CPU 自动切 `beam_size=1` 保流畅）并开启 `without_timestamps=True` 与收紧静音垫片；
  - [electron/voice.cjs](electron/voice.cjs) 与 [electron/main.cjs](electron/main.cjs) 新增 `warmupIfDownloaded()` 启动后 3.5 秒静默预热（仅当模型已下载且非预览模式时触发），空闲回收时间延长至 30 分钟；同时完善 `probeStatus()` 的 `cublas64_12.dll` 真实可用性探测，避免误报 GPU 就绪。

### v3.3.8 亮点
- **新增纯离线高精度语音输入（Python `faster-whisper`）**：
  - 新增 [electron/voice.cjs](electron/voice.cjs) 与常驻热启动进程 [electron/voice_worker.py](electron/voice_worker.py)（启动时自动从 `app.asar` 同步脚本至 `userData/voice/`，空闲 10 分钟自动释放显存/内存）：自动优先启用 CUDA GPU 加速，缺少运行库或运行时异常时自动平滑回退 CPU `int8`；支持系统代理下载模型、VAD 静音过滤、幻觉过滤与技术热词 `initial_prompt`。
  - 前端新增 16kHz 单声道 PCM WAV 录音模块 [src/utils/audioCapture.ts](src/utils/audioCapture.ts)（`OfflineAudioContext` 高质量重采样，零外部编解码依赖）、输入框麦克风按钮与 5 柱实时波形条（支持 `Alt+V` 启停、`Esc` 取消、转写后写入输入框供确认）；[electron/main.cjs](electron/main.cjs) 显式放行 `media` 麦克风权限。
  - 设置页新增「语音输入」页签（[src/components/VoiceSettingsTab.tsx](src/components/VoiceSettingsTab.tsx)）：实时探测 Python / `faster-whisper` / CUDA / 模型状态，支持一键安装依赖、下载预热模型、卸载释放显存、切换模型（`tiny`/`base`/`small`/`medium`/`large-v3-turbo`）、语言、设备与热词提示词；新增回归测试 `tests/smoke-voice.cjs`。

### v3.3.7 亮点
- **彻底修复群聊报错归属错位与「Claude / CC Switch」误导提示**：
  - 后端 [electron/collab/runtime.cjs](electron/collab/runtime.cjs)、`chat.cjs`、`mission.cjs` 移除写死的「Claude 主 Bot 额度不足」，新增 `formatBillingMessage(actor)`，按实际触发 402 的成员或子步骤 Bot 精确提示，不再甩锅给 Claude 或群聊本身。
  - 前端 [src/components/Chat.tsx](src/components/Chat.tsx) 修复 `ErrorGroupCard` 与 `buildDisplayEntries`：改用真实发言成员的头像、名字、引擎与诊断文案（非 Claude 成员不再误显示「打开 CC Switch」），按 `(errorCode, senderKey)` 独立分组避免不同成员报错混并，并在群报错卡上直接提供「去管理「成员名」→」按钮；圆桌裁决卡同步显示主持 Bot 名称（`RoundtableCard.tsx`）。
- **群聊右侧详情面板新增「群成员 API / 供应商」直达管理**：在 [src/components/Panels.tsx](src/components/Panels.tsx) 群聊详情页展示每个成员的实际通道/端点、主持与健康状态徽标，支持直接在群内切换成员供应商、一键打开设置或跳转对应成员窗口。新增回归测试 `tests/smoke-error-attribution.cjs`。

### v3.3.6 亮点
- **Antigravity CLI 自动注入 Windows 系统代理**：`agy.exe` 是 Go 程序，不读取 Windows 系统代理（仅识别 `HTTP_PROXY`/`HTTPS_PROXY` 环境变量），在系统代理开启时仍直连 Google 端点导致 `TLS handshake timeout` / `loadCodeAssist: EOF`。`electron/engines/agyCli.cjs` 新增 `systemProxyEnv()`，当父进程未显式配置代理时自动读取注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings` 的 `ProxyEnable`/`ProxyServer`（支持 `host:port` 与分协议格式），在 `spawnAgyStream` 与 `execSimple` 两处启动 `agy.exe` 时注入 `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY`（自动追加 `127.0.0.1,localhost,::1`），已有代理环境变量时尊重用户配置不覆盖；同步补齐 `tests/smoke-agy-cli.cjs` 代理注入用例。

### v3.3.5 亮点
- **对话流精简：移除历史工具调用行，仅保留即时状态**：
  - `ClaudeTimeline` 不再把历史 `tool_use` 批次渲染为常驻「已调用工具 · N 步」折叠行；仅在任务运行中且当前尾部正调用工具时展示一行无框即时状态（`正在调用工具 · 当前步骤`），完成后自动消失（同时合并中间无正文分隔的连续思考段，汇总展示真实思考耗时）。
  - 兼容路径（`dispatch` 与无 `segments` 的消息）同样仅在运行中显示单行「正在执行 · 当前步骤」，完成后自动隐藏「执行轨迹」框，仅保留页脚轻量 `工具 N` 计数徽标；同步修复流式光标圆点在 `<Markdown>` 外层误换行到底部单独成行的问题。

### v3.3.4 亮点
- **Claude 交错思考时间线（`segments`）升级**：重构 `claude.cjs` 与协作层（`runtime`/`invoke`/`chat`/`mission`/`prompts`）流式解析，按真实输出顺序记录并去重合并 `thinking`、文本与 `tool_use` 交错片段，自动剔除空思考块，新增 `tests/smoke-interleaved-thinking.cjs` 专项回归校验。
- **Claude × Linear 统一动效层与顶栏防裁切**：新增 [motion.css](src/motion.css) 作为动效、思考星芒呼吸光晕、微光、时间轴导轨、流式光标与可访问性的统一来源，同步优化 `Chat.tsx`、`TopBar.tsx`、`styles.css`、`main.tsx` 与 `types.ts`，消除顶栏裁切并适配浅/深色与 Ivory/iOS 主题配色。

### v3.3.3 亮点
- **彻底修复发消息/流式输出时聊天列表上下闪烁抖动**：
  - 将 `ResizeObserver` 严格限定在重开应用/切换线程的最初钉底窗口内，绝不与流式 `chaseBottom()` 抢写 `scrollTop`；
  - 在 [styles.css](src/styles.css) 为 `.messages` 关闭 Chromium 滚动锚点（`overflow-anchor: none`），消除流式长高时浏览器回拽导致的闪烁；
  - `onScroll` 仅在值真实变化时触发 React 状态更新，且仅在用户真实上滑时解除贴底，避免流式输出期间频繁重渲染。

### v3.3.2 亮点
- **修复重开应用与切换对话时消息列表未自动滚动到最底部（最后一次对话）的问题**：
  - 在 [Chat.tsx](src/components/Chat.tsx) 新增 `pendingInitialPinRef`、`pinToBottomBurst` 与 `programmaticScrollUntilRef` 保护窗口，解决首次挂载 `messages` 异步载入以及 `DirectionalStage` 动画切帧时 `onScroll` 误将 `nearBottomRef` 置为 `false` 导致卡在顶部/半途的根因；
  - 配合 `ResizeObserver` 在列表初次布局撑高期间自动贴牢底部，并在用户主动上滑滚轮、拖动原生滚动条或时间轴滑块时立即解除保护，绝不抢滚动条。

### v3.3.1 亮点
- **协作连续性修复（消除 5 处“主 Bot 提前停住 / 中途跑断”断点）**：
  - **主 Bot 汇总保留上下文与核验工具**：单聊汇总不再清空 `claudeSessionId` 或禁用工具，支持主 Bot 核验副 Bot 产出并持续推进多阶段项目（默认上限 `collabMaxRounds: 4`）；汇总临时异常自动重试 1 次。
  - **群聊多跳接力与续派闭环**：打开群聊 `allowRepair`（`@全体` 异常时开放），`mission.cjs` 递归解析 `<handoff>` 并通过 `visitedHandoffs` 防成环，彻底解决 `A → B → C` 接力在 B 处断开的问题。
  - **取消默认 4 分钟硬总预算 + 父子联动取消**：`engineTimeoutMs === 0` 时不再强行 240 秒收口；取消父任务会联动 `abort` 所有运行中的子步骤。
  - **任务书契约永不截断**：重构 `buildWorkerBrief` 字符预算顺序，先保留 `【你的任务】`、`【验收标准】`、`【回报契约】`，再压缩总目标/上游摘要/黑板内容。
  - **高风险审批续跑**：审批子任务携带 `continuation` 剩余步骤，批准执行完后主 Bot 可自动验收并续跑后续计划。
- **Claude 流式提速与思考体验升级**：
  - **常驻暖进程池（`--input-format stream-json`）**：真实 Claude CLI 单聊可写会话按线程复用常驻子进程（空闲 5 分钟自动回收，支持异常/旧 CLI 平滑回退单次 `spawn`），实测续轮 INIT 从 `3050ms` 降至 `217ms`（总响应从 `4980ms` 降至 `1445ms`）。
  - **流式 `<plan>` 提前发车 + 前端折叠协议 JSON**：主 Bot 流式吐完 `</plan>` 立即后台启动副 Bot，不等主 Bot 进程退出；前端流式阶段折叠原始 `<plan>` / `<result>` / `<peer>` 标签。
  - **开启提示词快照缓存 & 思考流修复**：移除 `--system-prompt-snapshot off`；修复新一轮思考被旧 `liveLine` 覆盖的问题，流式 `thinking` 上限放宽至 `6000` 字。
  - 新增专项回归测试 `tests/smoke-collab-continuity.cjs`。

### v3.3.0 亮点
- **协作内核 v4「Mission Engine」全量后端重写**：
  - 将原 4822 行的 `electron/tasks.cjs` 全面拆解为单向无环的 10 个独立模块（`electron/collab/{runtime,protocol,prompts,invoke,dag,mission,chat,group,roundtable,control}.cjs`），`tasks.cjs` 精简为 54 行兼容门面；统一消除 9 处重复引擎调用分支与 8 处任务生命周期样板。
  - **统一 `<plan>` 协作协议与 `<result>` 回报契约**（完全兼容旧 `<dispatch>` / `<handoff>` / `<discuss>`）：支持事件驱动 DAG 并行调度、按引擎并发信号量（`antigravity:2`、`codex:2`、`claude:3`、`custom:3`）与总并发上限（`collabMaxParallel` 默认 4）。
  - **精简任务书、快车道与按需汇总**：Worker 仅接收总目标、自身任务与验收标准、上游 `result` 摘要与黑板留话（≤3500 字）；单聊 `/codex`、`@codex`、`/antigravity`、`/research`、`@Bot名` 走零规划调用快车道直达 Mission；单步成功或全部 `direct:true` 自动跳过二次汇总。
  - **确定性改派与群聊并行升级**：步骤失败（排除取消、402 欠费与待审批）时按能力链经探活自动改派重试 1 次，不额外消耗规划 LLM；群聊 `@全体` 默认切换为 `'parallel'` 独立多路作答 + 主持人统一交叉对比汇总，主持人 `<plan>` 与 `<handoff>` 全面支持并行执行；除 Codex 外全部主 Bot 引擎均开放 `<plan>` 调度能力。
  - 新增 `tests/smoke-collab-v4.cjs` 专项回归校验。

### v3.2.8 亮点
- **模型与档位彻底分离，每个模型标配独立档位胶囊按钮**：
  - 将 Antigravity `agy.exe models` 原本按 `模型 × 档位` 平铺的 23 个带后缀选项，自动折叠聚合为 **7 个纯粹基础模型**（`Gemini Hydrogen`、`Gemini Helium`、`Gemini Neon`、`Gemini Carbon`、`Claude Opus 5.5`、`Claude Sonnet 5.5`、`Orchestrator`），一屏完整展示所有可用模型。
  - **双入口独立档位胶囊**：
    - 模型选择弹窗内，**每一行模型右侧直接附带紧凑档位胶囊条**（如 `[Low | Med | High | XHigh]` 或 `Orchestrator` 专属 `[Carbon | Neon]`），点一下即可一步完成「选模型 + 定档位」；
    - 聊天输入框底部右侧**全面解锁「档位胶囊」**，会根据所选基础模型自适应列出该模型真实支持的档位，不再锁死；群聊成员模型矩阵与右侧详情面板同步提供每成员独立的档位胶囊条，彻底解决多模型/多档位格式对齐与超出钳制问题。

### v3.2.7 亮点
- **全引擎单聊与群聊「模型切换」系统上线**：
  - 新增统一模型目录与解析中心 [electron/modelCatalog.cjs](electron/modelCatalog.cjs)：支持为 **Claude**（CC Switch 别名 / 供应商 / `/v1/models`）、**Antigravity**（实时解析 `agy.exe models` 并按 Hydrogen / Helium / Neon / Carbon / Orchestrator / Claude 5.5 分组置顶）、**Codex**（读取 `~/.codex/config.toml`、`cc-switch-model-catalog.json` 与供应商）以及 **自定义 HTTP / 本地 Ollama / CLI 引擎** 拉取并切换真实可用模型，同时支持手动输入任意自定义模型 ID。
  - **单聊与项目级覆盖**：所有单聊 Bot 底部均提供独立的「模型」+「思考」双胶囊，支持「Bot 全局默认」与「仅当前项目标签页生效」切换，右侧详情面板同步提供配置卡；同时修复 Codex `.cmd` 在 Windows 下缺少 `cmd.exe` 包裹导致 `spawn EINVAL` 的潜在兼容问题，并打通 `codex`、`claude`、`custom`、`antigravity` 全引擎 `bot.model` 透传。
  - **群聊「成员模型矩阵 + 一键情景档位 + `@` 联动预览」**：解决群内异构成员无法共用单个模型的核心难题——群聊底部智能胶囊实时根据输入中的 `@成员` / `@全体` / 默认主持预览即将回复的成员及模型；点击弹出成员模型矩阵，支持 **各跟默认 / 极速省流 / 均衡主力 / 最强深度** 一键切换、逐成员独立改模型与思考深度、一键还原默认或「📌 设为全局默认」，且默认本群独立生效、绝不污染单聊；后端统一打通 `@成员`、`@全体`、群主持、`<handoff>` 接力、多 Bot 总结与 `/discuss` 圆桌会议全部 6 条执行链路。
  - 新增 `tests/smoke-model-switcher.cjs` 专项回归校验。

### v3.2.6 亮点
- **Antigravity 执行底层全面切换为官方 `agy.exe` 命令行引擎（保留 GrokBot 完整图形界面与桌面 Hub 兼容选项）**：
  - 新增 [electron/engines/agyCli.cjs](electron/engines/agyCli.cjs)，默认通过官方 `agy.exe`（`-p` + `--output-format stream-json` + `--conversation`）直通运行，会话数据独立保存在 `~/.gemini/antigravity-cli/`，不再依赖桌面版 Antigravity 启动，也彻底消除对桌面版反重力侧边栏的污染。
  - 实时解析 NDJSON 流式输出（文本增量、深度思考、工具调用步数与精确 Token 用量），全面支持 GrokBot 自主权限档位（`plan` 只读 / `auto` 执行）、按 `threadId` 隔离默认工作沙箱目录、`agy conversations clean --yes` 随项目删除自动回收、以及基于 `agy usage` 的账号剩余配额实时探测。
  - 在设置页「执行引擎」新增「运行底层（`agy CLI` / 桌面 Hub 兼容）」与 `agy.exe` 自定义路径配置；新增 `tests/smoke-agy-cli.cjs` 专项回归校验。

### v3.2.5 亮点
- **全面堵住后端多项目串线漏洞（保留显式全局规则，彻底隔离对话、派活与项目记忆）**：
  - **严格线程级项目记忆（`store.cjs`）**：`filterMemoryItemsForContext` 对带 `threadId` 的项目记忆强制校验 `item.threadId === curThread`，彻底杜绝同工作目录或默认工作区下项目 A 的 `/remember-project`、`/compact` 摘要或早期目录记忆泄漏到新建项目 B；非主线程聊天触发的“记住……”默认归入该项目 `threadId` 作用域，删除项目线程时连带清理该线程全部项目记忆，同时显式保存的 `global` 全局规则继续跨项目保留。
  - **派活与圆桌全链路按项目分轨（`tasks.cjs`）**：废除 `lastDispatchWorkdir` 全局回退与 `store.listMessages(target.id)` 跨项目历史读取，派活镜像打上 `dispatchSourceThreadId` 仅对来源项目线程可见；`dispatchSessions` 与圆桌 `consultSessions` 下沉存储到每个发起方 `thread` 名下，并修正 `executeRoundtableFlow` 多处直接查 `mainBot.id` 的串线缺陷，防止项目 A 运行中切换项目 B 时并发写回串写状态。
  - **Claude Code CLI 底层物理沙箱与自动记忆屏蔽（`claude.cjs`）**：在 `.grokbot-guard.json` 中显式禁用 `autoMemoryEnabled: false`，为未指定独立文件夹的项目按 `threadId` 分配隔离沙箱目录 `claude-workspace/threads/<threadId>`（删项目时自动清理），并为圆桌与群聊一次性席位启用 `--no-session-persistence`。
  - 新增 `tests/smoke-strict-isolation.cjs` 专项回归校验。

### v3.2.4 亮点
- **Antigravity 项目「一项目 ↔ 一对话」全生命周期同步与彻底隔离**：
  - 修复 `antigravity.cjs` 中 `pollConversationResult` 遗漏 `projectId` 传参导致新建对话首轮报 `projectId is not defined` 无法写回 `conversationId` 的问题。
  - 新增 `electron/antigravitySync.cjs` 同步模块与 `ConversationService`（`CreateConversation` / `UpdateConversation` / `DeleteConversation`）对接：使用 Antigravity 引擎的 Bot（含带 Antigravity 成员的协作群）在 GrokBot 新建项目标签页或执行 `/new` 时，立即在反重力「GrokBot 专属」项目下创建唯一 1 个对应对话并绑定；重命名或删除项目/Bot 时同步改名或删除反重力对应对话；派单到 Antigravity 时亦按项目线程复用与追踪清理，杜绝每次派活制造多余对话。
  - 内置跨软件重启与离线补偿队列（`agSync` 持久化落盘至 `grokbot.json`），即使 Antigravity 暂未运行，本地建删项目不阻塞，待 Antigravity 启动后自动补建、补改名与补删；全路径基于系统用户目录与活跃 Hub 进程动态解析，兼容多机环境。

### v3.2.3 亮点
- **为 GrokBot 自动创建独立的「GrokBot 专属」Antigravity 项目栏**：
  - 在 `~/.gemini/config/projects/` 自动注册「GrokBot 专属」项目（挂载独立工作目录 `antigravity-workspace`），不再默认落入用户日常使用的项目栏（如 `Antigravity工作文件`），实现 Antigravity 侧边栏分栏级物理隔离。

### v3.2.2 亮点
- **彻底修复 Antigravity Bot 对话隔离与冲突**：
  - 移除 `antigravity.cjs` 中通过扫描 `~/.gemini/antigravity/conversations` 劫持用户正在使用的 IDE 对话的 `pickProjectConversation` 逻辑；无专属会话时一律创建 `[GrokBot]` 独立会话。
  - `runAntigravityDispatch` 自动派活启用 `isolate: true` 强制每次派活独立会话，不再覆盖写回单聊 `target.conversationId`，并增加按 `conversationId` 粒度的 `withConversationLock` 互斥队列，彻底消除单聊、派活、多路并行及 Antigravity IDE 之间的对话冲突。

### v3.2.1 亮点
- **彻底修复派活后主 Bot 收不到回复导致流程中断的问题**：
  - 将主对话派活、圆桌派活、审批通过派活后的汇总 `runChat` 由 fire-and-forget + `.catch(() => {})` 吞错改为 `await` 顺序保护，确保在主 Bot 队列锁内完成汇总，杜绝与新消息并发 `--resume` 撞锁。
  - 增加汇总异常兜底直出卡片（一旦主 Bot 汇总调用报错，自动把子 Bot 回报与黑板摘要直接呈现给用户，不再静默中断），并将汇总 `report` 控制在 `5000` 字符以内防止超长参数失败。
  - 解除仅 `claude` 引擎可触发派活回调的硬限制，使 `custom:*`（如 DeepSeek Harness）主 Bot 同样稳定接收子 Bot 回报。

### v3.2.0 亮点
- **多 Bot 协作全面升级为「事件驱动 DAG 并行发车 + 共享黑板 + Bot 间直接留话」**：
  - 在 `electron/tasks.cjs` 实现 `runDagPool` 事件驱动并发池（最多 6 节点 DAG、4 路并发、支持总时间预算保护），谁先完成立刻解锁下游依赖节点，告别波次阻塞与逐个串行等待。
  - 新增 `electron/blackboard.cjs` 共享黑板与消息总线：子 Bot 结论与写入分区（`scope`）自动汇总到任务黑板，原始长日志单独归档不塞爆主对话，支持 `<peer to="同事名">...</peer>` 同事间直达留话与 `role`（`scout` / `builder` / `reviewer` / `tester`）双检闭环。

### v3.1.5 亮点
- **长对话左侧时间轴导轨（ChatTimelineScrubber）丝滑度与精准跳转重构**：
  - 缓存 `[data-tl-key]` DOM 节点并用 `O(log N)` 二分查找替代每帧 44 次全量 DOM 查询，同时在 `onPointerMove` 零 React 重渲染更新 Hover Card 坐标，并对长对话消息启用 `content-visibility: auto`，彻底消除长对话卡顿。
  - 改用 `getBoundingClientRect()` 精确计算目标偏移、最多 14 帧轮询等待折叠历史挂载、跳转期间临时禁用 `overflow-anchor` 并通知 `Chat.tsx` 停止自动置底追踪，解决长对话点击跳转滑不到目标位置或被拉回底部的问题。

### v3.1.4 亮点
- **修复侧栏右键菜单坐标偏移导致无法点击删除的问题**：将 `Sidebar.tsx` 右键菜单通过 `createPortal` 挂载至 `document.body` 并把视口固定定位坐标放在 `FluidPresence` 锚点外层，彻底消除 `.nm-presence` 变换包含块导致右键菜单掉出屏幕外的问题。

### v3.1.3 亮点
- **彻底根除 Windows 本地模型推理时控制台黑框闪现**：在 `localModels.cjs` 启动 Ollama 时，默认端口优先拉起官方 GUI 托盘版 `ollama app.exe`，自定义端口严格使用 `detached: false` + `windowsHide: true`（`CREATE_NO_WINDOW`），防止 `ollama serve` 拉起 `ollama runner` 子进程时反复弹出控制台窗口。

### v3.1.2 亮点
- **胶囊滑块圆弧贴合重构**：修复 `SpringTabs` 对 `1px` 滑块使用 `scaleX` 导致的胶囊边缘方角问题，改用真实宽度驱动，完美贴合全圆角胶囊弧度。
- **用户气泡横排排版修复**：修复 `.user-msg-wrap > .bubble-user` 嵌套 `max-width: 78%` 导致的短文本（如两字消息）竖排折行问题。
- **Windows 本地模型静默无窗启动**：修复 `ollama serve` 使用 `detached: true` 在 Windows 闪现控制台黑框的问题，改用 `Start-Process -WindowStyle Hidden` 实现零黑框后台拉起。

### v3.1.1 亮点
- **本地模型管理工作台全面语义令牌化配色重构**：参考 Antigravity 克制高对比度层级，彻底移除未定义变量回退导致的暗黑模式白底白字拼贴，100% 统一使用 `design-system.css` 语义令牌，完美适配 `bento` / `soot` / `ivory` / `ios` / `ios-dark` 全套皮肤。

### v3.1.0 亮点
- **本地模型管理工作台（Ollama / LM Studio / vLLM）**：新增完整 Bento 风格与 NotionMotion 物理交互的本地大模型管理工作台，支持本机推理服务状态与端口探测、一键启动/重启 Ollama、已安装与显存驻留模型（`/api/tags` + `/api/ps`）资产管理、预热加载与卸载释放显存、流式进度条可视化模型拉取（支持随时取消）、实机对话测速（TTFT 首字延迟与 tokens/s）、`num_ctx` / `temperature` / `systemPrompt` 参数预设同步以及一键新建/绑定单聊 Bot 开聊。
- **首页「多引擎细线路由」真实动态驱动**：彻底移除旧版 3 节点静态硬编码，实时汇总 `claude` / `codex` / `antigravity` / `custom:*`（含 Ollama 本地模型）的真实探测可用性与任务派单占比，动态绘制 2~5+ 自适应 SVG 贝塞尔脉冲拓扑连线并高亮当前活跃路由与本地离线状态。

### v3.0.0 亮点
- **全面重构桌面端物理交互体系 + 左侧时间轴滑轨（ChatTimelineScrubber）**：对话流左侧新增 Antigravity 同款极简点阵/纵向胶囊时间轴导轨，实时标注当前阅读锚点并支持高斯让位放大、Hover Card 浮窗预览、按住跟手 Scrubbing 拖拽穿梭与搜索命中高亮。
- **跨栏与多页全链路联动**：新增 `attachSmoothWheel` 自适应刷新率鼠标阻尼滚轮、可平滑折叠并支持拖拽调序的侧边栏（`Ctrl+B`）、支持 `ew-resize` 自由拖拽调宽且主区协同让位的右侧抽屉、方向感知 `DirectionalStage`（项目标签页 / 抽屉 4 Tab / 设置 / 网关 / TriBody 工作台 5 视图）、CSS Grid 平滑折叠（思考/轨迹/资料库/例程）、`BentoTooltipHost` + `BentoToastHost` 堆叠反馈、`BentoSkeleton` 微光骨架屏、`AnimatedNumber`、柱状图跟随 Tooltip、`LoadingButton`、文件拖入幽灵蒙层与全站焦点环，彻底根除历史旧动画冲突与弹窗半透问题。

### v2.9.1 亮点
- **分层记忆长列表防挤压与滚动零重影修复**：为 `SwipeDismissItem` 补充 `flex-shrink: 0` 与仅在真实左滑拖拽时显现并适配暗色主题的滑删底衬（消除闲置态 `#fee2e2` 边角透白及长列表被压扁堆叠、滚动白色重影的问题）；同步优化详情抽屉 `will-change` 层合成范围、`.routine-list` 间距以及 `.mem-add-row` 控件布局。
- **快捷指令台 3D 轮播丝滑物理重构**：重写 `CoverflowCarousel` 连续位置/释放速度物理惯性追踪、5px 拖拽门限与触控板/滚轮支持；采用不透明实体分层景深与居中聚焦扇形散开，仅中心卡高亮展示发送提示与上一张/下一张微控按钮，彻底消除半透明卡片叠影与跟手跳跃感。

### v2.9.0 亮点
- **全软件旗舰 Bento UI 重构**：将极简高精度 Bento 卡片语言统一贯彻至全应用每一处表面——右侧四大抽屉（详情/资料库/用量/电脑）全面卡片化重构，用量面板新增 7 日请求节律柱状图与分 Bot / 厂商横向占比条，电脑面板接入 Git 遥测与实时探针；全面升级设置中心、内置网关、命令行面板与 TriBody 3D 工作台。
- **炭黑极简与 Bento 浅色视觉统一**：重塑炭黑主题（`soot`）为深邃黑曜石（`#0b0c0e`）+ 精密钴蓝（`#2563eb`）+ 翡翠在线绿（`#10b981`），彻底清除旧版荧光青柠/橄榄绿残留并修复暗色原生下拉框对比度与底栏工具弹出菜单折叠布局问题。

### v2.8.0 亮点
- **单 Bot 多项目独立标签页（Scheme C）**：顶栏下方新增极简物理弹簧滑动标签栏（支持单聊与群聊），点击 `+ 新项目` 或输入 `/new [项目名]` 即可在同一 Bot 内开启纯净空白上下文；切换工作目录且当前已有对话时自动弹窗询问是否新建隔离标签页；双击标签即可重命名。每个标签页独立维护聊天记录、草稿、Claude/Antigravity/Codex Session 与工作区路径，互不串线。
- **分层长期记忆与作用域隔离（Scheme B）**：记忆条目新增 `global`（跨项目通用）与 `project`（绑定项目目录或当前标签页）双作用域。系统提示词自动按当前项目上下文过滤注入，旧项目专属规则与 `/compact` 压缩摘要绝不污染新项目；详情面板支持 `[全部 | 全局 | 本项目]` 作用域筛选与切换，支持 `/remember-project` 快捷写入当前项目记忆。
- **子 Bot 派活上下文净化**：主 Bot 派活给 Codex / Antigravity 时检测 `lastDispatchWorkdir`，切换新项目目录自动重置目标执行器会话并跳过过期跨项目历史注入，消除隐形历史污染。

### v2.7.0 亮点
- **原生融合标题栏 + 全应用绝对静音**：Windows/macOS 隐藏传统标题框并把最小化/最大化/关闭按钮无缝融入 `48px` 极简顶栏；首帧就绪平滑淡入显示；系统通知默认 `silent: true` 且全面用无声 `SilentDialogHost` 替换原生 `window.alert/confirm/prompt`。
- **源锚点 FLIP 模态框 & 跟手拖拽抽屉**：新增 `FluidModal`（从点击按钮几何展开、关闭原路缩回）、`FluidDrawer`（支持左边缘跟手右拖关闭）、`FluidPresence`（全应用进退场零瞬切）以及 `CommandPalette / 设置 / 网关` 滑轨追踪。
- **ViewTransition 径向换肤 + 流式物理跟滚**：换肤支持以点击点为圆心的全屏径向扩散；AI 回复流式输出使用 `createSpringScroller` 物理阻尼追随底部；切 Bot 支持方向感知过渡且后台最小化自动节能暂停装饰动画。

### v2.6.0 亮点
- **全架构极简 Bento 排版重构**：新增全局 `48px` 极简顶栏（实时引擎在线状态、4 主题胶囊快切、`Ctrl+K` 全局检索、Spring 面板导航与工作台/设置入口），侧边栏瘦身为紧凑 `240px` 极简列表并内置物理滑动高亮轨道。
- **自适应高刷物理弹簧动效系统**：升级 `NotionMotion` 为自适应刷新率（60–360Hz）半隐式欧拉物理弹簧求解器（支持随时打断并保留速度惯性），覆盖侧栏共享轨道、连续高斯让位滑轨、3D 扇形唱片轮播、真实 FLIP 共享弹窗、磁吸镜面高光卡片、速度拉伸 Tab 与 SVG 光流拓扑。
- **真实本地遥测直连首页**：黄金分割双栏 Bento 首页直接接入真实 `usage:summary`、`ledger:summary` 与 `app:quotaAG` 额度/响应指标，移除无意义的静态占位数据。

### v2.5.0 亮点
- **Bento 极简浅色界面（Light Mode）**：全面升级全应用卡片、边栏、工作台与设置中心，内置高对比度交互主页、悬停让位卡片、3D 扇形轮播、磁吸倾斜、弹簧 Tab 与掌上快捷发送 Demo。
- **最高屏幕刷新率适配**：自动同步显示器最高刷新率（60–360Hz）与 GPU 合成渲染。
- **动态 N 星体 3D 星盘 + 8 种星球材质 + 10 大 Agent 模板**：新增任意数量 Agent 自动分配 3D 轨道，新建 Bot 支持 10 套主流引擎预设与星球材质自选。

首次启动会自动创建一个名为 **Claude** 的主 Bot。左边栏点「新建 Bot」可以加同事，每个 Bot 有独立记忆和运行记录。

## 能做什么

- **聊天**：每个 Bot 有名字、岗位和长期记忆；对它说「记住：……」会自动写入记忆，之后每次对话都会带上。
- **像 Claude 一样思考**：需求不清楚时先弹出**选择卡**——2-4 个具体选项、推荐项排第一并带说明，也可以点「其他…」自己补充；选定后自动作为你的选择继续对话。平时遵循：先给结论再给理由、能代劳就代劳、一次只问一个关键问题、交付前自查、重活和操控电脑按分工派出。
- **本机操作**：任务涉及打开/点击/安装/整理文件等操作时，会先弹出**审批卡**；批准后交给 Codex 在这台电脑上执行，结果显示在对话和「电脑」面板。
- **定时例程**：在「详情 → 例程」里创建，支持每小时、每 N 分钟、每天、工作日、每周；软件在后台运行时按点执行（需要本机操作时仍会先申请批准）。
- **电脑面板**：实时查看本机截图，Codex 执行任务时显示实时输出。
- **资料库**：查看已完成任务的结果，一键打开本地数据目录。
- **模型自动回退**：设置 → 执行引擎 里按优先级排列 Antigravity 模型；某个模型额度用完、超时或不可用时，自动切到下一个，对话不中断。已实测：Claude 模型触发 5 小时第三方额度上限（HTTP 429）时，会在 3 秒内切到 Gemini 并正常回答。
- **内置记忆**：主 Bot 预置高信噪比结构化长期记忆（核心规则 + 本机与项目事实，告别膨胀噪声），可在本地资料库或数据目录按需查阅与维护。
- **单会话复用**：每个 Bot 只保留一个主会话。Claude Bot 用 CLI 的 session id（`--resume`）续聊，Antigravity Bot 复用同一个会话；实测两轮对话后会话数量不变。
- **自定义引擎**：在「设置 → 执行引擎 → 自定义引擎」里接入任意本地 CLI 工具（.exe/.cmd/.bat，支持 `{{prompt}}`/`{{workdir}}` 参数模板）或兼容 OpenAI / Anthropic 的 HTTP 接口，然后像原生引擎一样用来新建 Bot、单聊、拉群、@点名和参加圆桌。
- **供应商与容灾（1.0.0）**：设置 → 供应商 统一管理 Claude / Codex / OpenAI / Anthropic 端点；密钥用 Windows DPAPI 加密保存在 `secrets.json`，`grokbot.json` 只存引用。同类型供应商按优先级故障转移，连续失败 4 次熔断 60 秒；401/402/403 永不重试、永不切换。Bot 详情里可直接绑定供应商。
- **原生用量账本（1.0.0）**：每次请求记录 tokens、估算成本、延迟与状态，按供应商 / 模型 / 日期聚合；单聊、群聊、圆桌、派活统一记账，原 CC Switch 聚合卡片继续保留。

## 执行引擎

| 引擎 | 用途 | 说明 |
|------|------|------|
| Claude Bot | 思考 + 原生工具直接执行 | Claude Code CLI（自动探测本机路径或设置内自定义），经 CC Switch 或兼容 Anthropic 端点调用；原生直通模式下可直接读写文件、跑命令、搜索 |
| Antigravity Bot | 重活、工具执行 | Antigravity agent（默认 `agy.exe` CLI，Gemini 模型），允许读写文件/跑命令 |
| 自定义引擎 | 本地 CLI / HTTP 接口 | 用户自建：CLI（本地命令，支持 `{{prompt}}`/`{{workdir}}` 参数模板）或 HTTP（OpenAI / Anthropic 兼容 chat completions），作为任意 Bot 的执行引擎 |
| Codex Bot | 操控电脑 | Codex CLI（自动探测本机路径或设置内自定义），默认支持沙箱与本机操作 |

Claude 主 Bot 需要本机已安装 Claude Code CLI，并在「设置 → 执行引擎 → Claude 主 Bot」里填好 Base URL 和 Auth Token（默认已填好 CC Switch 的 DeepSeek 端点）。Antigravity Bot 仍使用 Gemini；某个模型额度用完或超时会自动切下一个。

**一个 Bot 一个主会话**：Claude Bot 用 CLI 的 session id 续聊（`--resume`），Antigravity Bot 复用同一个 Antigravity 会话；实测多轮对话不会新增会话。

## 数据与隐私

所有 Bot、消息、记忆、例程和任务记录都保存在本机：

```
%APPDATA%\grokbot-local\data\grokbot.json
%APPDATA%\grokbot-local\secrets.json   # DPAPI 加密的密钥仓
%APPDATA%\grokbot-local\usage\          # 原生用量明细与汇总
```

不上传云端。删除 Bot 会永久删除它的对话、记忆和例程。`secrets.json` 里的密钥只能由当前 Windows 用户解密，不要把该文件复制到其他机器。

## 快捷操作

- `Ctrl + N`：新建 Bot；`Ctrl + 1~9`：快速切换对应 Bot；`Ctrl + K`：搜索当前对话；`Esc`：停止运行中任务；空输入框按 `↑`：调出上一条发送内容
- `Enter`：发送；`Shift + Enter`：换行
- 输入框 `/` 快捷技能：`/discuss`（唤起圆桌配置条）、`/codex`（指定本机操作）、`/antigravity`（指定调研/重活）、`/remember`（写入长期记忆）、`/clear`（重置引擎会话上下文，保留历史消息）
- 输入框「圆桌」按钮：一键勾选参会成员（支持自定义新建 Bot，最多 3 人）、选择会议模式（挑刺评审 / 路线比选 / 交叉辩论）与轮次（1-2 轮），回车零等待直接并行开会
- 输入框 `@` 提及成员、`＋` 或直接拖拽添加本地文件附件（草稿与待发附件按 Bot 独立保存）
- 聊天标题右侧：对话搜索、详情 / 资料库 / 电脑 三个面板
- 设置：左下角「设置」，可切主题（浅色/深色/跟随系统）、模型优先级、Codex 路径、自动批准、自动派活、圆桌讨论开关

## 当前版本：v3.3.9

最新特性与修复见文档顶部的 `### v3.3.9 亮点` 至 `### v3.2.0 亮点`。以下保留历史里程碑记录：

1.0.0。**供应商与容灾 + 原生用量账本**——统一管理 Claude/Codex/HTTP 供应商，密钥 DPAPI 加密；故障转移、熔断、401/402/403 不切换；单聊/群聊/圆桌统一记账，按供应商与模型看成本。

0.7.7。**交互选择卡（`<choices>`）全面回归并支持「方案对比正文 + 一键点选卡片」**。

0.7.7 交互选择卡增强：
- **恢复高频交互选择卡**：在系统提示词中将 `<choices>` 交互协议优先级置于纯文本提问之上——遇到 2~4 个方案对比、确认执行路线或关键分叉时自动附带可点击选择卡（推荐项排第一并标「（推荐）」），告别只给文字让用户打字选 1/2。
- **保留方案对比正文 + 容错与群聊支持**：前端 `ChoicesCard` 上方完整渲染对比正文与群成员头像；`parseChoices` 自动修复未转义 Windows 路径与换行，单聊与群聊均可直接输出选择卡。

0.7.6 主 Bot 极速响应与实时可视升级：
- **工作区上下文瘦身（直砍 ~10k+ 无效输入）**：将原 `data/claude-workspace/CLAUDE.md`（24KB 过时 v0.4.2 交接文档）归档为 `data/legacy-claude-042.md` 并精简为 340B 指引，消除每轮自动注入巨量过期上下文引起的推理迟缓。
- **`--effort low` + 流式思考实时上屏 + 轨迹直显**：Claude CLI 默认启用 `--effort low` 加速思考；前端新增实时 `.thinking-stream-box` 展示实时思考摘录，状态行明确显示「正在执行工具（第 N 步）」，并在运行期间自动展开最近 3 步执行轨迹（完成后自动折叠）。
- **少轮次合并命令 + 禁读大图铁律**：约束主 Bot 常规只读排查控制在 5 步以内、严禁直接读取百 KB 级 PNG/JPG 截图卡死文本接口。

0.7.5 Bot 间派活透明化：
- **主 Bot 窗口双头像协作对话流**：派活卡片升级为 `Claude → Antigravity / Codex` 双人对话流，分两段清晰展示「主 Bot 派发指令」与「目标 Bot 真实头像回复 + 实时可展开执行轨迹」，右上角支持一键「去对方窗口看 →」跳转。
- **目标 Bot 窗口双向实时镜像**：主 Bot 派活与重试派活自动同步写入目标 Bot（Antigravity / Codex）自己的聊天流，标注「来自 @Claude 的派活」并实时流式同步执行过程与结果，切到目标 Bot 窗口即可完整复盘或继续追问。

0.7.4 全量体验缺陷一次性修复：
- **规划模式真只读 + 会话与工作目录理顺**：`plan` 档位在 Claude CLI 层硬禁 `Write/Edit/NotebookEdit`；群聊 Claude 与单聊 Session 彻底隔离；顶栏「工作目录」向全 Bot 开放，Codex 单聊与派活统一继承工作目录（告别掉进 Temp）；切换目录自动清空旧 Claude Session 防 `--resume` 失败。
- **排队可视可停 + 一键全停 + 无痛重试**：任务忙碌时再发消息立即显示「排队中」卡片并支持单独取消或 `Esc`/停止一键全停；修复群聊点「重试」错走单聊路由与单聊圆桌采纳漏开派活；失败卡重试自动替换旧红卡不再刷屏。
- **高频日常细节打磨**：重启自动恢复上次对话与面板；结构化记忆支持点击原地编辑；暂停的例程显示「已暂停」不再显示过期时间；长文流式输出时向上滚轮阅读不再被拉回底部。

0.7.3 主 Bot 与 Codex 极速化（零侵入用户全局配置）：
- **Claude 主 Bot 零等待直通**：改用 `bypassPermissions` + 显式 `--disallowedTools` 安全黑名单，彻底免除 `auto` 模式每次 Bash 前额外 3~35 秒的二次模型审查；通过 `.grokbot-guard.json` 局部隔离全局 `claude-mem` 插件钩子、PowerShell 启动钩子与远程 MCP 联网握手，单轮带工具全链路耗时从 **29.3 秒压至 3.6 秒**（首字响应 1.2 秒），保留 `~/.claude/CLAUDE.md` 与 CC Switch 路由不变。
- **Codex 非交互派活极速启动**：`codex.cjs` 自动注入 `--ephemeral --disable hooks -c mcp_servers={} -c plugins={} -c notify=[]`，切掉桌面版重型插件与管道握手拖累，启动耗时从 **39.5 秒压至 4.4 秒**、单次启动基础开销从 6,612 tok 降至 212 tok。

0.7.2 移除默认执行时限：
- **默认不限时运行**：移除原先 240 秒（及 300s/600s 兜底）硬超时，数据库 `schemaVersion` 升至 4 并自动将旧版默认 `240000` 迁移为 `0`（不限时），长任务与多轮工具调用会一直运行至自然完成或用户手动点击停止；设置页「执行引擎 → 单次执行超时」同步支持 `0`（不限时）。

0.7.1 主 Bot 提示词与派活体验优化：
- **主 Bot 规则与系统提示词重构**：清除历史误触发的 Markdown 表格碎片与空标题，精简为 5 条核心行动规则 + 6 条本机与项目事实；重写单聊/群聊双态提示词，明确原生工具优先、点名或覆盖安装自身时输出真实 `<dispatch>` 派活，杜绝口头假派活。
- **单聊 `<dispatch>` 贯通与 Windows 路径容错**：开放单聊显式 `<dispatch>` 执行，增强 JSON 解析对未转义 Windows 单反斜杠路径（如 `D:\GrokBotLocal\...`）的自动修复能力。
- **超时与手动停止精准区分 + 自动记忆防污染**：修复 `claude.cjs` 240s 超时被误判为「已停止。」的问题并保留超时前已流式生成的文本；收紧自动记忆提取规则（仅顶层单行显式「记住：...」指令触发），根绝子任务长报告污染记忆库。

0.7.0 全面对标 GrokBot + 顶级 Agent Harness 升级：
- **输入栏 3 档自主模式**：`规划`（只读分析不改文件）/ `安全自动`（默认）/ `全自动`（非破坏性自动放行，删除白名单与系统禁区仍硬拦截）。
- **Git Checkpoint 自动快照、Diff 抽屉与一键回滚**：新增 `electron/git.cjs`，在 Git 工作区执行前无侵入创建快照，完成后自动附带文件改动卡（`+X -Y`），支持红绿高亮 Diff 审阅与一键回滚到执行前。
- **消息编辑重发 + `/compact` 上下文压缩**：支持用户消息悬停「编辑重发」、输入栏估算 token 胶囊与一键 `/compact` 压缩摘要并重置底层 Session。
- **结构化长期记忆 + 群聊/文件监听例程**：详情面板升级为「规则/事实/日志」分类记忆条目，消息悬停可一键「存记忆」；例程支持群聊执行、目录变动监听触发（`fs.watch` 防抖）与最近 5 次运行记录查看。
- **实时工作台 + 全局快捷键 + Claude 风格动画**：电脑面板升级为实时工作台（全局共享工作区、Git 分支与改动文件、活跃任务一键中止）；新增 `Ctrl+Shift+G` 拉群与 `Ctrl+/` 命令面板；引入 Claude 星芒呼吸动画、流光 shimmer、丝滑消息渐入与 Live Checklist 进度条。

0.6.0 群聊与对标 GrokBot 升级：
- **单聊彻底解耦**：Claude、Antigravity、Codex 及新建 Bot 全部平等为纯净一对一单聊，不再在单聊里混入隐藏派活或圆桌入口。
- **拉群与 Bot 互相对话全程可见**：侧边栏拆分「群聊 · 多 Bot 协作」与「单聊 Bot」，新增 `+ 拉群` 与顶栏 `管理成员`；群内支持 `@点名`、`@全体` 并行发言、以及 Bot 之间公开 `<handoff>` 接力（每个 Bot 以独立头像、角色和引用标签在群里公开回复）。
- **圆桌升级为群聊专属**：圆桌按钮与 `/discuss` 仅在群聊中可用，自动召集本群成员研讨并由主持 Bot 拍板，一键采纳后在群内公开接力执行。
- **Agent Harness 交互体验**：新增可折叠「执行轨迹（Tool Trace）」、消息「引用回复」、群内一键全停（`cancelBotTasks`）。

0.5.1 全链路稳定性加固：
- **主进程与进程树清理**：`main.cjs` 增加 `uncaughtException` / `unhandledRejection` 全局兜底、通知发送异常保护，并在 `before-quit` 统一中止全部活跃任务与调度器；`claude` / `codex` / `antigravity` 引擎超时或取消时在 Windows 下使用 `taskkill /T /F` 清理整棵子进程树，限制 `stdout`/`stderr` 缓冲上限并修复 `error`/`close` 竞态与 `codex` 临时文件名冲突、Antigravity 日志句柄 `try/finally` 释放。
- **存储与调度防丢防重**：`store.cjs` 在 `grokbot.json` 损坏时自动备份 `grokbot.json.corrupt-*` 再初始化，Windows `EBUSY`/`EPERM` 锁冲突时重试落盘并限制历史任务上限（300 条）；`scheduler.cjs` 跳过仍在运行中的例程防重叠；`tasks.cjs` 为主对话增加 per-bot 串行队列保护 `--resume` 会话。
- **前端防白屏与 IPC 提示**：新增 `ErrorBoundary` 兜底渲染异常，并对关键 IPC 操作增加异常捕获与顶部错误提示条。

0.5.0 状态机加固与安全收口：
- **CAS 互斥与票据单源**：`approveTask` / `resumeTask` 改为 per-taskId 互斥锁 + CAS 原子迁移，票据内嵌 `taskId` 与 `pathHash`，杜绝双击或重启补偿导致破坏性任务双跑。
- **Store Schema 版本与一致性自测**：`grokbot.json` 保留 `.tmp` + `renameSync` 原子写，新增 `schemaVersion = 3` 与 `validateConsistency()` 一致性校验。
- **HTTP 402 禁止重试**：402 余额不足只做单行禁止重试与界面引导（打开 CC Switch / 设置），不做跨引擎降级或重复提交。
- **工程收口**：清理临时测试目录并在 `package.json` 打包白名单中显式排除，详情面板标题同步显示当前版本号。

0.4.9 Claude Code 原生直通（本版重点）：
- **解禁原生工具链**：主 Bot 不再只写派活书，Read / Glob / Grep / Edit / Write / Bash / Task / WebFetch / WebSearch 全部可用，读代码、改文件、跑验证在同一个进程里一次完成；只有需要第二模型视角、长调研或用户点名讨论时才派 Antigravity / Codex。
- **流式输出**：改用 `--output-format stream-json --include-partial-messages`，边想边出字，聊天里实时显示「读取 xxx / 执行 xxx / 修改 xxx」和工具次数，不再整轮等待后一次性吐字。
- **保留本机生态**：由 `--system-prompt` 全量替换改为 `--append-system-prompt`，你的 `~/.claude/CLAUDE.md`、outputStyle、claude-mem 插件与 SessionStart Hook 全部保留，只轻量追加协作协议；`--system-prompt-snapshot off` 保证改动能即时生效。
- **工作目录胶囊**：聊天顶栏新增「工作目录」按钮，一键把当前 Bot 绑到真实项目目录（如 `D:\GrokBotLocal`），直接在现场干活；右键恢复默认工作区。
- **安全护栏**：通过 `--settings` 注入 deny 规则，禁止 Write/Edit 写入 `grokbot-local` 数据目录（保护 `grokbot.json`），并拦截 diskpart / format / bcdedit / vssadmin / shutdown / reg delete / 递归删除等破坏性命令。
- 可在「设置 → 执行引擎 → Claude 主 Bot」关闭原生直通，回到旧的思考/派活模式。

0.4.8 界面与交互体验打磨：
- **友好错误诊断与连续报错折叠**：自动识别 402 余额不足、401 鉴权失败、429 限流、网络/代理断连等报错并转化为中文诊断卡片，提供「打开 CC Switch」、「改用 Antigravity 回答 →」、「打开设置」与「重试」一键闭环；连续同类失败自动折叠为单张「已连续失败 N 次」卡片（支持展开原始报错），告别红字刷屏。
- **按 Bot 隔离输入草稿与定制提示**：每个 Bot 独立保存未发草稿与附件并在侧边栏显示草稿预览；按 Claude / Antigravity / Codex 引擎分别定制输入框提示语、可用 `/` 技能与空状态建议卡。
- **跨天日期分隔与批准气泡收敛**：对话流自动插入「今天 / 昨天 / M月D日」日期分隔条；自动将冗余的批准过渡气泡收敛为结果消息上的 `✓ 已批准执行` 徽章。
- **侧栏状态点、未读角标与全局快捷键**：侧栏新增运行中/待批准/上次异常/草稿彩色状态圆点及后台新消息未读数、`待批` 角标；支持 `Ctrl+1~9` 切 Bot、`Ctrl+K` 搜对话、`Esc` 停止任务与 `↑` 调出上条消息。

0.4.7 CC Switch 原生接管升级：
- **彻底打通 CC Switch 实时代理与管控**：移除 `claude.cjs` 对 `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` / `--model` 的硬编码环境变量覆盖，默认直接走 CC Switch 托管的 `~/.claude/settings.json` 与 `127.0.0.1:15721` 本地代理网关；主 Bot 的每次请求均实时显示在 CC Switch「Claude」页签的流量监控与统计面板中，在 CC Switch 切换供应商、API Key 或映射模型（如 `deepseek-flash`）即时对主 Bot 生效。
- **异常断连自愈与设置页联动**：若 CC Switch 异常退出残留 `PROXY_MANAGED` 状态且端口未监听，自动尝试拉起 CC Switch 恢复代理；GrokBot「设置 → 执行引擎」新增 CC Switch 实时接管状态卡片、当前激活路由/模型显示与「打开 CC Switch」一键入口（保留「手动独立配置」切换选项）。

0.4.6 执行可靠性与安全边界升级：
- **三引擎出口就地归一化**：`claude.cjs`、`codex.cjs`、`antigravity.cjs` 统一输出 `{ status, text, error, usage }`，由 `tasks.cjs` 统一解包，杜绝字段差异导致静默丢结果。
- **审批票据持久化与破坏性任务禁重放**：审批状态同步落盘；普通中断任务可在「详情」面板重新确认继续，涉及文件删除/高风险变更的票据在重启后自动作废、禁止盲目重放。
- **系统与核心数据保护黑名单 + 审批路径存在性预检**：硬性拦截 `C:\Windows`、`C:\Recovery`、`Program Files`、盘符根目录及 `grokbot.json` 用户数据；其他删除/高风险操作转入审批卡，自动核验并高亮列出各目标路径当前是否存在，缺失路径自动标记跳过。
- **圆桌一键派活小粒度拆分**：圆桌拍板后一键派活自动拆分为 1~3 个独立短任务，避免单包过大耗时卡顿。

0.4.5 圆桌会议深度升级：
- **事实锚定背景包**：圆桌启动时自动拼入近期对话摘要与目标本地项目真实文件树快照（毫秒级只读扫描），禁止参会 Bot 盲猜不存在的代码路径。
- **差异化席位与自定义 Bot 参会**：Antigravity 担任「产品架构与反方挑刺席」（强制指出隐患或替代解），Codex 担任「工程实现与风险审计席」（聚焦真实落点与 MVP），并解除固定 2 人限制，支持任意新建自定义 Bot 受邀入席（最多 3 人）；提供「挑刺评审 / 路线比选 / 交叉辩论」三种模式。
- **聚合式「圆桌会议室」卡片**：将多轮发言与主 Bot 裁决聚合进单张并排对比大卡片，自动提取高亮立场徽章（赞成 / 有条件赞成 / 反对）与工作量（S/M/L），支持一键折叠、会后「按主裁决直接派活落地」、「采纳单席方案」、「+ 加开下一轮交锋（可指定追问焦点）」及「复制会议纪要」。
- **专用圆桌咨询会话复用**：Antigravity 圆桌咨询复用独立 `consultConversationId`（带议题隔离声明），告别冷启动拖慢与 `brain/` 目录残留一次性僵尸会话。

0.4.4 优化与修复：
- **状态自愈与防误拦**：修复跨 Bot 派活/圆桌卡片在重启后残留「执行中…」与「已批准，正在执行…」的问题（保留已生成流式观点）；主 Bot 开启自动派活时不再被关键词正则误拦截为本机审批。
- **圆桌与派活闭环**：圆桌单轮时限提升至 65 秒并支持超时保留已生成观点；子任务失败时支持主 Bot 自动回退重试与卡片一键「重试」；高风险派活批准执行后自动回传主 Bot 验收；实时透传 Codex 终端输出至卡片与「电脑」面板。
- **交互与可观测性**：打通输入框 `/` 技能菜单、`@` 成员提及与 `＋`/拖拽文件附件；支持完整 Markdown（标题、列表、引用、表格、代码块一键复制）与回复复制；展示每次调用耗时与 Token 用量；支持对话搜索、智能滚动与「回到底部」、侧栏置顶排序与隐藏 Bot 一键恢复、资料库全文展开与会话上下文重置。

本版新增「多 Bot 圆桌讨论」：主 Bot 会先判断这件事值不值得讨论；值得时输出 `<discuss>{"topic":"...","question":"...","with":["antigravity","codex"],"rounds":1}</discuss>`，应用并行征询 Antigravity 和 Codex 的意见（1-2 轮，单次 30 秒上限，不阻塞），每个人的观点以独立卡片出现在聊天里；随后主 Bot 逐个评估，可以采纳、部分采纳或全部不采纳——自己的方案更好就用自己的，不为了平衡而采纳，最后给出下一步（派活或选择卡）。讨论最多 2 人，失败者会被跳过，不会拖住整个流程。设置里可关闭。

同时保留「全自动派活」：主 Bot 输出 `<dispatch>` 后自动创建子任务、执行、回传结果并验收；一条消息最多 3 个，风险操作仍会弹审批。

已验证：三个 Bot、Claude 会话续聊、选择卡、Antigravity 工具执行、Codex 审批后执行、自动派活、圆桌讨论（实测主 Bot 让 Codex/Antigravity 讨论，Codex 给出方案后主 Bot 采纳并继续派活落地）、界面浅色/深色、安装包启动、单实例锁。

0.4.2 关闭了硬件加速：覆盖安装后旧窗口的 GPU 合成层偶尔会残留旧画面，关掉后启动即显示当前数据。
