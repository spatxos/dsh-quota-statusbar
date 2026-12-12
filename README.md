# dsh-quota-statusbar

<p align="center">
  <img src="assets/icon-180.png" width="96" height="96" alt="dsh-quota-statusbar icon" />
</p>

DeepSeek Harness（DSH）综合用量额度与交互状态栏插件。

> **参考致谢**：本插件在状态栏模板语法与交互设计上参考了 [`MannixHu/dsh-statusbar-config`](https://github.com/MannixHu/dsh-statusbar-config) 与 [`zcode-token-usage-statusbar`](https://github.com/xhwxt/zcode-token-usage-statusbar)（及 [`ByteRax/zcode-token-usage-statusbar`](https://github.com/ByteRax/zcode-token-usage-statusbar)），针对 DeepSeek Harness 0.2.x 原生 Cordis 架构全新实现，零外部运行依赖。

## 界面预览

![实时套餐用量与余量 · 按模型自动切换](assets/screenshot-1-quota.png)

![生成速度日历热力图 · Token 与工具明细](assets/screenshot-2-speed.png)

![全量对接 42 家 DSH 供应商与 NewAPI / CPA 中转](assets/screenshot-3-providers.png)

## 安装

- **DSH 桌面端 / Web 界面**：打开 **插件 → 添加插件**，输入 `dsh-quota-statusbar`（或 `github:spatxos/dsh-quota-statusbar`）安装并启用。
- **命令行（`dsh web`）**：
  ```sh
  dsh plugin --profile web add dsh-quota-statusbar
  # 或直接从 GitHub 安装
  dsh plugin --profile web add github:spatxos/dsh-quota-statusbar
  ```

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
     - **MiniMax (`minimax`)** — Coding / Token Plan 5 小时与每周窗口
     - **Kimi (`kimi`)** — Kimi Code 订阅窗口，自动回落 Moonshot PAYG 余额
     - **GitHub Copilot (`copilot`)** — 月度高级请求额度与余量
     - **Gemini (`gemini`)** / **Grok (`grok`)** / **Antigravity (`antigravity`)** / **Oh My Pi (`oh-my-pi`)** / **WorkBuddy (`workbuddy`)** — 内置路由与本地目录检测，支持自定义端点、脚本覆写与零代码 HTTP 拓展
   - **缺 Key 明确提示**：拉取额度前会先检查对应凭据；未配置时胶囊显示「待配置」，浮层会直接列出需要填写的 `QUOTA_*` 凭据名、可用的环境变量名以及该厂家的获取方式（例如 `未配置 MiniMax 凭据（凭据名 QUOTA_MINIMAX_API_KEY），或设置环境变量 $MINIMAX_API_KEY / $MINIMAX_CODING_API_KEY…`）。
3. **精简不拥挤的可点击底部交互状态栏 & 模板引擎**
   - 默认以更高优先级自动接管并隐藏 DSH 原生 `activity` / `usage` 与旧 `stats` 统计行，彻底消除底部重复拥挤。
   - 默认展示可按需开关的精简短胶囊（`⚡ 速度·首字` | `💬 入/出·缓存` | `⏱ 轮步·耗时` | `📅 今日` | `🔧 工具·报错` | `⚙`）：
     - **Token 速度支持「最近单次 / 会话均速」切换**（默认 **最近单次**，可在设置卡片或底部 `⚙` 一键切换，悬停提示同时显示最近单次与本会话均速）。
     - 点击 `⚡ 速度` → 打开「生成速度」仪表盘弹窗（支持最近/会话/项目/全部 × 今天/近7天/本月/全部、模型颜色点筛选、均速与模型占比分布、**本月日均生成速度月历热力图**与**请求速度趋势图**切换）。
     - 点击 `💬` / `📅` / `📁` → 打开「Token 用量明细」弹窗（总消耗、缓存命中率、模型分解与按日柱状图）。
     - 点击 `🔧` → 打开「工具调用与耗时」弹窗（总调用、失败数、成功率与工具耗时排行）。
     - 点击 `⚙` → 打开底部快捷开关浮层，即时勾选底部显示项、已用/余量口径与速度口径。
   - 也支持填写 `${变量}` 模板切换为单行自定义文本模式（兼容 `dsh-statusbar-config` 全部变量并新增 `${tpsLatest}` `${tpsAvg}` `${model}` `${provider}` `${plan}` `${quota}` `${quota5h}` `${quota7d}` `${remain5h}` `${remain7d}` `${balance}`）。
4. **统一 Agent 工具 `quota_statusbar`**
   - 与 UI 共享同一套 Host 服务逻辑，支持查询/刷新额度、列出/重载适配器及读写非敏感配置。

## 各厂家能力矩阵

| 厂家 / 适配器 | 余量 / 余额 | Token 与首字 (TTFT) | 凭据要求 |
| --- | --- | --- | --- |
| ZCode / BigModel (`zcode-bigmodel`) | ✅ 5 小时 + 本周窗口 + 套餐有效期（已实测） | ✅ 来自 DSH 会话日志 | `ZAI_CODING_CN_API_KEY` 或 ZCode 本机 OAuth |
| DeepSeek (`deepseek`) | ✅ API Key 余额 / ✅ 账号登录充值+赠送钱包（两者同时配置时按当前路由精确分流，单配其一自动回落） | ✅ | `DEEPSEEK_API_KEY` / DeepSeek 账号登录 |
| OpenRouter (`openrouter`) | ✅ `/api/v1/credits` 剩余点数 + `/api/v1/key` 限额回落 | ✅ | 自动复用 DSH `OPENROUTER_API_KEY` |
| SiliconFlow (`siliconflow`) | ✅ `/v1/user/info` 账户余额（国内站 ¥ / 国际站 $） | ✅ | `SILICONFLOW_API_KEY` |
| OpenCode / OpenCode Go (`opencode`) | ✅ 5 小时 / 每周 / 月度订阅额度 | ✅ | 自动复用 DSH `OPENCODE_API_KEY` |
| StepFun (`stepfun`) | ✅ `/step_plan/v1/usage` 月度 Credit 池与有效期 | ✅ | `STEPFUN_API_KEY` |
| Ollama Cloud (`ollama`) | ✅ `/api/balance` 套餐额度池 / 5h·7d 窗口 / 充值余额 | ✅ | `OLLAMA_API_KEY` |
| NewAPI / OneAPI / Sub2API / CPA (`custom:*` 与 DSH 自定义 API) | ✅ 内置 `newapi`（`/api/usage/token` + OpenAI 账单回落）、`sub2api`（`/v1/usage`）、`cpa`（`/quota/credentials` + `/v0/management/usage`）与 `auto` 自动探测 | ✅ | 直接复用 DSH「设置 → 模型」的 Base URL 与 API Key，或在拓展页手动配置 |
| 其余全部 DSH 第三方提供商（共 42 家：Groq / Mistral / Together / Fireworks / Cerebras / Bedrock / Azure / Vertex / NVIDIA / HuggingFace / Cloudflare / Vercel AI Gateway / Qwen Token Plan / Xiaomi MiMo / OpenAI / Anthropic API Key 等） | 🔄 自动同步 DSH 凭据与地址：若指向中转站自动探测余额；纯推理官方站展示本机 DSH 实时用量（`telemetry` 态） | ✅ | 自动复用 DSH「设置 → 模型」中对应的 `apiKeyEnv` |
| 全部 4 种 DSH 自定义模型 API 协议（`openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-ai`） | ✅ 自动复用 DSH Base URL 与 Key 探测中转余额；纯推理网关展示协议标识与本机 DSH 实时用量 | ✅ | 自动复用 DSH「设置 → 模型」配置，零重复填 Key |
| Codex (`codex`) | ✅ ChatGPT 速率窗口（需可达 `chatgpt.com`） | ✅ | `~/.codex/auth.json` 或 `QUOTA_CODEX_OAUTH_TOKEN` |
| Claude (`claude`) | ✅ Claude Pro/Max 5h/7d 窗口 | ✅ | `~/.claude/.credentials.json` 或 `QUOTA_CLAUDE_OAUTH_TOKEN` |
| MiniMax (`minimax`) | ✅ Coding/Token Plan 窗口 | ✅ | `MINIMAX_API_KEY` |
| Kimi (`kimi`) | ✅ 订阅窗口 + Moonshot PAYG 余额回落 | ✅ | `KIMI_CODING_API_KEY` / `MOONSHOT_API_KEY` |
| GitHub Copilot (`copilot`) | ✅ 月度高级请求额度 | ✅ | `QUOTA_COPILOT_TOKEN` 或 Copilot CLI 登录 |
| Gemini (`gemini`) | ✅ Gemini Code Assist OAuth 额度桶；API Key 无公开余额接口 | ✅ | Gemini CLI OAuth 或自定义端点 |
| Grok (`grok`) | ⚠️ 需自定义额度端点（xAI 推理 Key 无公开余额接口） | ✅ | 自定义端点 |
| Antigravity / Oh My Pi / WorkBuddy | ⚠️ 已检测本机目录；需自定义端点或脚本接入 | ✅ | 自定义端点 / `~/.dsh/quota-adapters/*.mjs` |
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
