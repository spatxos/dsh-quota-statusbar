/**
 * Universal adapter compiler for EVERY provider configured in DSH
 * ("Settings → Models → Add model provider"):
 *  - All 42 DSH shipped Third-Party Providers (from dsh-llm-pi-ai PROVIDER_DATA)
 *  - All 4 DSH Custom Model API wire protocols:
 *      `openai-completions`, `openai-responses`, `anthropic-messages`, `google-generative-ai`
 *
 * Behavior for any DSH-configured provider:
 *  1. Automatically reuses the provider's own DSH `apiKeyEnv` / native env & `baseURL`
 *     (zero duplicate key configuration!).
 *  2. If the provider points to a custom/relay `baseURL` (e.g. NewAPI, OneAPI, Sub2API,
 *     CPA / CLIProxyAPI, or custom OpenAI/Anthropic/Gemini gateway), auto-probes standard
 *     relay quota & billing endpoints without leaking the relay key to official domains.
 *  3. If the provider or gateway exposes no public balance/quota endpoint (e.g. Groq,
 *     Mistral, Together, Fireworks, Cerebras, Bedrock, Azure, Vertex, NVIDIA, HuggingFace,
 *     Cloudflare, Vercel AI Gateway, standard OpenAI/Anthropic/Gemini/xAI inference keys,
 *     or plain inference gateways), returns a clean `status: 'telemetry'` snapshot carrying
 *     protocol metadata + live DSH local usage telemetry (tokens, cache hit, tok/s, TTFT).
 */
import {
  buildStatusSnapshot,
  resolveFirstCredential,
  sha16,
} from './types.js';
import { compileCustomHttpAdapter } from './custom-http.js';

export const DSH_PROTOCOL_LABELS = Object.freeze({
  'openai-completions': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages',
  'google-generative-ai': 'Google Gemini',
});

/**
 * Complete catalog of all 42 third-party providers shipped in DSH `dsh-llm-pi-ai`.
 * `officialHosts` prevents misrouting a user's custom relay `baseURL` under a
 * built-in provider id (e.g. `openai` pointed at a NewAPI relay) to official domains.
 */
