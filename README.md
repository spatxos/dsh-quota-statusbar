# dsh-quota-statusbar

<p align="center">
  <img src="assets/icon-180.png" width="96" height="96" alt="dsh-quota-statusbar icon" />
</p>

DeepSeek Harness（DSH）综合用量额度与交互状态栏插件。

A DeepSeek Harness (DSH) plugin that shows the remaining quota of the selected model next to the model picker, a live generation-speed estimate, clickable Speed / Token / Tool dashboards (bars colored per model) and a template status bar. Reset cards are redeemed only by hand after a two-step confirmation, or by an opt-in rule that is off by default. Quota adapters for ZCode / BigModel, DeepSeek, OpenAI Codex, Anthropic Claude, Google Antigravity, GitHub Copilot, Gemini, MiniMax, Kimi, OpenRouter and more, automatic routing for all 42 DSH providers (local usage statistics where no public quota API exists), and NewAPI / Sub2API / CPA relays.

> **参考致谢**：本插件在状态栏模板语法与交互设计上参考了 [`MannixHu/dsh-statusbar-config`](https://github.com/MannixHu/dsh-statusbar-config) 与 [`zcode-token-usage-statusbar`](https://github.com/xhwxt/zcode-token-usage-statusbar)（及 [`ByteRax/zcode-token-usage-statusbar`](https://github.com/ByteRax/zcode-token-usage-statusbar)），针对 DeepSeek Harness 0.2.x 原生 Cordis 架构全新实现，零外部运行依赖。

## 界面预览

![实时套餐用量与余量 · 重置卡经二次确认后可手动使用](assets/screenshot-1-quota.png)

![生成速度 · 请求柱图按模型分色，与模型列表、图例同色](assets/screenshot-2-speed.png)

![Token 用量 · 按日按模型堆叠，悬停查看各模型占比](assets/screenshot-4-tokens.png)

![自动使用重置卡 · 规则驱动，默认关闭](assets/screenshot-5-autoredeem.png)

![全量对接 42 家 DSH 供应商与 NewAPI / CPA 中转](assets/screenshot-3-providers.png)

> 以上均由插件的真实界面组件渲染：额度卡片与供应商的登录状态为示意数据，仪表盘里的统计数字来自本机会话日志。

## 安装

- **DSH 桌面端 / Web 界面**：打开 **插件 → 添加插件**，输入 `dsh-quota-statusbar`（或 `github:spatxos/dsh-quota-statusbar`）安装并启用。
- **命令行（`dsh web`）**：
  ```sh
  dsh plugin --profile web add dsh-quota-statusbar
  # 或直接从 GitHub 安装
  dsh plugin --profile web add github:spatxos/dsh-quota-statusbar
  ```

## 配置、数据与安全

**需要填写什么**
- 大多数供应商**不需要额外配置**：在 DSH「设置 → 模型」添加模型供应商并填入 API Key 后，插件自动复用同一份凭据；DeepSeek 账号登录以及 ZCode / Codex / Claude / Antigravity 的本机登录也会被自动识别。
- 只想测试某一家而不加进模型列表时，在「设置 → 插件 → 用量额度与综合状态栏」的对应供应商卡片里填入凭据（凭据名以 `QUOTA_` 开头，保存在 DSH 凭据库，不写入插件设置文件）并点「测试」。可选项：MiniMax 按量余额的 Admin Key、Grok 的 Management Key + team_id、HTTP 代理。

**读取哪些文件**（均为只读）
- DSH 凭据库中的供应商 Key，以及 DSH 会话日志 `$DSH_HOME/sessions/*/*/session.v*.jsonl.zstd`（用于 Token、首字延迟与速度统计）。
- 本机登录文件，自动发现可在设置中关闭：`~/.zcode/v2/credentials.json`、`~/.codex/auth.json`、`~/.claude/.credentials.json`、`~/.gemini/oauth_creds.json`、`~/.workbuddy/workbuddy.db`（先复制到临时目录再读）；Antigravity 的登录令牌只从系统钥匙串读取（Windows 下仅调用 `CredReadW`）。

**写入哪些文件**
- 只写插件自己的数据目录 `$DSH_HOME/storages/dsh-quota-statusbar/`：`settings.json`（不含任何密钥）、开启自动核销后产生的 `auto-redeem-history.json`，以及报错时生成的 `issue-reports/*.md`（自动脱敏）。不会修改任何 CLI 的登录文件，也不会写回系统钥匙串。

**接口访问控制**
- 插件在 DSH 自带的 Web 服务上注册 `/quota-statusbar/api/*` 路由，供插件自己的界面同源调用。每条路由都显式声明 `auth: 'required'`：请求先由 DSH 宿主认证，处理器收到的是宿主准入的 Peer。
- 若有请求未经宿主准入就到达处理器，处理器会显式调用 `connection.admit` 交给宿主判定并按其拒绝码回绝；找不到准入服务时直接拒绝（默认不放行）。
- 在此之上还保留插件自己的同源校验：拒绝跨站 `Sec-Fetch-Site`、非允许来源的 `Origin`，以及非 JSON 的写请求。

**连接哪些外部服务**
- 各供应商的官方额度 / 余额接口（只携带你自己的 Key）；配置了代理或自定义 HTTP 适配器时，还会连接你填写的地址。
- Antigravity 的访问令牌过期时会调用 `oauth2.googleapis.com` 刷新，新令牌只保存在内存里。适配器内置了 Antigravity 安装包自带的 Google OAuth「安装型应用」客户端 ID 与客户端密钥：它们是公开常量（随每一份 Antigravity 安装分发，Google 的安装型应用密钥按设计不作为保密信息），不是本插件或任何用户的私密凭据，只用于在本机刷新你自己的登录令牌；Oh My Pi 适配器会在本机执行官方命令 `omp usage --json`（不接受自定义可执行文件路径）。
- 所有额度与重置卡查询均为只读。唯一的例外是你主动确认的「使用重置卡」，见下文。

**重置卡核销**（插件里唯一会改变账户状态的操作）
- 支持范围：ZCode / BigModel 重置卡与 Codex 重置券。其余供应商的重置卡信息只展示、不核销。
- **手动使用**：在额度浮层里点「使用 5 时卡 / 使用周卡」，再点「确认使用？（不可撤销）」才会发出请求，5 秒内未确认自动取消。BigModel 走 ZCode 官方接口 `zcode.z.ai/api/v1/coding-plan/reset/use`，由服务端选择最早到期的一张，因此需要本机已登录 ZCode（同时具备 OAuth 访问令牌与 `zcodejwttoken`）；只有 API Key 的账号能看到卡片，但不能在插件内使用。
- **自动使用（可选，默认关闭）**：在设置卡片里按规则触发——指定窗口的剩余额度 ≤ 阈值、且距自然重置不少于 N 分钟时自动使用 1 张。开启或修改已开启的规则都需要二次确认；有冷却时间、每日上限、每个窗口周期最多 2 次失败、每日最多 5 次失败与指数退避；只根据刚拉取到的新数据判断，不拿缓存烧卡。请求超时等无法确认结果的情况，重试时复用同一个幂等键，避免重复扣卡。每次尝试都记入 `auto-redeem-history.json`，设置卡片里可查看成功与失败的原因。
- **Agent 工具无权核销**：`quota_statusbar` 工具没有核销动作，也不能读写自动核销规则。

## 核心功能

1. **实时套餐用量 / 余量胶囊 + 悬浮明细卡片**
   - 默认位于对话输入框右侧工具栏（紧邻模型选择器，也可在设置中切换到底部状态栏或两处同显）。
   - 支持 **已用%** / **余量%** / **双显** 一键切换，预警色始终按实际已用压力（`<60%` 绿 / `60–84%` 琥珀 / `≥85%` 红）判定。
   - **ZCode / BigModel（GLM Coding Plan）开箱实测**：自动复用 DSH 凭据库 `ZAI_CODING_CN_API_KEY` 或只读回退本机 `~/.zcode/v2/credentials.json`（支持 `enc:v1` / `enc:v2`），展示 5 小时窗口、本周窗口、精确额度计数、重置时间以及 `GLM Coding Max · V3 · 有效期至 ...` 订阅信息。
   - 点击胶囊立即刷新并固定浮层；悬停仅平滑预览详情（默认不发请求，避免闪动，可在设置中显式开启 60 秒节流拉新）；浮层通过 `ReactDOM.createPortal` 挂载避免裁切，并支持在浮层内快速切换已用/余量口径或临时查看任意其他供应商。
2. **按选中模型自动切换数据源**
   - 实时订阅当前会话的 `modelSelection` 投影与 `ctx.modelDirectories`，切换模型立即切换对应的额度适配器：
     - **ZCode / BigModel (`zcode-bigmodel`)** — `zai-coding-cn` / `bigmodel` / `zai` / `glm-*`（已实测）
     - **DeepSeek (`deepseek`)** — API Key 余额 `/user/balance`；若使用 DSH 的 DeepSeek 账号登录，则直接读取账号充值 + 赠送钱包余额（实测可用，无需再绑定 API Key）
     - **Codex (`codex`)** — 自动发现 `~/.codex/auth.json`，查询 5 小时 / 7 天窗口
     - **Claude (`claude`)** — 自动发现 `~/.claude/.credentials.json`，查询 5 小时 / 7 天窗口
     - **MiniMax (`minimax`)** — 国内 / 国际 M Plan（Token Plan · Coding Plan）5 小时与每周窗口，按当前模型匹配用量行；**按量付费 Key 未订阅 M Plan 时会明确提示并改为展示本机用量**（不再显示「查询失败」），另配 Admin Key 后可显示按量付费余额
     - **Kimi (`kimi`)** — Kimi Code 订阅窗口，自动回落 Moonshot PAYG 余额
     - **GitHub Copilot (`copilot`)** — 月度高级请求额度与余量
     - **Antigravity (`antigravity`)** — 只读系统钥匙串中的登录令牌（或 Antigravity 运行时的本地接口），显示 Gemini 与 Claude/GPT 两组模型的 5 小时 / 周窗口
     - **Gemini (`gemini`)** / **Grok (`grok`)** / **Oh My Pi (`oh-my-pi`)** / **WorkBuddy (`workbuddy`)** — Gemini Code Assist 按模型的额度桶；Grok 在配置 Management Key + team_id 后读取官方账务；Oh My Pi 通过官方 `omp usage --json`；WorkBuddy 读取本机消费记录。均支持自定义端点、脚本覆写与零代码 HTTP 拓展
   - **缺 Key 明确提示**：拉取额度前会先检查对应凭据；未配置时胶囊显示「待配置」，浮层会直接列出需要填写的 `QUOTA_*` 凭据名、可用的环境变量名以及该厂家的获取方式（例如 `未配置 MiniMax 凭据（凭据名 QUOTA_MINIMAX_API_KEY），或设置环境变量 $MINIMAX_API_KEY / $MINIMAX_CODING_API_KEY…`）。
   - **重置卡 / 重置券统一展示**：ZCode 重置卡、Codex 重置券（含每张的到期时间）、Claude 限额重置（Limit resets 与每周会话重置）在胶囊与悬浮卡片中统一显示可用张数、类型与最早到期时间。ZCode 与 Codex 的卡片可在浮层里经二次确认后手动使用，也可配置默认关闭的自动使用规则，边界与保护措施见上方「重置卡核销」。
   - **Key 有效但没有套餐也会说清楚**：例如 MiniMax 按量付费 Key 未订阅 M Plan（官方错误码 `2062`）时不再显示「查询失败」，而是明确提示原因并改为展示本机用量；Kimi 非会员 Key 会标明显示的是 Moonshot 按量付费钱包余额（含现金 / 代金券分项）。
   - **可选 HTTP 代理**：设置卡片可填写代理地址（如 `http://127.0.0.1:10808`；留空则直连并自动读取系统 `HTTPS_PROXY`），用于 Codex / Claude / OpenRouter 等海外额度接口；「代理直连（绕过）域名」默认让国内官方域名直连，并自动合并系统 `NO_PROXY`。
   - **报错自动生成 Issue 日志**：额度查询失败（解析错误、网络错误、鉴权失败、限流）时，在插件数据目录的 `issue-reports/` 下生成一份可直接粘贴到仓库开 Issue 的 Markdown，包含环境、适配器、凭据来源名称、逐条请求记录与脱敏后的上游响应、复现步骤。额度卡片的报错区会标明日志位置，并提供「复制报告 / 复制路径」按钮；同类错误 24 小时内合并并累计次数，凭据与账号标识自动脱敏，可在设置中关闭。
3. **精简不拥挤的可点击底部交互状态栏 & 模板引擎**
   - 默认以更高优先级自动接管并隐藏 DSH 原生 `activity` / `usage` 与旧 `stats` 统计行，彻底消除底部重复拥挤。
   - 默认展示可按需开关的精简短胶囊（`⚡ 速度·首字` | `💬 入/出·缓存` | `⏱ 轮步·耗时` | `📅 今日` | `🔧 工具·报错` | `⚙`）：
     - **实时生成速度**：模型生成过程中，速度胶囊显示按流式字符速率实时估算的 tok/s（带 `≈` 标记并轻微脉动，约每 250 毫秒刷新）；「字符→token」的比例由本会话已完成步骤的真实 token 数自校准，每步完成后自动切回精确值。数据经 SSE 推送，无法流式传输的部署自动回退为短轮询。
     - **Token 速度支持「最近单次 / 会话均速」切换**（默认 **最近单次**，可在设置卡片或底部 `⚙` 一键切换，悬停提示同时显示实时估算、最近单次与本会话均速）。
      - 点击 `⚡ 速度` → 打开「生成速度」仪表盘弹窗（支持最近/会话/项目/全部 × 今天/近7天/本月/全部、模型颜色点筛选、均速与模型占比分布、**本月日均生成速度月历热力图**与**请求速度柱图**切换；柱子的高度是速度，颜色对应模型，图下带图例）。
      - 点击 `💬` / `📅` / `📁` → 打开「Token 用量明细」弹窗（总消耗、缓存命中率、模型分解与**按日按模型堆叠的柱状图**）。两个面板里同一个模型始终是同一种颜色，同一视图内不会撞色。
     - 点击 `🔧` → 打开「工具调用与耗时」弹窗（总调用、失败数、成功率与工具耗时排行）。
     - 点击 `⚙` → 打开底部快捷开关浮层，即时勾选底部显示项、已用/余量口径与速度口径。
   - 也支持填写 `${变量}` 模板切换为单行自定义文本模式（兼容 `dsh-statusbar-config` 全部变量并新增生成中实时跟随的 `${tps}`、`${tpsLatest}` `${tpsAvg}` `${model}` `${provider}` `${plan}` `${tier}` `${resetCards}` `${quota}` `${quota5h}` `${quota7d}` `${remain5h}` `${remain7d}` `${balance}`）。
4. **统一 Agent 工具 `quota_statusbar`**
   - 与 UI 共享同一套 Host 服务逻辑，支持查询/刷新额度、列出/重载适配器、读写非敏感配置，以及列出/读取报错时生成的诊断日志（`list_issue_reports` / `read_issue_report`）。

> **DSH 版本兼容性**：要求 DSH `>=0.2.2-rc.2`——从这个版本起，WebServer 路由支持宿主认证（`auth`），也是上述访问控制生效的前提；`0.2.2-rc.5` 与 `0.3.0-rc.1` 均满足。`0.2.2-rc.5` 上实测过 `0.8.0`；`0.3.0-rc.1` 上实测过加载、宿主认证和实时速度。更旧的 DSH 会以版本不兼容为由拒绝加载本插件，请继续使用 `0.8.0`。

## 各厂家能力矩阵

| 厂家 / 适配器 | 余量 / 余额 | Token 与首字 (TTFT) | 凭据要求 |
| --- | --- | --- | --- |
| ZCode / BigModel (`zcode-bigmodel`) | ✅ 5 小时 + 本周窗口 + 套餐有效期（已实测）+ **重置卡**（可手动或按规则自动使用，需本机 ZCode 登录态） | ✅ 来自 DSH 会话日志 | `ZAI_CODING_CN_API_KEY` 或 ZCode 本机 OAuth |
| DeepSeek (`deepseek`) | ✅ API Key 余额 / ✅ 账号登录充值+赠送钱包（两者同时配置时按当前路由精确分流，单配其一自动回落） | ✅ | `DEEPSEEK_API_KEY` / DeepSeek 账号登录 |
| OpenRouter (`openrouter`) | ✅ `/api/v1/key` 的 Key 限额（每日/周/月重置）、累计用量与免费模型每日请求；Management Key 另取 `/api/v1/credits` 账户余额 | ✅ | 自动复用 DSH `OPENROUTER_API_KEY` |
| SiliconFlow (`siliconflow`) | ℹ️ 官方已于 2026-08-14 停用 `/v1/user/info` 余额接口（国内站与国际站均是），且暂无替代的公开余额接口；现在展示本机用量 | ✅ | `SILICONFLOW_API_KEY` |
| OpenCode / OpenCode Go (`opencode`) | ✅ 官方 `/inference/go/v1/usage` 的滚动 5 小时 / 周 / 月窗口（旧版 `/zen/go/v1/usage` 与控制台接口作回落） | ✅ | 自动复用 DSH `OPENCODE_API_KEY` |
| StepFun (`stepfun`) | ✅ `/step_plan/v1/usage` 的月度 Credit 池、加油包与有效期；未订阅时回落 `/v1/accounts` 按量余额 | ✅ | `STEPFUN_API_KEY` |
| Ollama Cloud (`ollama`) | ✅ `/api/balance`：新套餐的月度额度与周期、旧套餐的 5h·7d 窗口，以及已购买 credits | ✅ | `OLLAMA_API_KEY` |
| Grok (`grok`) | ℹ️ 推理 Key 无余额接口（官方），展示本机用量；配置 Management Key + team_id 后读取官方 Management API 的消费限额与预付余额 | ✅ | `QUOTA_GROK_MANAGEMENT_KEY` / `XAI_MANAGEMENT_API_KEY` + `XAI_TEAM_ID` |
| Oh My Pi (`oh-my-pi`) | ✅ 官方 `omp usage --json` 中已登录供应商的额度窗口（该 JSON 结构未公开，解析尽量宽容；识别不了时会列出返回的字段名） | ✅ | 安装并登录 omp |
| WorkBuddy (`workbuddy`) | ℹ️ 官方无余额接口；读取本机 `workbuddy.db` 的累计积分与请求消耗，剩余积分需在应用内查看 | ✅ | 自动检测 `~/.workbuddy` |
| NewAPI / OneAPI / Sub2API / CPA (`custom:*` 与 DSH 自定义 API) | ✅ 内置 `newapi`（`/api/usage/token` + OpenAI 账单回落）、`sub2api`（`/v1/usage`）、`cpa`（`/quota/credentials` + `/v0/management/usage`）与 `auto` 自动探测 | ✅ | 直接复用 DSH「设置 → 模型」的 Base URL 与 API Key，或在拓展页手动配置 |
| 其余全部 DSH 第三方提供商（共 42 家：Groq / Mistral / Together / Fireworks / Cerebras / Bedrock / Azure / Vertex / NVIDIA / HuggingFace / Cloudflare / Vercel AI Gateway / Qwen Token Plan / Xiaomi MiMo / OpenAI / Anthropic API Key 等） | 🔄 自动同步 DSH 凭据与地址：若指向中转站自动探测余额；纯推理官方站展示本机 DSH 实时用量（`telemetry` 态） | ✅ | 自动复用 DSH「设置 → 模型」中对应的 `apiKeyEnv` |
| 全部 4 种 DSH 自定义模型 API 协议（`openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-ai`） | ✅ 自动复用 DSH Base URL 与 Key 探测中转余额；纯推理网关展示协议标识与本机 DSH 实时用量 | ✅ | 自动复用 DSH「设置 → 模型」配置，零重复填 Key |
| Codex (`codex`) | ✅ ChatGPT 速率窗口（Free 月度 / Plus 5h+周 / Pro 单周）+ **重置券**张数与到期时间，可手动或按规则自动使用（需可达 `chatgpt.com`） | ✅ | `~/.codex/auth.json` 或 `QUOTA_CODEX_OAUTH_TOKEN` |
| Claude (`claude`) | ✅ Pro / Max 5x·20x / Team 的 5h、7d、Sonnet、Opus、OAuth 应用窗口 + **限额重置**（Limit resets，含每周会话重置） | ✅ | `~/.claude/.credentials.json` 或 `QUOTA_CLAUDE_OAUTH_TOKEN` |
| MiniMax (`minimax`) | ✅ M Plan 5 小时 / 每周窗口（按模型分行、按模型分缓存）；未订阅的按量付费 Key → 明确提示 + 本机用量，配置 Admin Key 后显示 `/v1/admin/balance` 钱包余额 | ✅ | `MINIMAX_API_KEY` / `MINIMAX_CN_API_KEY`；余额另需 `MINIMAX_ADMIN_API_KEY`（国际站 `MINIMAX_IO_ADMIN_API_KEY`） |
| Kimi (`kimi`) | ✅ Kimi Code 5 小时 / 周 / 月窗口（两种返回形态）+ 加油包余额；非会员 Key 回落 Moonshot 按量余额（国内 `.cn` / 国际 `.ai`） | ✅ | `KIMI_CODING_API_KEY` / `MOONSHOT_API_KEY` |
| Antigravity (`antigravity`) | ✅ Gemini 与 Claude/GPT 两组的 5 小时 / 周窗口（只读系统钥匙串登录令牌，Antigravity 关闭时也可查询；无重置卡机制） | ✅ | 登录 Antigravity（桌面版或 agy CLI）后自动读取 |
| Gemini (`gemini`) | ✅ Gemini Code Assist 各模型的剩余额度与重置时间（先 `loadCodeAssist` 取项目）；API Key 模式展示本机用量 | ✅ | `~/.gemini/oauth_creds.json` 或 `QUOTA_GEMINI_OAUTH_TOKEN` |
| GitHub Copilot (`copilot`) | ✅ 月度额度池：对话 / 代码补全 / 高级请求（按 Token 计费的账号显示 credits；不适用的高级请求池不会再被误显示为「已用 100%」） | ✅ | 自动复用 DSH `GITHUB_COPILOT_API_KEY`，或 `QUOTA_COPILOT_TOKEN` / Copilot CLI 登录 |
| 自定义 HTTP / 脚本 / Cordis 适配器 | 由适配器定义 | ✅ | 由适配器定义 |

> Token、缓存命中率、首字延迟（TTFT）与生成速度均由 DSH 会话日志（`~/.dsh/sessions/*.jsonl.zstd`）统一计算，因此**任何厂家、任何模型都可用**；差别只在于「套餐余量/余额」是否有对应的官方查询接口。

### 方式一：设置面板零代码添加自定义 HTTP JSON 适配器
在 **设置 → 插件 → 用量额度与综合状态栏 → 拓展适配器** 中直接填写适配器 ID、模型/供应商匹配正则、请求 URL、认证头与 JSON 字段路径（如 `data.five_hour` / `data.balance`），密钥安全存入 DSH 凭据库。

### 方式二：放入 `~/.dsh/quota-adapters/*.mjs` 本地脚本热加载
在 `~/.dsh/quota-adapters/` 目录放入任意 `.mjs` 文件（支持新增供应商或覆盖同名内置适配器），点击「重新加载本地适配器」即生效：

```js
export default {
  id: 'my-provider',
  name: 'My Provider',
  category: 'plan',
  match({ providerId, modelId }) {
    return /my-provider/i.test(providerId) || /^my-model/i.test(modelId) ? 95 : 0;
  },
  async resolveSource(runtime) {
    const cred = await runtime.resolveCredential?.('MY_PROVIDER_API_KEY');
    const token = cred?.value || runtime.env.MY_PROVIDER_API_KEY;
    return token ? { token, source: 'env', fingerprint: 'my-provider' } : null;
  },
  async fetch(runtime, source, { signal }) {
    const res = await fetch('https://api.example.com/quota', {
      headers: { Authorization: `Bearer ${source.token}` },
      signal,
    });
    const data = await res.json();
    return {
      adapterId: this.id,
      adapterName: this.name,
      kind: 'plan',
      status: 'ok',
      source: source.source,
      windows: [{
        id: 'fiveHour',
        shortLabel: '5时',
        shortLabelEn: '5h',
        label: '5小时窗口',
        labelEn: '5-hour window',
        usedPercent: data.used_percent,
        remainingPercent: 100 - data.used_percent,
        resetsAt: data.resets_at,
      }],
      fetchedAt: Date.now(),
    };
  },
};
```

### 方式三：其他 DSH 插件通过 Cordis 服务注册
```js
export const inject = ['quotaStatusbar'];
export function apply(ctx) {
  ctx.effect(() => ctx.quotaStatusbar.registerAdapter(myAdapter));
}
```

#### 可选：让自定义适配器的重置卡可以在插件内使用

适配器的 `fetch()` 在结果里返回 `resetCards`（`{ available, cards: [{ id, recordId, kind, resetType, grantType, expireAt, available }], canRedeem: true }`），并实现 `redeemResetCard`，额度浮层就会出现「使用」按钮：

```js
// Only reached from the UI's two-step confirmation or from an auto-redeem rule the user confirmed.
myAdapter.redeemResetCard = async (runtime, source, { cardId, resetType, grantType, requestId, signal }) => {
  // `requestId` is the idempotency key. After a failure whose outcome is unknown (timeout,
  // connection reset) a retry reuses the same value, so the provider can deduplicate it.
  await callProviderRedeem(runtime, source, { cardId, resetType, requestId });
  return { ok: true, cardId, resetType, message: '重置卡已使用', messageEn: 'Reset card redeemed' };
  // On rejection throw an error carrying a quota code, e.g. quotaError('redeem_rejected', message).
};
```

零代码的 HTTP 适配器（方式一）只展示重置卡，不提供核销。