export const DSH_THIRD_PARTY_CATALOG = Object.freeze({
  'amazon-bedrock': { name: 'Amazon Bedrock', env: ['AWS_BEARER_TOKEN_BEDROCK', 'AWS_PROFILE', 'AWS_ACCESS_KEY_ID'], officialHosts: ['amazonaws.com'] },
  'ant-ling': { name: 'Ant Ling', env: ['ANT_LING_API_KEY'], officialHosts: ['api.ant-ling.com'] },
  'anthropic': { name: 'Anthropic', env: ['ANTHROPIC_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'], officialHosts: ['api.anthropic.com'] },
  'azure': { name: 'Azure OpenAI', env: ['AZURE_OPENAI_API_KEY'], officialHosts: ['openai.azure.com', 'cognitiveservices.azure.com'] },
  'baseten': { name: 'Baseten', env: ['BASETEN_API_KEY'], officialHosts: ['inference.baseten.co'] },
  'cerebras': { name: 'Cerebras', env: ['CEREBRAS_API_KEY'], officialHosts: ['api.cerebras.ai'] },
  'cloudflare-ai-gateway': { name: 'Cloudflare AI Gateway', env: ['CLOUDFLARE_API_KEY'], officialHosts: ['gateway.ai.cloudflare.com'] },
  'cloudflare-workers-ai': { name: 'Cloudflare Workers AI', env: ['CLOUDFLARE_API_KEY'], officialHosts: ['api.cloudflare.com'] },
  'deepseek': { name: 'DeepSeek', env: ['DEEPSEEK_API_KEY'], officialHosts: ['api.deepseek.com'] },
  'fireworks': { name: 'Fireworks AI', env: ['FIREWORKS_API_KEY'], officialHosts: ['api.fireworks.ai'] },
  'github-copilot': { name: 'GitHub Copilot', env: ['COPILOT_GITHUB_TOKEN', 'GITHUB_COPILOT_TOKEN'], officialHosts: ['api.individual.githubcopilot.com', 'api.githubcopilot.com', 'api.github.com'] },
  'google': { name: 'Google Gemini', env: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], officialHosts: ['generativelanguage.googleapis.com'] },
  'google-vertex': { name: 'Google Vertex AI', env: ['GOOGLE_CLOUD_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS'], officialHosts: ['aiplatform.googleapis.com'] },
  'groq': { name: 'Groq', env: ['GROQ_API_KEY'], officialHosts: ['api.groq.com'] },
  'huggingface': { name: 'Hugging Face', env: ['HF_TOKEN'], officialHosts: ['router.huggingface.co', 'api-inference.huggingface.co'] },
  'kimi-coding': { name: 'Kimi Coding', env: ['KIMI_API_KEY', 'KIMI_CODING_API_KEY'], officialHosts: ['api.kimi.com'] },
  'meta': { name: 'Meta AI', env: ['META_API_KEY'], officialHosts: ['api.meta.ai'] },
  'minimax': { name: 'MiniMax (Global)', env: ['MINIMAX_API_KEY'], officialHosts: ['api.minimax.io'] },
  'minimax-cn': { name: 'MiniMax (CN)', env: ['MINIMAX_CN_API_KEY', 'MINIMAX_API_KEY'], officialHosts: ['api.minimaxi.com', 'api.minimax.cn'] },
  'mistral': { name: 'Mistral AI', env: ['MISTRAL_API_KEY'], officialHosts: ['api.mistral.ai'] },
  'moonshotai': { name: 'Moonshot AI (Global)', env: ['MOONSHOT_API_KEY'], officialHosts: ['api.moonshot.ai'] },
  'moonshotai-cn': { name: 'Moonshot AI (CN)', env: ['MOONSHOT_API_KEY'], officialHosts: ['api.moonshot.cn'] },
  'nvidia': { name: 'NVIDIA NIM', env: ['NVIDIA_API_KEY'], officialHosts: ['integrate.api.nvidia.com'] },
  'openai': { name: 'OpenAI', env: ['OPENAI_API_KEY'], officialHosts: ['api.openai.com'] },
  'openai-codex': { name: 'OpenAI Codex', env: ['CODEX_OAUTH_TOKEN'], officialHosts: ['chatgpt.com'] },
  'opencode': { name: 'OpenCode', env: ['OPENCODE_API_KEY'], officialHosts: ['opencode.ai'] },
  'opencode-go': { name: 'OpenCode Go', env: ['OPENCODE_API_KEY'], officialHosts: ['opencode.ai'] },
  'openrouter': { name: 'OpenRouter', env: ['OPENROUTER_API_KEY'], officialHosts: ['openrouter.ai'] },
  'qwen-token-plan': { name: 'Qwen Token Plan', env: ['QWEN_TOKEN_PLAN_API_KEY'], officialHosts: ['aliyuncs.com'] },
  'qwen-token-plan-cn': { name: 'Qwen Token Plan (CN)', env: ['QWEN_TOKEN_PLAN_CN_API_KEY'], officialHosts: ['aliyuncs.com'] },
  'qwen-token-plan-individual': { name: 'Qwen Token Plan (Individual)', env: ['QWEN_TOKEN_PLAN_API_KEY'], officialHosts: ['aliyuncs.com'] },
  'radius': { name: 'Radius', env: ['RADIUS_API_KEY'], officialHosts: ['radius.pi.dev'] },
  'together': { name: 'Together AI', env: ['TOGETHER_API_KEY'], officialHosts: ['api.together.ai'] },
  'typesafe': { name: 'Typesafe', env: ['TYPESAFE_API_KEY'], officialHosts: [] },
  'vercel-ai-gateway': { name: 'Vercel AI Gateway', env: ['AI_GATEWAY_API_KEY'], officialHosts: ['ai-gateway.vercel.sh'] },
  'xai': { name: 'xAI (Grok)', env: ['XAI_API_KEY'], officialHosts: ['api.x.ai'] },
  'xiaomi': { name: 'Xiaomi MiMo', env: ['XIAOMI_API_KEY'], officialHosts: ['api.xiaomimimo.com'] },
  'xiaomi-token-plan-ams': { name: 'Xiaomi Token Plan (AMS)', env: ['XIAOMI_TOKEN_PLAN_AMS_API_KEY'], officialHosts: ['xiaomimimo.com'] },
  'xiaomi-token-plan-cn': { name: 'Xiaomi Token Plan (CN)', env: ['XIAOMI_TOKEN_PLAN_CN_API_KEY'], officialHosts: ['xiaomimimo.com'] },
  'xiaomi-token-plan-sgp': { name: 'Xiaomi Token Plan (SGP)', env: ['XIAOMI_TOKEN_PLAN_SGP_API_KEY'], officialHosts: ['xiaomimimo.com'] },
  'zai': { name: 'Z.ai', env: ['ZAI_API_KEY'], officialHosts: ['api.z.ai'] },
  'zai-coding-cn': { name: 'Z.ai Coding (CN)', env: ['ZAI_CODING_CN_API_KEY'], officialHosts: ['open.bigmodel.cn', 'bigmodel.cn'] },
});

/** Strip wrapper prefixes added by vision/bridge plugins such as `@liustack/modlens`. */
export function canonicalDshProviderId(providerId) {
  const s = String(providerId || '').trim();
  if (s.startsWith('modlens-')) return s.slice('modlens-'.length);
  return s;
}

export function extractHostname(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isLoopbackHost(host) {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

function hostMatchesList(host, allowed) {
  if (!host || !Array.isArray(allowed) || allowed.length === 0) return false;
  return allowed.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

const DSH_NATIVE_DEEPSEEK_ROUTES = new Set(['deepseek-account', 'deepseek-official']);

/**
 * Detect if a DSH-configured provider points to a non-official custom/relay `baseURL`,
 * or is a hand-declared Custom Model API (not in the 42 built-in providers).
 */
export function isCustomRelayProfile(dshProfile) {
  if (!dshProfile || !dshProfile.provider) return false;
  if (dshProfile.settingsNs && dshProfile.settingsNs !== 'llm-pi-ai') return false;
  const canonical = canonicalDshProviderId(dshProfile.provider);
  if (DSH_NATIVE_DEEPSEEK_ROUTES.has(canonical)) return false;
  const catalogEntry = DSH_THIRD_PARTY_CATALOG[canonical];
  if (!catalogEntry) return true; // Hand-declared Custom Model API!
  const customHost = extractHostname(dshProfile.baseURL);
  if (!customHost) return false; // Using catalog default URL
  if (catalogEntry.officialHosts.length === 0) return true;
  return !hostMatchesList(customHost, catalogEntry.officialHosts);
}

/** Map a known official hostname (even inside a Custom Model API!) to a built-in quota adapter id. */
export function officialAdapterIdForHost(host) {
  if (!host) return null;
  if (host === 'open.bigmodel.cn' || host === 'bigmodel.cn' || host === 'api.z.ai') return 'zcode-bigmodel';
  if (host === 'api.deepseek.com') return 'deepseek';
  if (host === 'openrouter.ai') return 'openrouter';
  if (host === 'api.siliconflow.cn' || host === 'api.siliconflow.com') return 'siliconflow';
  if (host === 'api.minimaxi.com' || host === 'api.minimax.cn' || host === 'api.minimax.io') return 'minimax';
  if (host === 'api.kimi.com' || host === 'api.moonshot.cn' || host === 'api.moonshot.ai') return 'kimi';
  if (host === 'opencode.ai') return 'opencode';
  if (host === 'api.stepfun.com') return 'stepfun';
  if (host === 'ollama.com') return 'ollama';
  return null;
}

/**
 * Build a live QuotaAdapter dynamically for ANY DSH-configured Third-Party Provider
 * or Custom Model API (`openai-completions`, `openai-responses`, `anthropic-messages`,
 * `google-generative-ai`).
 */
export function compileDshProviderAdapter(dshProfile) {
  const providerId = String(dshProfile.provider || '').trim();
  const canonical = canonicalDshProviderId(providerId);
  const catalogEntry = DSH_THIRD_PARTY_CATALOG[canonical] || null;
  const displayName = dshProfile.displayName || catalogEntry?.name || providerId;
  const baseUrl = String(dshProfile.baseURL || dshProfile.defaultBaseURL || '').trim().replace(/\/+$/, '');
  const baseHost = extractHostname(baseUrl);
  const apiProtocol = String(dshProfile.api || '').trim();
  const protocolLabel = DSH_PROTOCOL_LABELS[apiProtocol] || apiProtocol || (catalogEntry ? 'Third-party provider' : 'Custom API');
  const isCustomApi = !catalogEntry;
  const isCustomRelay = isCustomRelayProfile(dshProfile);

  const envRefs = [...new Set([
    dshProfile.apiKeyEnv,
    ...(Array.isArray(dshProfile.nativeAuth?.env) ? dshProfile.nativeAuth.env : []),
    ...(catalogEntry?.env || []),
  ].filter(Boolean))];
  const primaryRef = dshProfile.apiKeyEnv || envRefs[0] || `QUOTA_DSH_${canonical.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_KEY`;

  return {
    id: `dsh:${providerId}`,
    dshProviderId: providerId,
    name: displayName,
    shortName: displayName.slice(0, 14),
    category: isCustomRelay ? 'balance' : 'plan',
    tier: isCustomApi ? 'custom' : 'official',
    isDshDynamic: true,
    apiProtocol,
    protocolLabel,
    baseUrl,
    credentialRef: primaryRef,
    defaultEnvRefs: envRefs,
    description: isCustomApi
      ? `DSH 自定义模型 API [${protocolLabel}] → ${baseUrl || '(未设地址)'}`
      : `DSH 第三方供应商 [${displayName}]${baseHost ? ` (${baseHost})` : ''}`,
    descriptionEn: isCustomApi
      ? `DSH Custom Model API [${protocolLabel}] → ${baseUrl || '(no URL)'}`
      : `DSH Third-party provider [${displayName}]${baseHost ? ` (${baseHost})` : ''}`,
    setupHintZh: envRefs.length
      ? `在 DSH「设置 → 模型 → ${displayName}」填写对应 API Key（${envRefs[0]}）即可自动生效。`
      : `在 DSH「设置 → 模型 → ${displayName}」完成凭据配置即可生效。`,
    setupHintEn: envRefs.length
      ? `Configure ${envRefs[0]} under DSH Settings → Models → ${displayName}.`
      : `Configure credentials under DSH Settings → Models → ${displayName}.`,

    match({ providerId: p = '' }) {
      const pClean = canonicalDshProviderId(p);
      if (p === providerId || pClean === canonical) return isCustomRelay ? 105 : 88;
      return 0;
    },

    async resolveSource(runtime) {
      const override = runtime.settings.providerOverrides?.[this.id] || {};
      const effUrl = (override.baseUrl || baseUrl).replace(/\/+$/, '');
      const effHost = extractHostname(effUrl);
      // Security boundary: if override.baseUrl redirects to a different host than the
      // configured DSH provider profile / official catalog hosts, never send DSH's own
      // provider API key there — only allow QUOTA_* plugin-scoped credential refs.
      const allowedHosts = [
        ...(baseHost ? [baseHost] : []),
        ...(Array.isArray(catalogEntry?.officialHosts) ? catalogEntry.officialHosts : []),
      ];
      const sameOriginOverride = !override.baseUrl
        || (effHost && (effHost === baseHost || hostMatchesList(effHost, allowedHosts)));
      const refs = sameOriginOverride
        ? [override.credentialRef, ...envRefs, primaryRef].filter(Boolean)
        : [override.credentialRef].filter(Boolean);
      const cred = await resolveFirstCredential(runtime, refs);

      if (!cred) {
        // Local loopback custom APIs (e.g. Ollama / vLLM / local CPA on 127.0.0.1) may run without an API key
        if (effHost && isLoopbackHost(effHost)) {
          return {
            token: '',
            baseUrl: effUrl,
            baseHost: effHost,
            source: `dsh-local (${effHost})`,
            fingerprint: `dsh:${providerId}:local:${sha16(effUrl)}`,
          };
        }
        return null;
      }

      return {
        token: cred.token,
        baseUrl: effUrl,
        baseHost: effHost,
        source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
        fingerprint: `dsh:${providerId}:${cred.fingerprint}:${sha16(effUrl)}`,
      };
    },

    async fetch(runtime, source, { signal, matchCtx } = {}) {
      const now = runtime.now ? runtime.now() : Date.now();
      const effUrl = source.baseUrl;
      const effHost = source.baseHost;

      // 1. If this custom/relay URL is a custom relay (non-official host or custom API) with an HTTP(S) URL,
      //    auto-probe NewAPI / OpenAI Billing / Sub2API / CPA automatically!
      if (effUrl && isCustomRelay) {
        const probeAdapter = compileCustomHttpAdapter({
          id: `dsh-${providerId}`,
          name: displayName,
          protocol: isLoopbackHost(effHost) ? 'cpa' : 'auto',
          kind: 'balance',
          matchPattern: '',
          url: effUrl,
          method: 'GET',
          authHeader: 'Authorization',
          authPrefix: 'Bearer ',
          credentialRef: primaryRef,
          paths: {},
          note: `已自动同步 DSH 模型供应商「${displayName}」(${protocolLabel}) 的地址与凭据。单击胶囊立即刷新。`,
        });
        try {
          const relaySnap = await probeAdapter.fetch(runtime, {
            token: source.token,
            source: source.source,
            fingerprint: source.fingerprint,
          }, { signal, matchCtx });
          if (relaySnap && relaySnap.status === 'ok') {
            return {
              ...relaySnap,
              adapterId: this.id,
              adapterName: displayName,
              shortName: this.shortName,
              protocolLabel,
            };
          }
        } catch (err) {
          // Only bubble up real auth_failed if we explicitly hit an auth error on a relay;
          // unsupported/404/parse_error gracefully falls through to DSH local telemetry!
          if (err?.quotaCode === 'auth_failed') throw err;
        }
      }

      // 2. Graceful DSH Telemetry Fallback (covers all 25+ PAYG third-party providers like Groq/Mistral/
      //    Together/Fireworks/Bedrock/Azure/Vertex/NVIDIA/Cloudflare/Vercel/OpenAI/Anthropic API key
      //    AND any custom OpenAI/Anthropic/Gemini API gateway that has no billing endpoint!)
      let telemetry = null;
      if (typeof runtime.getProviderTelemetry === 'function') {
        try {
          telemetry = await runtime.getProviderTelemetry(providerId);
        } catch {}
      }

      return buildStatusSnapshot(this, {
        status: 'telemetry',
        kind: 'telemetry',
        source: source.source,
        plan: {
          productName: displayName,
          version: protocolLabel,
          level: '',
          validEnd: '',
          renewAt: '',
        },
        coverage: `${displayName}${effHost ? ` · ${effHost}` : ''}`,
        coverageEn: `${displayName}${effHost ? ` · ${effHost}` : ''}`,
        statusMessage: '该供应商 / 自定义 API 未公开余额查询接口，当前展示本机 DSH 实时统计用量',
        statusMessageEn: 'This provider / custom API exposes no public balance endpoint; showing live local DSH usage telemetry',
        note: '该供应商无公开余额接口，Token、首字延迟与生成速度均由 DSH 实时统计；如中转网关支持自定义余额地址，可在「插件设置 → 拓展适配器」覆盖端点。',
        noteEn: 'No public balance API exposed; tokens, TTFT, and tok/s are tracked locally by DSH. Override an endpoint in Settings → Extensions if your gateway provides one.',
        fetchedAt: now,
        telemetry: {
          protocol: apiProtocol || (isCustomApi ? 'custom' : 'builtin'),
          protocolLabel,
          baseHost: effHost,
          todayTokens: telemetry?.todayTokens ?? 0,
          todayRequests: telemetry?.todayRequests ?? 0,
          totalTokens: telemetry?.totalTokens ?? 0,
          totalRequests: telemetry?.totalRequests ?? 0,
          avgTps: telemetry?.avgTps ?? null,
          avgTtftMs: telemetry?.avgTtftMs ?? null,
          cacheHitPercent: telemetry?.cacheHitPercent ?? null,
        },
      });
    },
  };
}
