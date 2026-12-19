/**
 * Built-in extensible provider adapters for:
 *   DeepSeek, Codex (OpenAI/ChatGPT), Claude (Anthropic), Gemini (Google),
 *   Grok (xAI), MiniMax, Kimi (Moonshot / Kimi Code), Antigravity,
 *   Oh My Pi, WorkBuddy, and GitHub Copilot.
 *
 * Each adapter implements the uniform QuotaAdapter contract:
 *   { id, name, shortName, category, tier, credentialRef, defaultEnvRefs,
 *     match({ providerId, modelId }), resolveSource(runtime, opts), fetch(runtime, source, opts) }
 *
 * Adapters with public or verified CLI OAuth/balance endpoints query live data
 * directly; adapters whose ecosystems do not expose a universal public balance
 * API still provide first-class model routing, local installation detection,
 * and configurable endpoint/credential overrides so users can extend them cleanly.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildStatusSnapshot,
  clampPct,
  classifyRateWindow,
  fetchJson,
  makeWindow,
  normalizeResetMs,
  ownDshApiKeyEnv,
  quotaError,
  resolveFirstCredential,
  round1,
  round2,
  sha16,
  toNumber,
} from './types.js';
import { antigravityAdapter } from './antigravity.js';
import { ohMyPiAdapter, workbuddyAdapter } from './local-tools.js';

/**
 * Local DSH usage block shared by adapters that have no public quota API (API-key
 * only plans) or that fall back to telemetry for a key without a subscription.
 */
async function localTelemetry(runtime, providerId, protocol = 'openai-completions', protocolLabel = 'OpenAI Chat Completions', baseHost = '') {
  let tel = null;
  try { tel = await runtime.getProviderTelemetry?.(providerId); } catch {}
  return {
    protocol,
    protocolLabel,
    baseHost,
    todayTokens: tel?.todayTokens ?? 0,
    todayRequests: tel?.todayRequests ?? 0,
    totalTokens: tel?.totalTokens ?? 0,
    totalRequests: tel?.totalRequests ?? 0,
    avgTps: tel?.avgTps ?? null,
    avgTtftMs: tel?.avgTtftMs ?? null,
    cacheHitPercent: tel?.cacheHitPercent ?? null,
  };
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/** Check whether an optional custom baseUrl stays within the vendor's official hosts. */
function isOfficialBaseUrl(rawUrl, officialHosts) {
  if (!rawUrl || !String(rawUrl).trim()) return true;
  try {
    const h = new URL(rawUrl).hostname.toLowerCase();
    return officialHosts.some((allowed) => h === allowed || h.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

/** Strict hostname match helper (avoids substring spoofing like `https://evil.com/?minimax.io`). */
function urlMatchesHostSuffix(rawUrl, suffixes) {
  if (!rawUrl || !String(rawUrl).trim()) return false;
  try {
    const h = new URL(String(rawUrl).trim()).hostname.toLowerCase();
    return suffixes.some((suffix) => h === suffix || h.endsWith(`.${suffix}`));
  } catch {
    return false;
  }
}

function parseCurrency(val, hint = 'CNY') {
  const n = toNumber(val);
  if (n !== null) return { amount: round2(n), currency: hint };
  if (typeof val === 'string') {
    const m = /^\s*([¥$€£]|CNY|USD|EUR)?\s*([+-]?\d+(?:\.\d+)?)\s*(CNY|USD|EUR)?\s*$/i.exec(val);
    if (m) {
      const sym = m[1] || m[3] || hint;
      const currency = sym === '¥' ? 'CNY' : sym === '$' ? 'USD' : sym.toUpperCase();
      return { amount: round2(Number(m[2])), currency };
    }
  }
  return null;
}

/* ============================================================================
 * 1. DeepSeek (API-key balance + signed-in account wallet balance)
 * ========================================================================== */
function sumWallets(wallets) {
  const map = new Map();
  for (const wallet of wallets || []) {
    const amount = toNumber(wallet?.balance);
    if (amount === null) continue;
    const currency = wallet?.currency === 'USD' ? 'USD' : 'CNY';
    map.set(currency, round2((map.get(currency) || 0) + amount));
  }
  return map;
}

async function fetchDeepSeekAccountBalance(runtime, now, adapter) {
  const fail = (statusMessage, statusMessageEn, reason) => buildStatusSnapshot(adapter, {
    status: 'unconfigured',
    kind: 'balance',
    statusMessage,
    statusMessageEn,
    source: reason ? `deepseek-account (${reason})` : 'deepseek-account',
    fetchedAt: now,
  });

  if (typeof runtime.getDeepSeekAccountBalance !== 'function') {
    return fail(
      '当前 DSH 未提供 DeepSeek 账号余额服务；请绑定 DEEPSEEK_API_KEY 查看 API 余额',
      'This DSH build exposes no DeepSeek account balance service; bind DEEPSEEK_API_KEY to view API balance',
      'service_unavailable',
    );
  }

  let result;
  try {
    result = await runtime.getDeepSeekAccountBalance();
  } catch (err) {
    result = { available: false, reason: String(err?.code || err?.message || 'error').slice(0, 80) };
  }

  if (!result || !result.available) {
    const reason = result?.reason || 'failed';
    if (reason === 'signed_out') {
      return fail(
        'DeepSeek 账号尚未登录：请先在「设置 → 账户」登录 DeepSeek，或在插件设置中绑定 DEEPSEEK_API_KEY',
        'DeepSeek account is signed out: sign in from Settings → Account, or bind DEEPSEEK_API_KEY in plugin settings',
        reason,
      );
    }
    return fail(
      `DeepSeek 账号余额查询失败（${reason}）：请确认账号已登录，或绑定 DEEPSEEK_API_KEY 查看 API 余额`,
      `DeepSeek account balance query failed (${reason}): verify the account sign-in or bind DEEPSEEK_API_KEY`,
      reason,
    );
  }

  const recharge = sumWallets(result.wallets);
  const bonus = sumWallets(result.bonusWallets);
  const currencies = [...new Set([...recharge.keys(), ...bonus.keys()])];
  if (currencies.length === 0) {
    return fail(
      'DeepSeek 账号余额返回为空；请绑定 DEEPSEEK_API_KEY 查看 API 余额',
      'DeepSeek account returned no wallet balances; bind DEEPSEEK_API_KEY to view API balance',
      'empty',
    );
  }

  const primaryCurrency = currencies.includes('CNY') ? 'CNY' : currencies[0];
  const rechargeAmount = recharge.get(primaryCurrency) || 0;
  const bonusAmount = bonus.get(primaryCurrency) || 0;
  const totalAmount = round2(rechargeAmount + bonusAmount);
  const parts = [];
  if (rechargeAmount > 0) parts.push({ label: '充值', labelEn: 'Top-up', amount: rechargeAmount });
  if (bonusAmount > 0) parts.push({ label: '赠送', labelEn: 'Bonus', amount: bonusAmount });

  return buildStatusSnapshot(adapter, {
    status: 'ok',
    kind: 'balance',
    source: 'deepseek-account',
    balance: { amount: totalAmount, currency: primaryCurrency, parts },
    coverage: 'DeepSeek 账号（登录态）全部模型',
    coverageEn: 'All models under the signed-in DeepSeek account',
    note: '余额来自 DeepSeek 账号登录态（充值 + 赠送），不是 API Key 余额。点击胶囊立即刷新。',
    noteEn: 'Balance comes from the signed-in DeepSeek account (top-up + bonus), not the API-key balance. Click chip to refresh.',
    fetchedAt: now,
  });
}

export const deepseekAdapter = {
  id: 'deepseek',
  name: 'DeepSeek',
  shortName: 'DeepSeek',
  category: 'balance',
  tier: 'official',
  credentialRef: 'QUOTA_DEEPSEEK_API_KEY',
  defaultEnvRefs: ['DEEPSEEK_API_KEY', 'DEEPSEEK_BALANCE_API_KEY'],
  setupHintZh: '也可直接在 DSH 登录 DeepSeek 账号，插件会读取账号充值/赠送钱包余额。',
  setupHintEn: 'Or sign in to a DeepSeek account in DSH; the plugin reads the account top-up/bonus wallet balance.',
  description: 'DeepSeek 余额查询：API Key 余额，或已登录账号的充值+赠送钱包余额',
  descriptionEn: 'DeepSeek balance from the API key, or the signed-in account top-up + bonus wallets',

  match({ providerId = '', modelId = '' }) {
    const p = String(providerId || '').toLowerCase();
    const m = String(modelId || '').toLowerCase();
    if (/deepseek/.test(p)) return 95;
    if (/^deepseek[-_.]/.test(m)) return 85;
    return 0;
  },

  async resolveSource(runtime, { matchCtx = {} } = {}) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    const dshProfile = runtime.getDshProviderProfile?.(matchCtx.providerId);
    const official = isOfficialBaseUrl(override.baseUrl, ['api.deepseek.com']);
    const dshKeyEnv = official && dshProfile && /deepseek/i.test(String(dshProfile.provider || '') + String(dshProfile.baseURL || ''))
      ? dshProfile.apiKeyEnv
      : null;
    const refs = official
      ? [override.credentialRef, dshKeyEnv, this.credentialRef, ...this.defaultEnvRefs].filter(Boolean)
      : [override.credentialRef, this.credentialRef].filter(Boolean);
    const providerLower = String(matchCtx.providerId || '').toLowerCase();
    const isAccountRoute = providerLower.includes('account');
    const isExplicitApiKeyRoute = Boolean(providerLower) && !isAccountRoute && providerLower.includes('deepseek');

    const cred = await resolveFirstCredential(runtime, refs);
    const hasAccountService = typeof runtime.getDeepSeekAccountBalance === 'function';

    // 1. Explicit DeepSeek Account route (e.g. deepseek-account / modlens-deepseek-account):
    //    ALWAYS route to the signed-in DeepSeek Account wallet even when DEEPSEEK_API_KEY is also set!
    if (isAccountRoute) {
      return {
        mode: 'account',
        hasFallbackApiKey: Boolean(cred),
        source: 'deepseek-account',
        fingerprint: 'deepseek-account',
      };
    }

    // 2. Explicit API-key route (e.g. deepseek-official / deepseek):
    //    Prefer DEEPSEEK_API_KEY; if missing, surface a clear hint (noting if account login is available).
    if (isExplicitApiKeyRoute) {
      if (cred) {
        return {
          mode: 'apikey',
          token: cred.token,
          source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
          fingerprint: cred.fingerprint,
          baseUrl: (override.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, ''),
        };
      }
      if (hasAccountService) {
        try {
          const acct = await runtime.getDeepSeekAccountBalance();
          if (acct?.available) {
            return {
              mode: 'missing_apikey_with_account',
              source: 'none',
              fingerprint: 'deepseek-missing-apikey-acct-ready',
            };
          }
        } catch {}
      }
      return null;
    }

    // 3. Generic / manual peek / Settings test (no explicit providerId):
    //    Use API key if configured, otherwise seamlessly fall back to signed-in DeepSeek Account!
    if (cred) {
      return {
        mode: 'apikey',
        token: cred.token,
        source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
        fingerprint: cred.fingerprint,
        baseUrl: (override.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, ''),
      };
    }
    if (hasAccountService) {
      try {
        const acct = await runtime.getDeepSeekAccountBalance();
        if (acct?.available) {
          return {
            mode: 'account',
            prefetchedAccount: acct,
            source: 'deepseek-account',
            fingerprint: 'deepseek-account',
          };
        }
      } catch {}
    }
    return null;
  },

  /** Detection-only probe for the settings list: reports API key, account login, or BOTH when ready. */
  async detectSource(runtime) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    const refs = [override.credentialRef, this.credentialRef, ...this.defaultEnvRefs].filter(Boolean);
    const cred = await resolveFirstCredential(runtime, refs);
    const sources = [];
    if (cred) {
      sources.push(cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`);
    }
    let accountSignedOut = false;
    if (typeof runtime.getDeepSeekAccountBalance === 'function') {
      try {
        const account = await runtime.getDeepSeekAccountBalance();
        if (account?.available) sources.push('deepseek-account');
        else if (account?.reason === 'signed_out') accountSignedOut = true;
      } catch {}
    }
    if (sources.length > 0) {
      return {
        source: sources.join(' + '),
        fingerprint: sources.join('|'),
      };
    }
    if (accountSignedOut) return null;
    return null;
  },

  async fetch(runtime, source, { signal } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    if (source.mode === 'missing_apikey_with_account') {
      return buildStatusSnapshot(this, {
        status: 'unconfigured',
        kind: 'balance',
        statusMessage: '当前模型走 DeepSeek API Key 路由，尚未配置 DEEPSEEK_API_KEY（已检测到你已登录 DeepSeek 账号，可切换到 deepseek-account 路由直接查看账号余额，或在插件设置中绑定 QUOTA_DEEPSEEK_API_KEY）',
        statusMessageEn: 'Current model uses the DeepSeek API-key route but DEEPSEEK_API_KEY is unset (your DeepSeek Account is signed in — switch to deepseek-account to view account balance, or bind QUOTA_DEEPSEEK_API_KEY)',
        source: 'none',
        fetchedAt: now,
      });
    }
    if (source.mode === 'account') {
      if (source.prefetchedAccount) {
        return fetchDeepSeekAccountBalance({ ...runtime, getDeepSeekAccountBalance: async () => source.prefetchedAccount }, now, this);
      }
      const res = await fetchDeepSeekAccountBalance(runtime, now, this);
      if (res.status !== 'ok' && source.hasFallbackApiKey) {
        res.statusMessage += '（已检测到 DEEPSEEK_API_KEY，也可切换到 deepseek-official 路由使用 API Key 余额）';
        res.statusMessageEn += ' (DEEPSEEK_API_KEY is configured — you can also switch to deepseek-official for API-key balance)';
      }
      return res;
    }
    const body = await fetchJson(`${source.baseUrl}/user/balance`, {
      headers: { authorization: `Bearer ${source.token}` },
      signal,
      fetchImpl: runtime.fetchImpl,
    });
    const infos = Array.isArray(body?.balance_infos) ? body.balance_infos : [];
    if (!infos.length) {
      if (body?.is_available === false) {
        return buildStatusSnapshot(this, {
          status: 'ok',
          kind: 'balance',
          source: source.source,
          balance: { amount: 0, currency: 'CNY' },
          coverage: 'DeepSeek API 账号余额',
          coverageEn: 'DeepSeek API account balance',
          note: '余额属于当前 DeepSeek API 账号，所有模型共用。单击胶囊立即刷新。',
          noteEn: 'Balance belongs to the DeepSeek API account across all models. Click chip to refresh.',
          fetchedAt: now,
        });
      }
      throw quotaError('parse_error', 'DeepSeek response missing balance_infos');
    }
    const parsed = infos
      .map((x) => {
        const total = parseCurrency(x.total_balance, x.currency || 'CNY');
        const granted = parseCurrency(x.granted_balance, x.currency || 'CNY');
        const topped = parseCurrency(x.topped_up_balance, x.currency || 'CNY');
        if (!total) return null;
        return { currency: x.currency || total.currency, total, granted, topped };
      })
      .filter(Boolean);
    if (!parsed.length) throw quotaError('parse_error', 'DeepSeek balance_infos unparsable');
    const best = parsed.sort((a, b) => b.total.amount - a.total.amount)[0];
    const parts = [];
    if (best.granted && best.granted.amount > 0) {
      parts.push({ label: '赠送', labelEn: 'Granted', amount: best.granted.amount });
      parts.push({
        label: '充值',
        labelEn: 'Topped up',
        amount: best.topped ? best.topped.amount : round2(Math.max(0, best.total.amount - best.granted.amount)),
      });
    }
    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: 'balance',
      source: source.source,
      balance: {
        amount: best.total.amount,
        currency: best.currency || 'CNY',
        parts,
      },
      coverage: 'DeepSeek API 全部模型',
      coverageEn: 'All DeepSeek API models',
      note: '余额属于当前 DeepSeek API Key 账号。单击胶囊立即刷新，悬停仅查看详情。',
      noteEn: 'Account-level balance shared by all models. Click chip to refresh; hover previews details.',
      fetchedAt: now,
    });
  },
};

/* ============================================================================
 * 2. Codex (OpenAI / ChatGPT Codex CLI — ~/.codex/auth.json)
 * ========================================================================== */
const CODEX_TIER_LABELS = {
  free: 'Free',
  go: 'Go',
  plus: 'Plus',
  pro: 'Pro',
  team: 'Team',
  business: 'Business',
  enterprise: 'Enterprise',
  edu: 'Edu',
};

function parseJwtAuthClaims(idToken) {
  if (typeof idToken !== 'string' || !idToken.includes('.')) return null;
  try {
    const payload = idToken.split('.')[1];
    const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const auth = json?.['https://api.openai.com/auth'];
    if (!auth || typeof auth !== 'object') return null;
    const planType = typeof auth.chatgpt_plan_type === 'string' ? auth.chatgpt_plan_type.trim().toLowerCase() : '';
    const activeUntil = typeof auth.chatgpt_subscription_active_until === 'string'
      ? auth.chatgpt_subscription_active_until.slice(0, 10)
      : '';
    return { planType, activeUntil };
  } catch {
    return null;
  }
}

function formatCodexTier(raw) {
  const k = String(raw || '').trim().toLowerCase();
  if (!k) return { tier: '', tierLabel: '' };
  return { tier: k, tierLabel: CODEX_TIER_LABELS[k] || (k[0].toUpperCase() + k.slice(1)) };
}

/**
 * Add per-credit status and expiry (read-only) from
 * `GET /backend-api/wham/rate-limit-reset-credits` to the summary counts.
 */
export function enrichCodexResetCards(summary, detail, now = Date.now()) {
  const list = (Array.isArray(detail?.credits) ? detail.credits : []).filter((c) => c && typeof c === 'object');
  const expiryOf = (c) => (c.expires_at ? Date.parse(c.expires_at) : NaN);
  const usable = list.filter((c) => c.status === 'available' && expiryOf(c) > now);
  const weekAgo = now - 7 * 86_400_000;
  const recentlyExpired = list.map(expiryOf).filter((ms) => Number.isFinite(ms) && ms <= now && ms >= weekAgo).sort((a, b) => b - a);
  return {
    ...summary,
    canRedeem: usable.some((c) => Boolean(c.id)),
    nextExpireAt: usable.length ? Math.min(...usable.map(expiryOf)) : summary.nextExpireAt,
    recentExpiredCount: recentlyExpired.length,
    latestExpiredAt: recentlyExpired[0] ?? null,
    cards: list.map((c) => {
      const id = String(c.id || '');
      const exp = expiryOf(c);
      const available = c.status === 'available' && exp > now;
      return {
        id,
        recordId: id,
        resetType: String(c.reset_type || 'CODEX'),
        label: String(c.reset_type || ''),
        available,
        resetsLeft: available ? 1 : 0,
        expiresAt: Number.isFinite(exp) ? exp : null,
        status: String(c.status || ''),
      };
    }),
  };
}

export const codexAdapter = {
  id: 'codex',
  name: 'Codex (OpenAI)',
  shortName: 'Codex',
  category: 'plan',
  tier: 'beta',
  credentialRef: 'QUOTA_CODEX_OAUTH_TOKEN',
  defaultEnvRefs: ['CODEX_OAUTH_TOKEN', 'CHATGPT_ACCESS_TOKEN'],
  description: 'OpenAI Codex / ChatGPT Plus·Pro·Team 动态窗口额度（自动区分 Plus 5h+周 / Pro 单周等，读取 ~/.codex/auth.json）',
  descriptionEn: 'OpenAI Codex / ChatGPT Plus/Pro/Team dynamic windows (distinguishes Plus 5h+7d vs Pro 7d-only via ~/.codex/auth.json)',
  setupHintZh: '可先运行 codex login，插件会自动读取 ~/.codex/auth.json 并识别 Plus/Pro/Team 等级。',
  setupHintEn: 'Run codex login first; the plugin auto-reads ~/.codex/auth.json and detects Plus/Pro/Team tier.',

  match({ providerId = '', modelId = '' }) {
    const p = String(providerId || '').toLowerCase();
    const m = String(modelId || '').toLowerCase();
    if (/codex|chatgpt/.test(p)) return 95;
    if (/codex/.test(m)) return 92;
    return 0;
  },

  async resolveSource(runtime) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    const official = isOfficialBaseUrl(override.baseUrl, ['chatgpt.com']);
    const refs = official
      ? [override.credentialRef, this.credentialRef, ...this.defaultEnvRefs].filter(Boolean)
      : [override.credentialRef, this.credentialRef].filter(Boolean);
    const cred = await resolveFirstCredential(runtime, refs);
    if (cred) {
      return {
        token: cred.token,
        accountId: override.extra?.accountId || '',
        jwtClaims: null,
        source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
        fingerprint: cred.fingerprint,
        baseUrl: (override.baseUrl || 'https://chatgpt.com').replace(/\/+$/, ''),
      };
    }
    if (official && runtime.settings.localCliAutoDiscovery) {
      const auth = readJsonSafe(path.join(os.homedir(), '.codex', 'auth.json'));
      const tok = auth?.tokens?.access_token;
      if (typeof tok === 'string' && tok.trim()) {
        return {
          token: tok.trim(),
          accountId: typeof auth?.tokens?.account_id === 'string' ? auth.tokens.account_id : '',
          jwtClaims: parseJwtAuthClaims(auth?.tokens?.id_token),
          source: 'codex-cli (~/.codex/auth.json)',
          fingerprint: `codex:${sha16(tok)}`,
          baseUrl: (override.baseUrl || 'https://chatgpt.com').replace(/\/+$/, ''),
        };
      }
    }
    return null;
  },

  async fetch(runtime, source, { signal } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    const headers = {
      authorization: `Bearer ${source.token}`,
      'user-agent': 'codex-cli/0.1',
    };
    if (source.accountId) headers['ChatGPT-Account-Id'] = source.accountId;
    let body;
    if (source.baseUrl === 'https://chatgpt.com') {
      try {
        body = await fetchJson(`${source.baseUrl}/backend-api/wham/usage`, {
          headers,
          signal,
          fetchImpl: runtime.fetchImpl,
        });
      } catch (err) {
        if (err?.quotaCode === 'network_error') {
          throw quotaError('network_error', `${err.message} — 无法直连 chatgpt.com，请检查代理或配置可达端点`);
        }
        throw err;
      }
    } else {
      body = await fetchJson(`${source.baseUrl}/backend-api/wham/usage`, {
        headers,
        signal,
        fetchImpl: runtime.fetchImpl,
      });
    }

    const rawPlan = (typeof body?.plan_type === 'string' && body.plan_type.trim())
      ? body.plan_type.trim()
      : (source.jwtClaims?.planType || '');
    const { tier, tierLabel } = formatCodexTier(rawPlan);

    const rl = body?.rate_limit || {};
    const windows = [];
    const seenIds = new Set();

    // Classify each returned window dynamically by its ACTUAL `limit_window_seconds`!
    // Plus users get 5h (18000s) + 7d (604800s); Pro users often get 7d-only (604800s in primary_window).
    const candidates = [
      { w: rl.primary_window, fallback: tier === 'pro' ? 'weekly' : 'fiveHour' },
      { w: rl.secondary_window, fallback: 'weekly' },
    ];
    for (const { w, fallback } of candidates) {
      if (!w || typeof w !== 'object') continue;
      const pct = toNumber(w.used_percent);
      if (pct === null) continue;
      const meta = classifyRateWindow(w.limit_window_seconds, fallback);
      const id = seenIds.has(meta.id) ? `${meta.id}_${windows.length}` : meta.id;
      seenIds.add(id);
      windows.push(makeWindow({
        id,
        shortLabel: meta.shortLabel,
        shortLabelEn: meta.shortLabelEn,
        label: meta.label,
        labelEn: meta.labelEn,
        usedPercent: pct,
        resetsAt: w.reset_at ?? (toNumber(w.reset_after_seconds) ? now + w.reset_after_seconds * 1000 : null),
      }));
    }

    // Optional Code Review rate limit window if present
    const cr = body?.code_review_rate_limit?.primary_window;
    if (cr && typeof cr === 'object' && toNumber(cr.used_percent) !== null) {
      windows.push(makeWindow({
        id: 'codeReview',
        shortLabel: '评审',
        shortLabelEn: 'Rev',
        label: 'Code Review 窗口',
        labelEn: 'Code review window',
        usedPercent: toNumber(cr.used_percent),
        resetsAt: cr.reset_at ?? (toNumber(cr.reset_after_seconds) ? now + cr.reset_after_seconds * 1000 : null),
      }));
    }

    // Optional extra credits (overage / credit pack)
    let balance = null;
    const credits = body?.credits;
    if (credits && typeof credits === 'object' && credits.has_credits) {
      const bal = toNumber(credits.balance);
      if (bal !== null) {
        balance = { amount: round2(bal), currency: 'USD', note: credits.unlimited ? 'Unlimited' : 'Credits' };
      }
    }

    // Optional native Codex reset credits (`rate_limit_reset_credits`)
    let resetCards = null;
    const rrc = body?.rate_limit_reset_credits;
    if (rrc && typeof rrc === 'object') {
      const avail = toNumber(rrc.applicable_available_count) ?? toNumber(rrc.available_count);
      if (avail !== null && avail >= 0) {
        resetCards = {
          available: Math.round(avail),
          fiveHourAvailable: Math.round(avail),
          weeklyAvailable: 0,
          nextExpireAt: null,
          lastFiveHourReset: null,
          lastWeeklyReset: null,
          recentExpiredCount: 0,
          latestExpiredAt: null,
          cards: [],
        };
      }
    }
    // Best effort: per-credit status and expiry from the detail endpoint.
    if (resetCards && resetCards.available > 0) {
      try {
        const detail = await fetchJson(`${source.baseUrl}/backend-api/wham/rate-limit-reset-credits`, { headers, signal, fetchImpl: runtime.fetchImpl });
        resetCards = enrichCodexResetCards(resetCards, detail, now);
      } catch (err) {
        if (err?.quotaCode === 'caller_aborted' || signal?.aborted) throw err;
      }
    }

    if (windows.length === 0 && !balance) {
      throw quotaError('parse_error', 'Codex response contained no rate_limit windows');
    }

    const planName = tierLabel ? `ChatGPT ${tierLabel}` : 'Codex Plan';
    const validEnd = source.jwtClaims?.activeUntil || '';
    const windowSummaryZh = windows.length === 1 && windows[0].id === 'weekly'
      ? `${planName}（仅周窗口）`
      : windows.length === 1 && windows[0].id === 'monthly'
        ? `${planName}（月度窗口）`
        : `${planName} 订阅额度池`;

    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: windows.length > 0 ? 'plan' : 'balance',
      source: source.source,
      plan: { productName: planName, tier, tierLabel, version: '', level: tier, validEnd, renewAt: '' },
      windows,
      balance,
      resetCards,
      coverage: windowSummaryZh,
      coverageEn: `${planName} subscription pool`,
      note: '数据来自 Codex OAuth 账号订阅额度池（窗口与重置卡按账号等级自动识别）。单击胶囊立即刷新。',
      noteEn: 'Codex OAuth subscription pool (windows & reset credits adapt to Free/Plus/Pro/Team tier). Click chip to refresh.',
      fetchedAt: now,
    });
  },

  /**
   * Redeem one Codex rate-limit reset credit (`POST /backend-api/wham/rate-limit-reset-credits/consume`).
   * Only invoked from explicit UI two-click confirmation (never exposed to Agent tools).
   */
  async redeemResetCard(runtime, source, { cardId = '', requestId, signal } = {}) {
    if (!source || !source.token) {
      throw quotaError('unconfigured', '缺少 Codex 登录凭据，无法使用重置卡');
    }
    const cleanRequestId = String(requestId || '').trim();
    if (!cleanRequestId) {
      throw quotaError('unsupported', '缺少幂等 requestId');
    }
    const cleanCardId = String(cardId || '').trim();
    const headers = {
      authorization: `Bearer ${source.token}`,
      'content-type': 'application/json',
      originator: 'codex_cli_rs',
      'OAI-Product-Sku': 'CODEX',
    };
    if (source.accountId) headers['ChatGPT-Account-Id'] = source.accountId;
    const payload = { redeem_request_id: cleanRequestId };
    if (cleanCardId) payload.credit_id = cleanCardId;
    await fetchJson(`${source.baseUrl}/backend-api/wham/rate-limit-reset-credits/consume`, {
      method: 'POST',
      headers,
      body: payload,
      signal,
      fetchImpl: runtime.fetchImpl,
    });
    return {
      ok: true,
      adapterId: this.id,
      cardId: cleanCardId,
      message: 'Codex 重置卡已使用，额度窗口已刷新',
      messageEn: 'Codex reset credit redeemed; quota window refreshed',
    };
  },
};

/* ============================================================================
 * 3. Claude (Anthropic Claude Code OAuth — ~/.claude/.credentials.json)
 * ========================================================================== */
function parseClaudeTier(oauthObj) {
  const sub = String(oauthObj?.subscriptionType || oauthObj?.subscription_type || '').trim().toLowerCase();
  // rateLimitTier is authoritative: subscriptionType is known to report "pro" on Max plans.
  const rateTier = String(oauthObj?.rateLimitTier || oauthObj?.rate_limit_tier || '').trim().toLowerCase();
  if (rateTier.includes('20x')) return { tier: 'max_20x', tierLabel: 'Max 20x', productName: 'Claude Max 20x' };
  if (rateTier.includes('5x')) return { tier: 'max_5x', tierLabel: 'Max 5x', productName: 'Claude Max 5x' };
  if (sub === 'max' || rateTier.includes('max')) return { tier: 'max', tierLabel: 'Max', productName: 'Claude Max' };
  if (rateTier.includes('claude_ai') || sub === 'free') return { tier: 'free', tierLabel: 'Free', productName: 'Claude Free' };
  if (sub === 'pro' || rateTier.includes('pro')) return { tier: 'pro', tierLabel: 'Pro', productName: 'Claude Pro' };
  if (sub === 'team' || rateTier.includes('team')) return { tier: 'team', tierLabel: 'Team', productName: 'Claude Team' };
  if (sub === 'enterprise' || rateTier.includes('enterprise')) return { tier: 'enterprise', tierLabel: 'Enterprise', productName: 'Claude Enterprise' };
  return { tier: sub || '', tierLabel: sub ? sub[0].toUpperCase() + sub.slice(1) : '', productName: 'Claude Pro / Max' };
}

/**
 * "Limit resets" granted to some paid plans (Settings → Usage → Reset for free).
 * Read-only: an unredeemed grant counts when it is unpaused, has resets left and
 * is inside its validity window. The recurring weekly 5-hour session reset
 * (`juniper_tide`) is reported alongside as one renewable reset.
 */
export function parseClaudeResetCards(usage, juniper, now = Date.now()) {
  const grants = Array.isArray(usage?.cedar_ember?.grants) ? usage.cedar_ember.grants : [];
  const active = grants.filter((g) => g && typeof g === 'object' && g.paused !== true
    && (toNumber(g.resets_left) ?? 0) >= 1
    && (!g.starts_at || Date.parse(g.starts_at) <= now)
    && (!g.ends_at || Date.parse(g.ends_at) > now));
  const clears = (g, window) => Array.isArray(g.clears) && g.clears.includes(window);
  const sum = (list) => list.reduce((total, g) => total + (toNumber(g.resets_left) ?? 0), 0);
  const weeklySession = juniper?.juniper_tide && typeof juniper.juniper_tide === 'object' && juniper.juniper_tide.available === true;
  if (active.length === 0 && !weeklySession) return null;
  const expiries = active.map((g) => (g.ends_at ? Date.parse(g.ends_at) : NaN)).filter(Number.isFinite);
  const fiveHour = active.filter((g) => clears(g, 'five_hour'));
  const weekly = active.filter((g) => clears(g, 'seven_day'));
  return {
    available: sum(active) + (weeklySession ? 1 : 0),
    fiveHourAvailable: sum(fiveHour) + (weeklySession ? 1 : 0),
    weeklyAvailable: sum(weekly),
    nextExpireAt: expiries.length ? Math.min(...expiries) : null,
    lastFiveHourReset: null,
    lastWeeklyReset: null,
    recentExpiredCount: 0,
    latestExpiredAt: null,
    cards: [
      ...active.map((g) => ({
        id: String(g.id || ''),
        label: Array.isArray(g.clears) ? g.clears.join('+') : '',
        resetsLeft: toNumber(g.resets_left) ?? 0,
        expiresAt: g.ends_at ? Date.parse(g.ends_at) : null,
      })),
      ...(weeklySession ? [{
        id: 'juniper_tide',
        label: 'weekly_session_reset',
        resetsLeft: 1,
        expiresAt: juniper.juniper_tide.next_available_at ? Date.parse(juniper.juniper_tide.next_available_at) : null,
        recurring: true,
        resetsPerWeek: toNumber(juniper.juniper_tide.resets_per_week) ?? 1,
      }] : []),
    ],
  };
}

export const claudeAdapter = {
  id: 'claude',
  name: 'Claude (Anthropic)',
  shortName: 'Claude',
  category: 'plan',
  tier: 'beta',
  credentialRef: 'QUOTA_CLAUDE_OAUTH_TOKEN',
  defaultEnvRefs: ['ANTHROPIC_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'],
  description: 'Anthropic Claude Pro / Max (5x·20x) / Team 5小时与7天额度（自动读取 ~/.claude/.credentials.json）',
  descriptionEn: 'Anthropic Claude Pro / Max (5x/20x) / Team 5h & 7d quota (auto-reads ~/.claude/.credentials.json)',
  setupHintZh: '可先登录 Claude Code，插件会自动读取 ~/.claude/.credentials.json 并识别 Pro/Max 等级。',
  setupHintEn: 'Sign in to Claude Code first; the plugin auto-reads ~/.claude/.credentials.json and detects Pro/Max tier.',

  match({ providerId = '', modelId = '' }) {
    const p = String(providerId || '').toLowerCase();
    const m = String(modelId || '').toLowerCase();
    if (/anthropic|claude/.test(p)) return 95;
    if (/^claude[-_.]/.test(m)) return 90;
    return 0;
  },

  async resolveSource(runtime, { matchCtx = {} } = {}) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    const official = isOfficialBaseUrl(override.baseUrl, ['api.anthropic.com']);
    const oauthRefs = official
      ? [override.credentialRef, this.credentialRef, ...this.defaultEnvRefs].filter(Boolean)
      : [override.credentialRef, this.credentialRef].filter(Boolean);
    const cred = await resolveFirstCredential(runtime, oauthRefs);
    if (cred) {
      return {
        token: cred.token,
        isApiKeyOnly: cred.token.startsWith('sk-ant-api'),
        tierInfo: null,
        source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
        fingerprint: cred.fingerprint,
        baseUrl: (override.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, ''),
      };
    }
    if (official && runtime.settings.localCliAutoDiscovery) {
      const d = readJsonSafe(path.join(os.homedir(), '.claude', '.credentials.json'));
      const tok = d?.claudeAiOauth?.accessToken;
      if (typeof tok === 'string' && tok.trim()) {
        return {
          token: tok.trim(),
          isApiKeyOnly: false,
          tierInfo: parseClaudeTier(d.claudeAiOauth),
          source: 'claude-cli (~/.claude/.credentials.json)',
          fingerprint: `claude:${sha16(tok)}`,
          baseUrl: (override.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, ''),
        };
      }
    }
    // Also recognize standard Anthropic API key configured in DSH Settings → Models (official origin only)
    const apiKeyCred = official
      ? await resolveFirstCredential(runtime, [ownDshApiKeyEnv(runtime, this, matchCtx.providerId), 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'].filter(Boolean))
      : null;
    if (apiKeyCred) {
      return {
        token: apiKeyCred.token,
        isApiKeyOnly: true,
        tierInfo: null,
        source: apiKeyCred.source === 'env' ? `env (${apiKeyCred.ref})` : `dsh (${apiKeyCred.ref})`,
        fingerprint: apiKeyCred.fingerprint,
        baseUrl: (override.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, ''),
      };
    }
    return null;
  },

  async fetch(runtime, source, { signal, matchCtx } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    if (source.isApiKeyOnly) {
      let tel = null;
      try { tel = await runtime.getProviderTelemetry?.(matchCtx?.providerId || 'anthropic'); } catch {}
      return buildStatusSnapshot(this, {
        status: 'telemetry',
        kind: 'telemetry',
        source: source.source,
        plan: { productName: 'Anthropic API', version: 'Anthropic Messages', level: '', validEnd: '', renewAt: '' },
        coverage: 'Anthropic API Key（按量计费）',
        coverageEn: 'Anthropic API Key (PAYG)',
        statusMessage: 'Anthropic 标准 API Key 无公开余额接口；当前展示本机 DSH 用量（Claude Pro/Max 5h/7d 窗口需 OAuth Token 或登录 Claude Code）',
        statusMessageEn: 'Standard Anthropic API keys expose no public balance API; showing local DSH usage (OAuth required for Pro/Max 5h/7d windows)',
        note: '当前展示本机 DSH 实时统计用量；如需 Pro/Max 5h/7d 窗口请登录 Claude Code 或配置 QUOTA_CLAUDE_OAUTH_TOKEN。',
        noteEn: 'Showing local DSH usage telemetry; sign in to Claude Code or set QUOTA_CLAUDE_OAUTH_TOKEN for Pro/Max windows.',
        telemetry: {
          protocol: 'anthropic-messages',
          protocolLabel: 'Anthropic Messages',
          baseHost: 'api.anthropic.com',
          todayTokens: tel?.todayTokens ?? 0,
          todayRequests: tel?.todayRequests ?? 0,
          totalTokens: tel?.totalTokens ?? 0,
          totalRequests: tel?.totalRequests ?? 0,
          avgTps: tel?.avgTps ?? null,
          avgTtftMs: tel?.avgTtftMs ?? null,
          cacheHitPercent: tel?.cacheHitPercent ?? null,
        },
        fetchedAt: now,
      });
    }
    // `cedar_ember=1` makes the same response carry the account's limit-reset grants.
    const oauthHeaders = {
      authorization: `Bearer ${source.token}`,
      'anthropic-beta': 'oauth-2025-04-20',
      accept: 'application/json',
      // Reset grants are only evaluated for the Claude Code user agent.
      'user-agent': 'claude-cli/2.1.327 (external, cli)',
    };
    let body;
    try {
      body = await fetchJson(`${source.baseUrl}/api/oauth/usage?cedar_ember=1`, {
        headers: oauthHeaders,
        signal,
        fetchImpl: runtime.fetchImpl,
      });
    } catch (err) {
      // Credentials copied from Claude Code expire on Claude Code's own schedule.
      if (err?.quotaCode === 'auth_failed' && String(source.source).startsWith('claude-cli')) {
        throw quotaError('auth_failed', 'Claude Code 本地登录令牌已过期，请运行一次 claude 让它刷新登录后重试');
      }
      throw err;
    }
    // Recurring weekly 5-hour session reset (optional, best effort).
    let juniper = null;
    try {
      juniper = await fetchJson(`${source.baseUrl}/api/oauth/usage?at_wall=1&skip_spend=1`, {
        headers: oauthHeaders, signal, fetchImpl: runtime.fetchImpl,
      });
    } catch (err) {
      if (err?.quotaCode === 'caller_aborted' || signal?.aborted) throw err;
    }
    const windows = [];
    for (const [field, id, shortLabel, shortLabelEn, label, labelEn] of [
      ['five_hour', 'fiveHour', '5时', '5h', '5小时窗口', '5-hour window'],
      ['seven_day', 'weekly', '7天', '7d', '本周窗口', '7-day window'],
      ['seven_day_sonnet', 'weeklySonnet', 'Sonnet', 'Sonnet', '本周 Sonnet 窗口', '7d Sonnet window'],
      ['seven_day_opus', 'weeklyOpus', 'Opus', 'Opus', '本周 Opus 窗口', '7d Opus window'],
      ['seven_day_oauth_apps', 'weeklyOauthApps', 'OAuth应用', 'OAuth', '本周 OAuth 应用窗口', '7d OAuth apps window'],
    ]) {
      const w = body?.[field];
      if (!w || typeof w !== 'object') continue;
      const pct = toNumber(w.utilization) ?? toNumber(w.used_percentage);
      if (pct === null || pct < 0) continue;
      windows.push(makeWindow({
        id,
        shortLabel,
        shortLabelEn,
        label,
        labelEn,
        usedPercent: pct,
        resetsAt: w.resets_at ?? w.reset_at ?? null,
      }));
    }
    // Optional Anthropic extra_usage (overage spend pool)
    let balance = null;
    const extra = body?.extra_usage;
    if (extra && typeof extra === 'object' && extra.is_enabled) {
      const lim = toNumber(extra.monthly_limit);
      const used = toNumber(extra.used_credits);
      if (lim !== null && lim > 0 && used !== null) {
        const limUsd = round2(lim / 100);
        const usedUsd = round2(used / 100);
        balance = {
          amount: round2(Math.max(0, limUsd - usedUsd)),
          currency: 'USD',
          parts: [
            { label: '额外额度上限', labelEn: 'Extra limit', amount: limUsd },
            { label: '已用', labelEn: 'Used', amount: usedUsd },
          ],
        };
      }
    }
    if (!windows.length) throw quotaError('parse_error', 'Anthropic usage response had no windows');
    const ti = source.tierInfo || { tier: '', tierLabel: '', productName: 'Claude Pro / Max' };
    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: 'plan',
      source: source.source,
      plan: { productName: ti.productName, tier: ti.tier, tierLabel: ti.tierLabel, version: '', level: ti.tier, validEnd: '', renewAt: '' },
      windows,
      balance,
      resetCards: parseClaudeResetCards(body, juniper, now),
      coverage: `${ti.productName} 订阅池全部模型`,
      coverageEn: `All models in ${ti.productName}`,
      note: '额度池为账号级共享。单击胶囊立即刷新。',
      noteEn: 'Account-level Claude subscription pool. Click chip to refresh.',
      fetchedAt: now,
    });
  },
};

/* ============================================================================
 * 4. MiniMax M Plan (Token Plan / Coding Plan) + optional pay-as-you-go balance
 *
 * Error-code semantics follow the official table
 * (platform.minimax.cn | platform.minimax.io → /docs/api-reference/errorcode):
 *   1004 / 2049 → invalid API key
 *   2057 / 2062 → not an M Plan subscriber; on the usage endpoint 2062 answers
 *                 "no active token plan subscription" for a VALID pay-as-you-go key
 *   2061 / 2068 → current plan does not support the model
 * The pay-as-you-go wallet is only readable through the Admin API with a
 * separate Admin Key (GET /v1/admin/balance).
 * ========================================================================== */
const MINIMAX_AUTH_CODES = new Set([1004, 2049]);
const MINIMAX_NO_PLAN_CODES = new Set([2057, 2062]);
const MINIMAX_PLAN_PATHS = Object.freeze([
  '/v1/api/openplatform/coding_plan/remains',
  '/v1/token_plan/remains',
]);
/** Fixed official hosts per site — never derived from untrusted input. */
const MINIMAX_SITES = Object.freeze({
  cn: Object.freeze({
    apiOrigin: 'https://api.minimaxi.com',
    altOrigins: Object.freeze(['https://www.minimaxi.com']),
    adminOrigin: 'https://api.minimax.cn',
    adminRefs: Object.freeze(['MINIMAX_ADMIN_API_KEY']),
    hostLabel: 'api.minimaxi.com',
    telemetryProvider: 'minimax-cn',
  }),
  global: Object.freeze({
    apiOrigin: 'https://api.minimax.io',
    altOrigins: Object.freeze(['https://www.minimax.io']),
    adminOrigin: 'https://api.minimax.io',
    adminRefs: Object.freeze(['MINIMAX_IO_ADMIN_API_KEY', 'MINIMAX_ADMIN_API_KEY']),
    hostLabel: 'api.minimax.io',
    telemetryProvider: 'minimax',
  }),
});
const MINIMAX_INTERVAL_PREFIXES = Object.freeze(['current_interval_', 'interval_', '']);
const MINIMAX_WEEKLY_PREFIXES = Object.freeze(['current_weekly_', 'weekly_', 'week_']);
const MINIMAX_PROTOCOL_LABELS = Object.freeze({
  'openai-completions': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages',
  'google-generative-ai': 'Google Gemini',
});

function sanitizeUpstreamMessage(msg, max = 100) {
  return String(msg || '')
    .replace(/\b(?:sk-|eyJ)[A-Za-z0-9._-]{8,}/g, '<redacted>')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, max);
}

/** "19%" | "19" | 19 → percent number (plain values are already percent units). */
function toPercentNumber(v) {
  if (typeof v === 'string') {
    const m = /^\s*(\d+(?:\.\d+)?)\s*%\s*$/.exec(v);
    if (m) return Number(m[1]);
  }
  return toNumber(v);
}

function pickFirst(obj, keys, parser) {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
    const n = parser(obj[key]);
    if (n !== null) return n;
  }
  return null;
}

/**
 * Derive a usage metric from a MiniMax usage record. A percentage is never
 * invented from a missing / zero total: the Coding Plan endpoint lists speech,
 * video and image rows with total_count = 0, which used to render as "100% used".
 */
function minimaxMetric(row, prefixes, { usageCountIsRemaining = true } = {}) {
  for (const p of prefixes) {
    const used = pickFirst(row, [`${p}used_percent`, `${p}usage_percent`, `${p}used_percentage`], toPercentNumber);
    if (used !== null) return { usedPercent: clampPct(used) };
    const remaining = pickFirst(row, [`${p}remaining_percent`, `${p}remain_percent`, `${p}remaining_percentage`], toPercentNumber);
    if (remaining !== null) return { usedPercent: clampPct(100 - remaining) };
    const total = pickFirst(row, [`${p}total_count`, `${p}remain_total`], toNumber);
    if (total !== null && total > 0) {
      // Explicit `used_count` is always consumed count.
      const usedCount = pickFirst(row, [`${p}used_count`], toNumber);
      if (usedCount !== null) return { usedPercent: clampPct((usedCount / total) * 100), used: usedCount, remaining: Math.max(0, total - usedCount), total };
      // Explicit remaining-named fields are always remaining count.
      const explicitRemaining = pickFirst(row, [`${p}remaining_count`, `${p}remain_count`, `${p}remain_time`], toNumber);
      if (explicitRemaining !== null) {
        const clampedRem = Math.max(0, explicitRemaining);
        const usedN = Math.max(0, total - clampedRem);
        return { usedPercent: clampPct((usedN / total) * 100), used: usedN, remaining: clampedRem, total };
      }
      // MiniMax endpoint quirk: `usage_count` is REMAINING on `coding_plan/remains`,
      // but USED on the fallback `/v1/token_plan/remains` endpoint.
      const usageCount = pickFirst(row, [`${p}usage_count`], toNumber);
      if (usageCount !== null) {
        if (usageCountIsRemaining) {
          const clampedRem = Math.max(0, usageCount);
          const usedN = Math.max(0, total - clampedRem);
          return { usedPercent: clampPct((usedN / total) * 100), used: usedN, remaining: clampedRem, total };
        }
        const clampedUsed = Math.max(0, usageCount);
        const remN = Math.max(0, total - clampedUsed);
        return { usedPercent: clampPct((clampedUsed / total) * 100), used: clampedUsed, remaining: remN, total };
      }
    }
  }
  return null;
}

function collectMinimaxRows(body) {
  const entries = [];
  const push = (rows, nameKey) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (row && typeof row === 'object') entries.push({ row, nameKey });
    }
  };
  push(body?.model_remains, 'model_name');
  push(body?.data?.model_remains, 'model_name');
  push(body?.data?.remains, 'model');
  return entries;
}

/** Pick the row that matches the active model, then the chat / general pool, then any row with real data. */
function selectMinimaxRow(entries, activeModel, opts = {}) {
  const norm = (v) => String(v || '').trim().toLowerCase();
  const nameOf = (entry) => norm(entry.row[entry.nameKey]);
  const usable = (entry) => entry !== undefined && minimaxMetric(entry.row, MINIMAX_INTERVAL_PREFIXES, opts) !== null;
  const ordered = [];
  const am = norm(activeModel);
  if (am) {
    ordered.push(entries.find((entry) => nameOf(entry) === am));
    ordered.push(entries.find((entry) => {
      const n = nameOf(entry);
      return n && n !== 'general' && (am.startsWith(n) || n.startsWith(am));
    }));
  }
  ordered.push(entries.find((entry) => /^minimax[-_ ]?m\d/i.test(nameOf(entry))));
  ordered.push(entries.find((entry) => nameOf(entry) === 'general'));
  for (const candidate of ordered) {
    if (usable(candidate)) return candidate;
  }
  return entries.find(usable) || null;
}

function buildMinimaxWindows(entry, opts = {}) {
  const { row } = entry;
  const windows = [];
  const spanSec = (startKey, endKey) => {
    const s = toNumber(row[startKey]);
    const e = toNumber(row[endKey]);
    return s !== null && e !== null && e > s ? (e - s) / 1000 : null;
  };

  const interval = minimaxMetric(row, MINIMAX_INTERVAL_PREFIXES, opts);
  if (interval) {
    const meta = classifyRateWindow(spanSec('start_time', 'end_time'), 'fiveHour');
    windows.push(makeWindow({
      id: meta.id,
      shortLabel: meta.shortLabel,
      shortLabelEn: meta.shortLabelEn,
      label: meta.label,
      labelEn: meta.labelEn,
      usedPercent: interval.usedPercent,
      used: interval.used,
      remaining: interval.remaining,
      total: interval.total,
      resetsAt: row.end_time ?? null,
    }));
  }

  const weeklyStatus = toNumber(row.current_weekly_status ?? row.weekly_status);
  const weekly = weeklyStatus === null || weeklyStatus === 1
    ? minimaxMetric(row, MINIMAX_WEEKLY_PREFIXES, opts)
    : null;
  if (weekly) {
    const meta = classifyRateWindow(spanSec('weekly_start_time', 'weekly_end_time'), 'weekly');
    windows.push(makeWindow({
      id: meta.id,
      shortLabel: meta.shortLabel,
      shortLabelEn: meta.shortLabelEn,
      label: meta.label,
      labelEn: meta.labelEn,
      usedPercent: weekly.usedPercent,
      used: weekly.used,
      remaining: weekly.remaining,
      total: weekly.total,
      resetsAt: row.weekly_end_time ?? row.week_end_time ?? null,
    }));
  }
  return windows;
}

function localDateString(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function minimaxPlanInfo(body, fallbackName) {
  const p = (body?.data && typeof body.data.plan === 'object' && body.data.plan)
    || (typeof body?.plan === 'object' && body.plan)
    || null;
  const rawType = String(p?.plan_type ?? p?.planType ?? '').trim();
  const label = String(p?.plan_name ?? p?.planName ?? '').trim().slice(0, 40) || rawType.slice(0, 40);
  const tierLabel = label ? label.charAt(0).toUpperCase() + label.slice(1) : '';
  const expireMs = toNumber(p?.expire_time ?? p?.expireTime);
  return {
    productName: tierLabel ? `MiniMax ${tierLabel}` : fallbackName,
    tier: rawType.toLowerCase().slice(0, 24),
    tierLabel,
    validEnd: expireMs !== null && expireMs > 0 ? localDateString(expireMs < 1e12 ? expireMs * 1000 : expireMs) : '',
  };
}

function shortHost(url) {
  try { return new URL(url).host; } catch { return String(url); }
}

function adminFailureHint(err) {
  if (err?.httpStatus === 403) return '403 token_type_mismatch：需使用 Admin Key';
  if (err?.httpStatus === 401) return '401：Admin Key 无效或已失效';
  return sanitizeUpstreamMessage(err?.message, 60) || 'temporarily unavailable';
}

/**
 * A valid key without an M Plan subscription has no 5h / weekly windows at all.
 * Show the pay-as-you-go wallet when an Admin Key is available, otherwise fall
 * back to local DSH usage telemetry with an explanation instead of a cryptic error.
 */
async function buildMiniMaxNoPlanSnapshot(adapter, runtime, source, site, matchCtx, info, signal, now) {
  const reason = `MiniMax ${info.code}${info.msg ? ` ${info.msg}` : ''}`;
  const providerId = (matchCtx && matchCtx.providerId) || '';

  let adminError = null;
  let adminCred = null;
  try { adminCred = await resolveFirstCredential(runtime, [...site.adminRefs]); } catch {}
  if (adminCred) {
    try {
      const bal = await fetchJson(`${site.adminOrigin}/v1/admin/balance`, {
        headers: { authorization: `Bearer ${adminCred.token}` },
        signal,
        fetchImpl: runtime.fetchImpl,
      });
      const available = toNumber(bal?.available_amount);
      if (available !== null) {
        const currency = String(bal?.currency || '').toUpperCase() === 'USD' ? 'USD' : 'CNY';
        const part = (raw, label, labelEn) => {
          const v = toNumber(raw);
          return v !== null && v !== 0 ? { label, labelEn, amount: round2(v) } : null;
        };
        return buildStatusSnapshot(adapter, {
          status: 'ok',
          kind: 'balance',
          source: `${source.source} + Admin`,
          plan: { productName: 'MiniMax 按量付费', tier: 'payg', tierLabel: 'PAYG', version: '', level: 'payg', validEnd: '', renewAt: '' },
          balance: {
            amount: round2(available),
            currency,
            parts: [
              part(bal.cash_balance, '现金余额', 'Cash'),
              part(bal.voucher_balance, '代金券', 'Vouchers'),
              part(bal.overdraft_limit, '授信透支', 'Overdraft'),
              part(bal.owed_amount, '欠费', 'Owed'),
            ].filter(Boolean),
          },
          coverage: '按量付费钱包余额（该 Key 未订阅 M Plan，无 5 小时/周窗口）',
          coverageEn: 'Pay-as-you-go wallet balance (no active M Plan, no 5h/weekly windows)',
          note: `未订阅 M Plan（${reason}），余额来自 Admin API。单击胶囊立即刷新。`,
          noteEn: `No active M Plan (${reason}); balance comes from the Admin API. Click chip to refresh.`,
          fetchedAt: now,
        });
      }
    } catch (err) {
      if (err?.quotaCode === 'caller_aborted' || signal?.aborted) throw err;
      adminError = err;
    }
  }

  let tel = null;
  try { tel = await runtime.getProviderTelemetry?.(providerId || site.telemetryProvider); } catch {}
  const dshProfile = providerId ? runtime.getDshProviderProfile?.(providerId) : null;
  const protocol = dshProfile?.api || 'openai-completions';
  const adminHint = adminError ? `（${adminFailureHint(adminError)}）` : '';
  return buildStatusSnapshot(adapter, {
    status: 'telemetry',
    kind: 'telemetry',
    source: source.source,
    plan: { productName: 'MiniMax API Key', version: '', level: '', validEnd: '', renewAt: '' },
    coverage: `MiniMax（${site.hostLabel}）· 未订阅 M Plan`,
    coverageEn: `MiniMax (${site.hostLabel}) · no M Plan`,
    statusMessage: `API Key 有效，但该账号未订阅 M Plan（${reason}），没有 5 小时/周窗口可查；当前展示本机 DSH 实时用量`,
    statusMessageEn: `API key is valid but this account has no active M Plan (${reason}); showing local DSH usage telemetry`,
    note: adminError
      ? `未订阅 M Plan，Admin 余额查询失败${adminHint}。订阅 M Plan 后即可显示 5 小时/周窗口。`
      : '未订阅 M Plan：订阅后即可显示 5 小时/周窗口；按量付费余额需另配 Admin Key（MINIMAX_ADMIN_API_KEY，Admin API 目前为 Beta 定向开放）。',
    noteEn: adminError
      ? `No M Plan, and the Admin balance lookup failed${adminHint}. Subscribe to M Plan for 5h/weekly windows.`
      : 'No M Plan: subscribe to see 5h/weekly windows. Pay-as-you-go balance needs a separate Admin Key (MINIMAX_ADMIN_API_KEY; the Admin API is in gated Beta).',
    telemetry: {
      protocol,
      protocolLabel: MINIMAX_PROTOCOL_LABELS[protocol] || protocol,
      baseHost: site.hostLabel,
      todayTokens: tel?.todayTokens ?? 0,
      todayRequests: tel?.todayRequests ?? 0,
      totalTokens: tel?.totalTokens ?? 0,
      totalRequests: tel?.totalRequests ?? 0,
      avgTps: tel?.avgTps ?? null,
      avgTtftMs: tel?.avgTtftMs ?? null,
      cacheHitPercent: tel?.cacheHitPercent ?? null,
    },
    fetchedAt: now,
  });
}

export const minimaxAdapter = {
  id: 'minimax',
  name: 'MiniMax',
  shortName: 'MiniMax',
  category: 'plan',
  tier: 'beta',
  // Usage rows are reported per model, so the registry caches one snapshot per model.
  modelScoped: true,
  credentialRef: 'QUOTA_MINIMAX_API_KEY',
  defaultEnvRefs: ['MINIMAX_CN_API_KEY', 'MINIMAX_API_KEY', 'MINIMAX_CODING_API_KEY'],
  description: 'MiniMax 国内 / 国际 M Plan（Token Plan·Coding Plan）5小时与每周额度；按量付费 Key 需另配 Admin Key 才能显示余额',
  descriptionEn: 'MiniMax CN / Global M Plan (Token Plan · Coding Plan) 5h & weekly quota; pay-as-you-go keys need a separate Admin Key for balance',
  setupHintZh: '额度窗口仅对 M Plan 订阅 Key 开放（未订阅会明确提示并显示本机用量）；DSH 中 minimax-cn 自动复用 MINIMAX_CN_API_KEY。按量付费余额可在 DSH 凭据中另存 MINIMAX_ADMIN_API_KEY（国际站 MINIMAX_IO_ADMIN_API_KEY）。',
  setupHintEn: 'Usage windows require an M Plan key (a pay-as-you-go key gets a clear notice plus local usage telemetry). minimax-cn reuses MINIMAX_CN_API_KEY automatically. For pay-as-you-go balance store MINIMAX_ADMIN_API_KEY (MINIMAX_IO_ADMIN_API_KEY for the global site).',

  match({ providerId = '', modelId = '' }) {
    const p = String(providerId || '').toLowerCase();
    const m = String(modelId || '').toLowerCase();
    if (/minimax/.test(p)) return 95;
    if (/^(minimax|abab)/.test(m)) return 88;
    return 0;
  },

  async resolveSource(runtime, { matchCtx = {} } = {}) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    const official = isOfficialBaseUrl(override.baseUrl, ['api.minimaxi.com', 'api.minimax.cn', 'api.minimax.io', 'www.minimaxi.com', 'www.minimax.io']);
    const dshProfile = runtime.getDshProviderProfile?.(matchCtx.providerId);
    const pLower = String(matchCtx.providerId || '').toLowerCase();
    const isGlobal = pLower === 'minimax' || urlMatchesHostSuffix(dshProfile?.baseURL, ['minimax.io']);
    const site = isGlobal ? MINIMAX_SITES.global : MINIMAX_SITES.cn;
    const orderedEnv = isGlobal
      ? ['MINIMAX_API_KEY', 'MINIMAX_CN_API_KEY', 'MINIMAX_CODING_API_KEY']
      : ['MINIMAX_CN_API_KEY', 'MINIMAX_API_KEY', 'MINIMAX_CODING_API_KEY'];
    const refs = official
      ? [override.credentialRef, ownDshApiKeyEnv(runtime, this, matchCtx.providerId), this.credentialRef, ...orderedEnv].filter(Boolean)
      : [override.credentialRef, this.credentialRef].filter(Boolean);
    const cred = await resolveFirstCredential(runtime, refs);
    if (!cred) return null;
    return {
      token: cred.token,
      source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
      fingerprint: `${isGlobal ? 'io' : 'cn'}:${cred.fingerprint}`,
      baseUrl: (override.baseUrl || site.apiOrigin).replace(/\/+$/, ''),
      isOfficial: official,
      site: isGlobal ? 'global' : 'cn',
    };
  },

  async fetch(runtime, source, { signal, matchCtx } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    const site = MINIMAX_SITES[source.site] || MINIMAX_SITES.cn;

    // Try the documented official endpoints in order; alternate hosts are only
    // used for official keys and are fixed constants.
    const candidates = [];
    for (const p of MINIMAX_PLAN_PATHS) candidates.push(`${source.baseUrl}${p}`);
    if (source.isOfficial !== false) {
      for (const origin of site.altOrigins) {
        if (origin === source.baseUrl) continue;
        for (const p of MINIMAX_PLAN_PATHS) candidates.push(`${origin}${p}`);
      }
    }

    const failures = [];
    for (const url of candidates) {
      let body;
      try {
        body = await fetchJson(url, {
          headers: { authorization: `Bearer ${source.token}` },
          signal,
          fetchImpl: runtime.fetchImpl,
        });
      } catch (err) {
        if (err?.quotaCode === 'caller_aborted' || signal?.aborted) throw err;
        // Auth / rate-limit answers are definitive, as are real network failures
        // and server errors (they would repeat on every official host).
        const endpointGone = err?.httpStatus === 404 || err?.httpStatus === 405 || err?.httpStatus === 410;
        const malformed = err?.quotaCode === 'parse_error';
        if (!endpointGone && !malformed) throw err;
        failures.push(`${shortHost(url)}: ${sanitizeUpstreamMessage(err?.message, 60) || 'request failed'}`);
        continue;
      }

      const baseResp = body && typeof body === 'object' ? body.base_resp : null;
      const code = toNumber(baseResp?.status_code);
      const msg = sanitizeUpstreamMessage(baseResp?.status_msg);
      if (code !== null && code !== 0) {
        // Account-level answers are identical on every official host: stop here.
        if (code === 2062 && /rate|limit|频繁|限流/i.test(msg)) {
          throw quotaError('rate_limited', `MiniMax ${code}${msg ? ` ${msg}` : ''}`);
        }
        if (MINIMAX_NO_PLAN_CODES.has(code)) {
          return buildMiniMaxNoPlanSnapshot(this, runtime, source, site, matchCtx, { code, msg }, signal, now);
        }
        if (MINIMAX_AUTH_CODES.has(code)) {
          throw quotaError('auth_failed', `MiniMax ${code}${msg ? ` ${msg}` : ''}`);
        }
        failures.push(`${shortHost(url)}: ${code}${msg ? ` ${msg}` : ''}`);
        continue;
      }

      const metricOpts = { usageCountIsRemaining: !url.includes('/token_plan/remains') };
      const entry = selectMinimaxRow(collectMinimaxRows(body), matchCtx?.modelId, metricOpts);
      const windows = entry ? buildMinimaxWindows(entry, metricOpts) : [];
      if (windows.length > 0) {
        return buildStatusSnapshot(this, {
          status: 'ok',
          kind: 'plan',
          source: source.source,
          plan: minimaxPlanInfo(body, 'MiniMax M Plan'),
          windows,
          coverage: 'MiniMax M Plan 套餐池',
          coverageEn: 'MiniMax M Plan pool',
          note: '额度池为账号级共享。单击胶囊立即刷新。',
          noteEn: 'Account-level MiniMax M Plan pool. Click chip to refresh.',
          fetchedAt: now,
        });
      }
      failures.push(`${shortHost(url)}: no usage rows`);
    }

    throw quotaError('parse_error', failures[0] || 'MiniMax response had no usage rows');
  },
};

/* ============================================================================
 * 5. Kimi (Kimi Code Subscription + Moonshot PAYG balance fallback)
 * ========================================================================== */
function kimiWindowKey(entry) {
  const w = entry?.window || entry;
  const dur = toNumber(w?.duration);
  const unit = String(w?.timeUnit || w?.time_unit || '').toUpperCase();
  const name = String(entry?.name || entry?.type || '').toLowerCase();
  if (name.includes('5h') || (dur === 5 && unit.includes('HOUR')) || (dur === 300 && unit.includes('MIN'))) return 'fiveHour';
  if (name.includes('7d') || name.includes('week') || (dur === 7 && unit.includes('DAY')) || unit.includes('WEEK')) return 'weekly';
  if (name.includes('month') || unit.includes('MONTH')) return 'monthly';
  return null;
}

export const kimiAdapter = {
  id: 'kimi',
  name: 'Kimi (Moonshot)',
  shortName: 'Kimi',
  category: 'hybrid',
  tier: 'beta',
  credentialRef: 'QUOTA_KIMI_API_KEY',
  defaultEnvRefs: ['KIMI_CODING_API_KEY', 'MOONSHOT_API_KEY', 'KIMI_API_KEY'],
  description: 'Kimi Code 订阅额度（5小时 / 本周 / 月度），按量 Key 自动回落 Moonshot 余额',
  descriptionEn: 'Kimi Code subscription windows with automatic Moonshot PAYG balance fallback',
  setupHintZh: 'Kimi Code 订阅 Key 或 Moonshot 按量 Key 均可；按量 Key 会回落显示人民币余额。',
  setupHintEn: 'Either a Kimi Code subscription key or a Moonshot PAYG key works; PAYG keys fall back to CNY balance.',

  match({ providerId = '', modelId = '' }) {
    const p = String(providerId || '').toLowerCase();
    const m = String(modelId || '').toLowerCase();
    if (/kimi|moonshot/.test(p)) return 95;
    if (/^(kimi|moonshot)/.test(m)) return 88;
    return 0;
  },

  async resolveSource(runtime, { matchCtx = {} } = {}) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    const official = isOfficialBaseUrl(override.baseUrl, ['api.kimi.com', 'api.kimi.ai', 'api.moonshot.cn', 'api.moonshot.ai']);
    const dshProfile = runtime.getDshProviderProfile?.(matchCtx.providerId);
    const refs = official
      ? [override.credentialRef, ownDshApiKeyEnv(runtime, this, matchCtx.providerId), this.credentialRef, ...this.defaultEnvRefs].filter(Boolean)
      : [override.credentialRef, this.credentialRef].filter(Boolean);
    const cred = await resolveFirstCredential(runtime, refs);
    if (cred) {
      const pLower = String(matchCtx.providerId || '').toLowerCase();
      // Kimi Code has a regional origin (api.kimi.ai) with its own keys and balances.
      const international = pLower === 'moonshotai' || /kimi[-_.]?(ai|intl|international)/.test(pLower)
        || urlMatchesHostSuffix(dshProfile?.baseURL, ['kimi.ai', 'moonshot.ai']);
      return {
        token: cred.token,
        source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
        fingerprint: cred.fingerprint,
        baseUrl: (override.baseUrl || (international ? 'https://api.kimi.ai' : 'https://api.kimi.com')).replace(/\/+$/, ''),
        moonshotOrigin: international ? 'https://api.moonshot.ai' : 'https://api.moonshot.cn',
        isOfficial: official,
      };
    }
    return null;
  },

  async fetch(runtime, source, { signal } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    const headers = { authorization: `Bearer ${source.token}`, 'user-agent': 'KimiCLI/1.6' };
    let body = null;
    let authRejected = false;
    let lastErr = null;
    for (const p of ['/coding/v1/usages', '/coding/v1/usage']) {
      try {
        body = await fetchJson(`${source.baseUrl}${p}`, { headers, signal, fetchImpl: runtime.fetchImpl });
        break;
      } catch (err) {
        if (err?.quotaCode === 'auth_failed') { authRejected = true; break; }
        lastErr = err;
        if (err?.quotaCode !== 'network_error' && err?.quotaCode !== 'parse_error') throw err;
      }
    }

    if (body && !authRejected) {
      const map = {};
      const addWin = (key, usedPct, resetsAt) => {
        if (map[key]) return;
        const meta = key === 'fiveHour'
          ? ['5时', '5h', '5小时窗口', '5-hour window']
          : key === 'weekly'
            ? ['7天', '7d', '本周窗口', 'Weekly window']
            : ['月度', 'Mo', '月度窗口', 'Monthly window'];
        map[key] = makeWindow({
          id: key,
          shortLabel: meta[0],
          shortLabelEn: meta[1],
          label: meta[2],
          labelEn: meta[3],
          usedPercent: usedPct,
          resetsAt,
        });
      };

      for (const item of Array.isArray(body.limits) ? body.limits : []) {
        const key = kimiWindowKey(item);
        if (!key) continue;
        const d = item.detail || item.window || item;
        const limit = toNumber(d.limit);
        const used = toNumber(d.used);
        const rem = toNumber(d.remaining);
        if (limit && limit > 0) {
          const pct = used !== null ? (used / limit) * 100 : (rem !== null ? ((limit - rem) / limit) * 100 : null);
          if (pct !== null) addWin(key, pct, d.resetTime ?? d.reset_time ?? d.resetsAt);
        }
      }
      if (body.usages && typeof body.usages === 'object') {
        // `limit_month_code` is the monthly key of newer tiers; whichever monthly key is present counts once.
        for (const [k, target] of [['limit_5h', 'fiveHour'], ['limit_7d', 'weekly'], ['limit_month_total', 'monthly'], ['limit_month_code', 'monthly']]) {
          const d = body.usages[k];
          const ratio = toNumber(d?.used_ratio ?? d?.usedRatio);
          if (ratio !== null) addWin(target, ratio * 100, d.reset_time ?? d.resetTime);
        }
      }
      const windows = ['fiveHour', 'weekly', 'monthly'].map((k) => map[k]).filter(Boolean);
      // 加油包 (Extra Usage): pay-as-you-go credits used once the plan windows are exhausted.
      const booster = toNumber(body?.boosterWallet?.balance?.amountLeft);
      const boosterBalance = booster !== null && booster >= 0
        ? { amount: round2(booster), currency: 'CNY', note: '加油包 / Extra Usage' }
        : null;
      if (windows.length > 0) {
        return buildStatusSnapshot(this, {
          status: 'ok',
          kind: 'plan',
          source: source.source,
          plan: { productName: 'Kimi Code Plan', version: '', level: '', validEnd: '', renewAt: '' },
          windows,
          balance: boosterBalance,
          coverage: 'Kimi Code 订阅模型',
          coverageEn: 'Kimi Code subscription models',
          note: 'Kimi Code 订阅额度池。单击胶囊立即刷新。',
          noteEn: 'Kimi Code subscription pool. Click chip to refresh.',
          fetchedAt: now,
        });
      }
    }

    if ((!body && !authRejected) || source.isOfficial === false) {
      throw lastErr || quotaError('network_error', 'Kimi endpoint unreachable');
    }

    // PAYG fallback: Moonshot balance (.cn or .ai; returns major currency units directly!)
    const moonOrigin = source.moonshotOrigin || 'https://api.moonshot.cn';
    const bal = await fetchJson(`${moonOrigin}/v1/users/me/balance`, {
      headers: { authorization: `Bearer ${source.token}` },
      signal,
      fetchImpl: runtime.fetchImpl,
    });
    const src = bal?.data && typeof bal.data === 'object' ? bal.data : bal;
    const raw = src?.available_balance ?? src?.balance;
    const v = toNumber(raw);
    if (v === null) throw quotaError('parse_error', 'Moonshot balance response invalid');
    const currency = moonOrigin.endsWith('.ai') ? 'USD' : 'CNY';
    // Break the total down so a zero balance is self-explanatory (cash vs. vouchers).
    const part = (rawVal, label, labelEn) => {
      const n = toNumber(rawVal);
      return n !== null ? { label, labelEn, amount: round2(n) } : null;
    };
    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: 'balance',
      source: source.source,
      plan: { productName: 'Moonshot 按量付费', tier: 'payg', tierLabel: 'PAYG', version: '', level: 'payg', validEnd: '', renewAt: '' },
      balance: {
        amount: round2(v),
        currency,
        note: 'PAYG',
        parts: [
          part(src?.cash_balance, '现金余额', 'Cash'),
          part(src?.voucher_balance, '代金券', 'Vouchers'),
        ].filter(Boolean),
      },
      coverage: 'Moonshot 按量付费钱包余额（Kimi Code 会员窗口需会员 Key）',
      coverageEn: 'Moonshot pay-as-you-go wallet (Kimi Code membership windows need a membership key)',
      note: authRejected
        ? '该 Key 不是 Kimi Code 会员 Key（订阅接口返回 401），显示的是 Moonshot 按量付费钱包余额。单击胶囊立即刷新。'
        : '当前展示 Moonshot 按量付费钱包余额。单击胶囊立即刷新。',
      noteEn: authRejected
        ? 'This is not a Kimi Code membership key (usage endpoint answered 401); showing the Moonshot pay-as-you-go wallet. Click chip to refresh.'
        : 'Showing the Moonshot pay-as-you-go wallet. Click chip to refresh.',
      fetchedAt: now,
    });
  },
};

/* ============================================================================
 * 6. GitHub Copilot (https://api.github.com/copilot_internal/user)
 * ========================================================================== */
export const copilotAdapter = {
  id: 'copilot',
  name: 'GitHub Copilot',
  shortName: 'Copilot',
  category: 'plan',
  tier: 'beta',
  credentialRef: 'QUOTA_COPILOT_TOKEN',
  defaultEnvRefs: ['COPILOT_GITHUB_TOKEN', 'GITHUB_COPILOT_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN'],
  description: 'GitHub Copilot Premium Requests 月度额度与余量',
  descriptionEn: 'GitHub Copilot monthly premium requests quota & remaining allowance',
  setupHintZh: '可直接在 DSH 添加 github-copilot（COPILOT_GITHUB_TOKEN），或登录 GitHub Copilot CLI。',
  setupHintEn: 'Configure github-copilot in DSH (COPILOT_GITHUB_TOKEN) or sign in to the GitHub Copilot CLI.',

  match({ providerId = '', modelId = '' }) {
    const p = String(providerId || '').toLowerCase();
    const m = String(modelId || '').toLowerCase();
    if (/copilot|github-copilot/.test(p)) return 95;
    if (/copilot/.test(m)) return 85;
    return 0;
  },

  async resolveSource(runtime, { matchCtx = {} } = {}) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    const dshProfile = runtime.getDshProviderProfile?.(matchCtx.providerId);
    const refs = [override.credentialRef, ownDshApiKeyEnv(runtime, this, matchCtx.providerId), this.credentialRef, ...this.defaultEnvRefs].filter(Boolean);
    const cred = await resolveFirstCredential(runtime, refs);
    if (cred) {
      return {
        token: cred.token,
        source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
        fingerprint: cred.fingerprint,
      };
    }
    if (runtime.settings.localCliAutoDiscovery) {
      const candidates = [
        path.join(os.homedir(), '.config', 'github-copilot', 'hosts.json'),
        path.join(os.homedir(), '.config', 'github-copilot', 'apps.json'),
        ...(process.env.LOCALAPPDATA
          ? [
              path.join(process.env.LOCALAPPDATA, 'github-copilot', 'hosts.json'),
              path.join(process.env.LOCALAPPDATA, 'github-copilot', 'apps.json'),
            ]
          : []),
      ];
      for (const file of candidates) {
        const d = readJsonSafe(file);
        if (!d || typeof d !== 'object') continue;
        for (const val of Object.values(d)) {
          if (val && typeof val.oauth_token === 'string' && val.oauth_token.trim()) {
            return {
              token: val.oauth_token.trim(),
              source: `copilot-cli (${path.basename(file)})`,
              fingerprint: `copilot:${sha16(val.oauth_token)}`,
            };
          }
        }
      }
    }
    return null;
  },

  async fetch(runtime, source, { signal } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    const body = await fetchJson('https://api.github.com/copilot_internal/user', {
      headers: {
        authorization: `token ${source.token}`,
        'user-agent': 'dsh-quota-statusbar/0.1',
        'x-github-api-version': '2022-11-28',
      },
      signal,
      fetchImpl: runtime.fetchImpl,
    });
    const snaps = body?.quota_snapshots && typeof body.quota_snapshots === 'object' ? body.quota_snapshots : {};
    const accountReset = body?.quota_reset_date_utc || body?.quota_reset_date || null;
    const tokenBased = body?.token_based_billing === true;

    // GitHub reports one snapshot per quota type. `has_quota: false` means that
    // type does not apply to the plan (a token-based account has no premium
    // interactions at all) and must never be read as "100% used".
    const defs = [
      ['chat', 'chat', '对话', 'Chat', 'Copilot Chat 月度额度', 'Monthly Copilot Chat allowance'],
      ['completions', 'completions', '补全', 'Compl', '代码补全月度额度', 'Monthly code completion allowance'],
      ['premium_interactions', 'premium', '高级请求', 'Prem', '月度高级请求', 'Monthly premium requests'],
    ];
    const entries = defs.map(([key, id, shortLabel, shortLabelEn, label, labelEn]) => ({ key, id, shortLabel, shortLabelEn, label, labelEn }));
    // Future quota types still show up instead of silently disappearing.
    for (const key of Object.keys(snaps)) {
      if (defs.some(([d]) => d === key)) continue;
      const safe = String(key).toLowerCase().replace(/[^a-z0-9_]+/g, '_').slice(0, 24) || 'quota';
      entries.push({ key, id: `q_${safe}`, shortLabel: safe.slice(0, 8), shortLabelEn: safe.slice(0, 8), label: key, labelEn: key });
    }

    const windows = [];
    let sawSnapshot = false;
    let sawUnlimited = false;
    for (const entry of entries) {
      const q = snaps[entry.key];
      if (!q || typeof q !== 'object') continue;
      sawSnapshot = true;
      if (q.unlimited === true) {
        sawUnlimited = true;
        continue;
      }
      if (q.has_quota === false) continue;
      const remaining = toNumber(q.remaining) ?? toNumber(q.quota_remaining);
      const total = toNumber(q.entitlement);
      const usedCredits = toNumber(q.credits_used);
      const credits = q.token_based_billing === true || (q.token_based_billing !== false && tokenBased);
      const window = makeWindow({
        id: entry.id,
        shortLabel: entry.shortLabel,
        shortLabelEn: entry.shortLabelEn,
        label: entry.label,
        labelEn: entry.labelEn,
        remainingPercent: toNumber(q.percent_remaining),
        used: usedCredits !== null && credits
          ? usedCredits
          : (total !== null && remaining !== null ? Math.max(0, total - remaining) : null),
        remaining,
        total,
        unit: credits ? 'credits' : 'reqs',
        resetsAt: toNumber(q.quota_reset_at) > 0 ? q.quota_reset_at : accountReset,
      });
      if (window) windows.push(window);
    }

    const copilotTierMap = {
      free: 'Free',
      individual: 'Pro',
      pro: 'Pro',
      pro_plus: 'Pro+',
      individual_pro: 'Pro+',
      business: 'Business',
      enterprise: 'Enterprise',
    };
    const rawCpTier = String(body?.copilot_plan || '').trim().toLowerCase();
    const cpTierLabel = copilotTierMap[rawCpTier] || (rawCpTier ? rawCpTier[0].toUpperCase() + rawCpTier.slice(1) : '');
    const cpProductName = cpTierLabel ? `Copilot ${cpTierLabel}` : 'GitHub Copilot';
    const plan = { productName: cpProductName, tier: rawCpTier, tierLabel: cpTierLabel, version: '', level: rawCpTier, validEnd: '', renewAt: '' };

    if (windows.length === 0) {
      return buildStatusSnapshot(this, {
        status: 'ok',
        kind: 'plan',
        source: source.source,
        plan,
        windows: [makeWindow({
          id: 'monthly',
          shortLabel: '额度',
          shortLabelEn: 'Quota',
          label: 'Copilot 订阅',
          labelEn: 'Copilot plan',
          usedPercent: 0,
          remainingPercent: 100,
          resetsAt: accountReset,
        })],
        coverage: 'GitHub Copilot 全部模型',
        coverageEn: 'All GitHub Copilot models',
        note: sawUnlimited
          ? '当前套餐为不限量档位。单击胶囊立即刷新。'
          : '当前套餐未返回适用的额度快照。单击胶囊立即刷新。',
        noteEn: sawUnlimited
          ? 'Unlimited Copilot tier. Click chip to refresh.'
          : 'No applicable quota snapshot was returned for this plan. Click chip to refresh.',
        fetchedAt: now,
      });
    }
    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: 'plan',
      source: source.source,
      plan,
      windows,
      coverage: 'GitHub Copilot 月度额度池',
      coverageEn: 'GitHub Copilot monthly allowance pool',
      note: '额度按账号共享、每月重置。单击胶囊立即刷新。',
      noteEn: 'Account-level allowance, reset monthly. Click chip to refresh.',
      fetchedAt: now,
    });
  },
};

/* ============================================================================
 * 7. Gemini (Google Gemini / Gemini CLI)
 * ========================================================================== */
export const geminiAdapter = {
  id: 'gemini',
  name: 'Gemini (Google)',
  shortName: 'Gemini',
  category: 'plan',
  tier: 'extensible',
  credentialRef: 'QUOTA_GEMINI_OAUTH_TOKEN',
  defaultEnvRefs: ['GEMINI_OAUTH_TOKEN', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  description: 'Google Gemini / Gemini CLI 额度（支持 OAuth 端点或自定义额度网关拓展）',
  descriptionEn: 'Google Gemini / Gemini CLI quota (OAuth Code Assist or custom endpoint extension)',
  setupHintZh: 'Gemini API Key 无公开余额接口；请登录 Gemini CLI（读取 ~/.gemini/oauth_creds.json）或填写自定义额度端点。',
  setupHintEn: 'Gemini API keys expose no public balance API; sign in to Gemini CLI (~/.gemini/oauth_creds.json) or set a custom endpoint.',

  match({ providerId = '', modelId = '' }) {
    const p = String(providerId || '').toLowerCase();
    const m = String(modelId || '').toLowerCase();
    // Exclude google-vertex (GCP Vertex AI has its own DSH provider & credentials, not Gemini CLI OAuth)
    if (p === 'google-vertex' || p === 'modlens-google-vertex') return 0;
    if (p === 'google' || p === 'modlens-google' || /^gemini|^google-gemini/.test(p) || /gemini/.test(p)) return 92;
    if (/^gemini[-_.]/.test(m)) return 88;
    return 0;
  },

  async resolveSource(runtime, { matchCtx = {} } = {}) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    const official = isOfficialBaseUrl(override.baseUrl, ['cloudcode-pa.googleapis.com', 'generativelanguage.googleapis.com']);
    const dshProfile = runtime.getDshProviderProfile?.(matchCtx.providerId);
    // Strict OAuth vs API-key separation: NEVER guess OAuth from token prefix!
    // Only explicit *_OAUTH_TOKEN refs or ~/.gemini/oauth_creds.json are OAuth tokens.
    const oauthRefs = [override.credentialRef, this.credentialRef, 'GEMINI_OAUTH_TOKEN'].filter(Boolean);
    const oauthCred = await resolveFirstCredential(runtime, oauthRefs);
    if (oauthCred && /oauth/i.test(oauthCred.ref)) {
      return {
        token: oauthCred.token,
        isOAuth: true,
        projectId: override.extra?.projectId || '',
        baseUrl: (override.baseUrl || '').replace(/\/+$/, ''),
        source: oauthCred.source === 'env' ? `env (${oauthCred.ref})` : `dsh (${oauthCred.ref})`,
        fingerprint: oauthCred.fingerprint,
      };
    }
    if (official && runtime.settings.localCliAutoDiscovery) {
      const oauth = readJsonSafe(path.join(os.homedir(), '.gemini', 'oauth_creds.json'));
      if (oauth?.access_token) {
        return {
          token: oauth.access_token,
          isOAuth: true,
          projectId: override.extra?.projectId || '',
          baseUrl: (override.baseUrl || '').replace(/\/+$/, ''),
          source: 'gemini-cli (~/.gemini/oauth_creds.json)',
          fingerprint: `gemini:${sha16(oauth.access_token)}`,
        };
      }
    }
    const apiKeyRefs = official
      ? [ownDshApiKeyEnv(runtime, this, matchCtx.providerId), 'GEMINI_API_KEY', 'GOOGLE_API_KEY'].filter(Boolean)
      : [override.credentialRef].filter(Boolean);
    const apiCred = await resolveFirstCredential(runtime, apiKeyRefs);
    if (apiCred) {
      return {
        token: apiCred.token,
        isOAuth: false,
        projectId: override.extra?.projectId || '',
        baseUrl: (override.baseUrl || '').replace(/\/+$/, ''),
        source: apiCred.source === 'env' ? `env (${apiCred.ref})` : `dsh (${apiCred.ref})`,
        fingerprint: apiCred.fingerprint,
      };
    }
    return null;
  },

  async fetch(runtime, source, { signal, matchCtx } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    if (!source.isOAuth && !source.baseUrl) {
      let tel = null;
      try { tel = await runtime.getProviderTelemetry?.(matchCtx?.providerId || 'google'); } catch {}
      return buildStatusSnapshot(this, {
        status: 'telemetry',
        kind: 'telemetry',
        source: source.source,
        plan: { productName: 'Google Gemini', version: 'Google Gemini', level: '', validEnd: '', renewAt: '' },
        coverage: 'Google Gemini API Key',
        coverageEn: 'Google Gemini API Key',
        statusMessage: 'Gemini API Key 模式无公开余额接口，当前展示本机 DSH 实时统计用量（登录 Gemini CLI OAuth 可查看 Code Assist 额度桶）',
        statusMessageEn: 'Gemini API key exposes no public balance API; showing local DSH usage telemetry (sign in to Gemini CLI OAuth for Code Assist buckets)',
        note: '当前展示本机 DSH 实时统计用量；如需 Code Assist 额度桶，可登录 Gemini CLI 或配置自定义额度端点。',
        noteEn: 'Showing local DSH usage telemetry; sign in to Gemini CLI or configure a custom endpoint for quota buckets.',
        telemetry: {
          protocol: 'google-generative-ai',
          protocolLabel: 'Google Gemini',
          baseHost: 'generativelanguage.googleapis.com',
          todayTokens: tel?.todayTokens ?? 0,
          todayRequests: tel?.todayRequests ?? 0,
          totalTokens: tel?.totalTokens ?? 0,
          totalRequests: tel?.totalRequests ?? 0,
          avgTps: tel?.avgTps ?? null,
          avgTtftMs: tel?.avgTtftMs ?? null,
          cacheHitPercent: tel?.cacheHitPercent ?? null,
        },
        fetchedAt: now,
      });
    }
    const endpoint = source.baseUrl || 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota';
    // The same client headers the official Gemini CLI sends.
    const apiHeaders = {
      authorization: `Bearer ${source.token}`,
      'content-type': 'application/json',
      'user-agent': 'GeminiCLI/0.9.0 (dsh-quota-statusbar) google-api-nodejs-client/10.3.0',
      'x-goog-api-client': 'gl-node/22.21.1',
    };
    // `retrieveUserQuota` needs the cloudaicompanionProject that `loadCodeAssist` reports;
    // an empty body is rejected with 400. loadCodeAssist also names the account tier.
    let projectId = source.projectId || '';
    let tierLabel = source.tierLabel || '';
    if (!projectId || !tierLabel) {
      try {
        const load = await fetchJson(source.baseUrl ? endpoint.replace(/[^/:]*$/, 'loadCodeAssist') : 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist', {
          method: 'POST',
          headers: apiHeaders,
          body: { metadata: { ideType: 'IDE_UNSPECIFIED', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' } },
          signal,
          fetchImpl: runtime.fetchImpl,
        });
        const project = load?.cloudaicompanionProject;
        projectId = projectId || (typeof project === 'string' ? project : String(project?.id || project?.projectId || ''));
        tierLabel = tierLabel || String(load?.currentTier?.name || load?.paidTier?.name || '').trim();
      } catch (err) {
        // A custom endpoint may not serve loadCodeAssist; only an auth failure is fatal here.
        if (err?.quotaCode === 'auth_failed' || err?.quotaCode === 'caller_aborted' || signal?.aborted) throw err;
      }
    }
    const body = await fetchJson(endpoint, {
      method: 'POST',
      headers: apiHeaders,
      body: projectId ? { project: projectId } : {},
      signal,
      fetchImpl: runtime.fetchImpl,
    });
    // One bucket per model: `remainingFraction` (0..1) is what is left until `resetTime`.
    const buckets = Array.isArray(body?.buckets) ? body.buckets : [];
    const windows = [];
    for (const b of buckets.slice(0, 6)) {
      const remFrac = toNumber(b?.remainingFraction);
      if (remFrac === null) continue;
      const remPct = round1(clampPct(remFrac <= 1 ? remFrac * 100 : remFrac));
      const model = String(b.modelId || '').trim() || `quota-${windows.length + 1}`;
      const short = model.replace(/^gemini[-_\s]?/i, '').replace(/[-_]+/g, ' ').trim().slice(0, 12) || model.slice(0, 12);
      windows.push(makeWindow({
        id: `g_${model.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 32) || String(windows.length)}`,
        shortLabel: short,
        shortLabelEn: short,
        label: model,
        labelEn: model,
        remainingPercent: remPct,
        resetsAt: b.resetTime || null,
      }));
    }
    if (!windows.length) throw quotaError('parse_error', 'Gemini quota response had no buckets');
    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: 'plan',
      source: source.source,
      plan: { productName: 'Gemini Code Assist', tier: tierLabel.toLowerCase(), tierLabel, version: '', level: tierLabel.toLowerCase(), validEnd: '', renewAt: '' },
      windows,
      coverage: 'Gemini 各模型的 Code Assist 额度桶（按模型分别计算）',
      coverageEn: 'Gemini Code Assist quota buckets, one per model',
      note: '每个窗口对应一个模型的剩余额度与重置时间，数据来自 Gemini Code Assist 额度接口。单击胶囊立即刷新。',
      noteEn: 'Each window is one model\'s remaining quota and reset time, from the Gemini Code Assist endpoint. Click chip to refresh.',
      fetchedAt: now,
    });
  },
};

/* ============================================================================
 * 8. Grok (xAI) — Ready & Extensible
 * ========================================================================== */
export const grokAdapter = {
  id: 'grok',
  name: 'Grok (xAI)',
  shortName: 'Grok',
  category: 'balance',
  tier: 'extensible',
  credentialRef: 'QUOTA_GROK_API_KEY',
  defaultEnvRefs: ['XAI_MANAGEMENT_API_KEY', 'XAI_API_KEY', 'GROK_API_KEY'],
  description: 'xAI Grok 余额适配器：配置 Management Key + team_id 时读取官方 Management API 账务，推理 Key 展示本机用量',
  descriptionEn: 'xAI Grok balance/quota adapter (supports custom endpoint or drop-in script)',
  setupHintZh: 'xAI 推理 Key 无公开余额接口；如需余额请配置 Management Key（QUOTA_GROK_MANAGEMENT_KEY / XAI_MANAGEMENT_API_KEY）与 team_id（覆盖项 extra.teamId 或 XAI_TEAM_ID）。',
  setupHintEn: 'xAI inference keys expose no public balance API; set a custom endpoint or drop ~/.dsh/quota-adapters/grok.mjs.',

  match({ providerId = '', modelId = '' }) {
    const p = String(providerId || '').toLowerCase();
    const m = String(modelId || '').toLowerCase();
    if (/^(xai|grok)/.test(p) || /grok/.test(p)) return 92;
    if (/^grok[-_.]/.test(m)) return 88;
    return 0;
  },

  async resolveSource(runtime, { matchCtx = {} } = {}) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    const dshProfile = runtime.getDshProviderProfile?.(matchCtx.providerId);
    // A management key unlocks the Management API billing endpoints; inference keys only get telemetry.
    const refs = [override.credentialRef, 'QUOTA_GROK_MANAGEMENT_KEY', ownDshApiKeyEnv(runtime, this, matchCtx.providerId), this.credentialRef, ...this.defaultEnvRefs].filter(Boolean);
    const cred = await resolveFirstCredential(runtime, refs);
    if (!cred && !override.baseUrl) return null;
    return {
      token: cred?.token || '',
      baseUrl: (override.baseUrl || '').replace(/\/+$/, ''),
      source: cred ? (cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`) : 'custom-endpoint',
      fingerprint: cred ? cred.fingerprint : `grok:${sha16(override.baseUrl)}`,
      managementKey: Boolean(
        cred && (
          /management/i.test(String(cred.ref))
          || (override.credentialRef && cred.ref === override.credentialRef && (override.extra?.teamId || runtime.env?.XAI_TEAM_ID))
        ),
      ),
    };
  },

  async fetch(runtime, source, { signal, matchCtx } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    const telemetry = async (statusMessage, statusMessageEn, note, noteEn) => buildStatusSnapshot(this, {
      status: 'telemetry',
      kind: 'telemetry',
      source: source.source,
      plan: { productName: 'Grok (xAI)', version: 'OpenAI Chat Completions', level: '', validEnd: '', renewAt: '' },
      coverage: 'xAI Grok API Key',
      coverageEn: 'xAI Grok API Key',
      statusMessage,
      statusMessageEn,
      note,
      noteEn,
      telemetry: await localTelemetry(runtime, matchCtx?.providerId || 'xai', 'openai-completions', 'OpenAI Chat Completions', 'api.x.ai'),
      fetchedAt: now,
    });

    if (!source.baseUrl) {
      // Inference keys have no billing endpoint. The separate Management API can be
      // queried when a management key and a team id are configured.
      const override = runtime.settings.providerOverrides?.[this.id] || {};
      const teamId = String(override.extra?.teamId || runtime.env?.XAI_TEAM_ID || '').trim();
      if (!source.managementKey) {
        return telemetry(
          'xAI 推理 Key 无公开余额接口（官方仅在独立的 Management API 提供账务查询），当前展示本机 DSH 实时统计用量',
          'xAI inference keys expose no public balance endpoint (billing lives on the separate Management API); showing local DSH usage telemetry',
          '如需余额，请配置 xAI Management Key 与 team_id（覆盖项 extra.teamId 或环境变量 XAI_TEAM_ID），或填写自定义额度端点。',
          'For a balance, configure an xAI management key and a team id, or a custom quota endpoint.',
        );
      }
      if (!teamId) {
        return telemetry(
          '已检测到 xAI Management Key，但未配置 team_id：请在供应商覆盖项填写 extra.teamId 或设置环境变量 XAI_TEAM_ID',
          'An xAI management key is configured but team_id is missing: set extra.teamId in the provider override or the XAI_TEAM_ID environment variable',
          'Management API 的账务接口按 team 查询。',
          'Management API billing endpoints are queried per team.',
        );
      }
      const headers = { authorization: `Bearer ${source.token}`, accept: 'application/json' };
      const mgmt = `https://management-api.x.ai/v1/billing/teams/${encodeURIComponent(teamId)}`;
      // Every amount is a string in USD cents (`"20000"` or `{ val: "-4500" }`).
      const usd = (value) => {
        const n = toNumber(value && typeof value === 'object' ? value.val : value);
        return n === null ? null : round2(n / 100);
      };
      const invoice = await fetchJson(`${mgmt}/postpaid/invoice/preview`, { headers, signal, fetchImpl: runtime.fetchImpl });
      const core = invoice?.coreInvoice && typeof invoice.coreInvoice === 'object' ? invoice.coreInvoice : {};
      const limitUsd = usd(invoice?.effectiveSpendingLimit);
      const spentUsd = usd(core.amountBeforeVat);
      const prepaidUsd = usd(core.prepaidCredits);
      const prepaidUsedUsd = usd(core.prepaidCreditsUsed);
      const windows = [];
      if (limitUsd !== null && limitUsd > 0 && spentUsd !== null) {
        windows.push(makeWindow({
          id: 'spendingLimit',
          shortLabel: '消费限额',
          shortLabelEn: 'Spend limit',
          label: '本期消费限额（后付）',
          labelEn: 'Postpaid spending limit this period',
          usedPercent: (spentUsd / limitUsd) * 100,
          used: spentUsd,
          remaining: Math.max(0, limitUsd - spentUsd),
          total: limitUsd,
          unit: 'USD',
        }));
      }
      // A negative `prepaidCredits` value is prepaid credit still available.
      const balance = prepaidUsd !== null && prepaidUsd < 0
        ? {
            amount: round2(Math.abs(prepaidUsd)),
            currency: 'USD',
            parts: prepaidUsedUsd !== null ? [{ label: '已使用预付额度', labelEn: 'Prepaid used', amount: prepaidUsedUsd }] : [],
          }
        : null;
      if (windows.length === 0 && !balance) {
        throw quotaError('parse_error', 'xAI Management API invoice preview had no usable amounts');
      }
      return buildStatusSnapshot(this, {
        status: 'ok',
        kind: balance && windows.length === 0 ? 'balance' : 'plan',
        source: `${source.source} + Management API`,
        plan: { productName: 'xAI Team', tier: 'team', tierLabel: 'Team', version: '', level: 'team', validEnd: '', renewAt: '' },
        windows,
        balance,
        coverage: 'xAI Management API 账务（按 team）',
        coverageEn: 'xAI Management API billing (per team)',
        note: '数据来自 xAI Management API /postpaid/invoice/preview（金额为美元）。单击胶囊立即刷新。',
        noteEn: 'Amounts from the xAI Management API /postpaid/invoice/preview (USD). Click chip to refresh.',
        fetchedAt: now,
      });
    }
    const body = await fetchJson(source.baseUrl, {
      headers: source.token ? { authorization: `Bearer ${source.token}` } : {},
      signal,
      fetchImpl: runtime.fetchImpl,
    });
    const bal = parseCurrency(body?.balance ?? body?.total_balance ?? body?.data?.balance, body?.currency || 'USD');
    if (bal) {
      return buildStatusSnapshot(this, {
        status: 'ok',
        kind: 'balance',
        source: source.source,
        balance: bal,
        coverage: 'Grok / xAI 全部模型',
        coverageEn: 'All Grok / xAI models',
        fetchedAt: now,
      });
    }
    throw quotaError('parse_error', 'Custom Grok endpoint returned unrecognized payload');
  },
};


// Antigravity has a dedicated adapter (OS keychain token / local language server).
export { antigravityAdapter };



/* ============================================================================
 * 12. OpenRouter (https://openrouter.ai/api/v1/credits + /api/v1/key)
 * ========================================================================== */
export const openrouterAdapter = {
  id: 'openrouter',
  name: 'OpenRouter',
  shortName: 'OpenRouter',
  category: 'balance',
  tier: 'official',
  credentialRef: 'QUOTA_OPENROUTER_API_KEY',
  defaultEnvRefs: ['OPENROUTER_MANAGEMENT_KEY', 'OPENROUTER_API_KEY'],
  description: 'OpenRouter 账户剩余点数与 API Key 限额（自动复用 DSH OPENROUTER_API_KEY）',
  descriptionEn: 'OpenRouter remaining credits & key limits (auto-reuses DSH OPENROUTER_API_KEY)',
  setupHintZh: '在 DSH「设置 → 模型」添加 OpenRouter（OPENROUTER_API_KEY）即可自动识别。',
  setupHintEn: 'Add OpenRouter in DSH Settings → Models (OPENROUTER_API_KEY) for automatic detection.',

  match({ providerId = '', modelId = '' }) {
    const p = String(providerId || '').toLowerCase();
    const m = String(modelId || '').toLowerCase();
    if (/openrouter/.test(p)) return 96;
    if (/^openrouter\//.test(m)) return 82;
    return 0;
  },

  async resolveSource(runtime, { matchCtx = {} } = {}) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    const official = isOfficialBaseUrl(override.baseUrl, ['openrouter.ai']);
    const dshProfile = runtime.getDshProviderProfile?.(matchCtx.providerId);
    const refs = official
      ? [override.credentialRef, ownDshApiKeyEnv(runtime, this, matchCtx.providerId), this.credentialRef, ...this.defaultEnvRefs].filter(Boolean)
      : [override.credentialRef, this.credentialRef].filter(Boolean);
    const cred = await resolveFirstCredential(runtime, refs);
    if (!cred) return null;
    return {
      token: cred.token,
      source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
      fingerprint: cred.fingerprint,
      baseUrl: (override.baseUrl || 'https://openrouter.ai/api/v1').replace(/\/+$/, ''),
    };
  },

  async fetch(runtime, source, { signal } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    const headers = { authorization: `Bearer ${source.token}` };
    const fetchImpl = runtime.fetchImpl;

    // /key answers for every API key. /credits is management-key only (403 otherwise),
    // so it is consulted solely for keys that identify themselves as management keys.
    const keyBody = await fetchJson(`${source.baseUrl}/key`, { headers, signal, fetchImpl });
    const key = keyBody?.data && typeof keyBody.data === 'object' ? keyBody.data : keyBody;
    const limit = toNumber(key?.limit);
    const limitRemaining = toNumber(key?.limit_remaining);
    const usage = toNumber(key?.usage) ?? toNumber(key?.usage_daily);
    const resetCadence = { daily: '每日', weekly: '每周', monthly: '每月' }[String(key?.limit_reset || '').toLowerCase()] || '';
    const resetCadenceEn = { daily: 'daily', weekly: 'weekly', monthly: 'monthly' }[String(key?.limit_reset || '').toLowerCase()] || 'key';

    const windows = [];
    if (limit !== null && limit > 0) {
      windows.push(makeWindow({
        id: 'keyLimit',
        shortLabel: `${resetCadence}限额`,
        shortLabelEn: `${resetCadenceEn} limit`,
        label: `API Key 限额${resetCadence ? `（${resetCadence}重置）` : ''}`,
        labelEn: `API key limit${resetCadenceEn !== 'key' ? ` (${resetCadenceEn} reset)` : ''}`,
        remainingPercent: limitRemaining !== null ? ((limitRemaining / limit) * 100) : null,
        used: usage ?? (limitRemaining !== null ? Math.max(0, limit - limitRemaining) : null),
        remaining: limitRemaining,
        total: limit,
        unit: 'USD',
      }));
    }
    const free = key?.free_model_daily_requests && typeof key.free_model_daily_requests === 'object' ? key.free_model_daily_requests : null;
    const freeLimit = toNumber(free?.limit);
    const freeUsed = toNumber(free?.used);
    const freeRemaining = toNumber(free?.remaining) ?? (freeLimit !== null && freeUsed !== null ? Math.max(0, freeLimit - freeUsed) : null);
    if (freeLimit !== null && freeLimit > 0) {
      windows.push(makeWindow({
        id: 'freeDaily',
        shortLabel: '免费日额',
        shortLabelEn: 'Free/day',
        label: '免费模型每日请求',
        labelEn: 'Free-model daily requests',
        remainingPercent: freeRemaining !== null ? ((freeRemaining / freeLimit) * 100) : null,
        used: freeUsed,
        remaining: freeRemaining,
        total: freeLimit,
        unit: 'reqs',
      }));
    }

    let balance = null;
    if (key?.is_management_key === true || key?.is_provisioning_key === true) {
      try {
        const credits = await fetchJson(`${source.baseUrl}/credits`, { headers, signal, fetchImpl });
        const d = credits?.data && typeof credits.data === 'object' ? credits.data : credits;
        const total = toNumber(d?.total_credits);
        const used = toNumber(d?.total_usage);
        if (total !== null && used !== null) {
          balance = {
            amount: round2(Math.max(0, total - used)),
            currency: 'USD',
            parts: [
              { label: '总额', labelEn: 'Total', amount: round2(total) },
              { label: '已用', labelEn: 'Used', amount: round2(used) },
            ],
          };
        }
      } catch (err) {
        if (err?.quotaCode === 'caller_aborted' || signal?.aborted) throw err;
      }
    }
    if (!balance && limit !== null && limit > 0) {
      balance = {
        amount: round2(Math.max(0, limitRemaining ?? 0)),
        currency: 'USD',
        parts: [
          { label: '限额', labelEn: 'Limit', amount: round2(limit) },
          { label: '已用', labelEn: 'Used', amount: round2(usage ?? 0) },
        ],
      };
    }
    if (windows.length === 0 && !balance) {
      // No spending limit and no credits endpoint for this key: report spend only.
      windows.push(makeWindow({
        id: 'unlimited',
        shortLabel: '未设限额',
        shortLabelEn: 'No limit',
        label: 'API Key 未设置限额',
        labelEn: 'API key has no spending limit',
        usedPercent: 0,
        used: usage,
        total: null,
        unit: 'USD',
      }));
    }
    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: balance ? 'balance' : 'plan',
      source: source.source,
      balance,
      windows,
      coverage: balance?.parts?.[0]?.label === '总额' ? 'OpenRouter 账户点数' : 'OpenRouter API Key 额度',
      coverageEn: balance?.parts?.[0]?.label === '总额' ? 'OpenRouter account credits' : 'OpenRouter API key allowance',
      note: balance?.parts?.[0]?.label === '总额'
        ? '余额来自 OpenRouter /api/v1/credits（Management Key）。单击胶囊立即刷新。'
        : '额度与用量来自 OpenRouter /api/v1/key。单击胶囊立即刷新。',
      noteEn: balance?.parts?.[0]?.label === '总额'
        ? 'Credits from OpenRouter /api/v1/credits (management key). Click chip to refresh.'
        : 'Allowance and usage from OpenRouter /api/v1/key. Click chip to refresh.',
      fetchedAt: now,
    });
  },
};

/* ============================================================================
 * 13. SiliconFlow (https://api.siliconflow.cn/v1/user/info)
 * ========================================================================== */
export const siliconflowAdapter = {
  id: 'siliconflow',
  name: 'SiliconFlow (硅基流动)',
  shortName: 'SiliconFlow',
  category: 'balance',
  tier: 'official',
  credentialRef: 'QUOTA_SILICONFLOW_API_KEY',
  defaultEnvRefs: ['SILICONFLOW_API_KEY'],
  description: '硅基流动账户余额（国内站 ¥ / 国际站 $）',
  descriptionEn: 'SiliconFlow account balance (China CNY / Global USD)',
  setupHintZh: '填写 SILICONFLOW_API_KEY 即可查询硅基流动余额。',
  setupHintEn: 'Provide SILICONFLOW_API_KEY to query your SiliconFlow balance.',

  match({ providerId = '' }) {
    return /siliconflow/i.test(String(providerId || '')) ? 95 : 0;
  },

  async resolveSource(runtime, { matchCtx = {} } = {}) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    const dshProfile = runtime.getDshProviderProfile?.(matchCtx.providerId);
    const refs = [override.credentialRef, ownDshApiKeyEnv(runtime, this, matchCtx.providerId), this.credentialRef, ...this.defaultEnvRefs].filter(Boolean);
    const cred = await resolveFirstCredential(runtime, refs);
    if (!cred) return null;
    const rawBase = override.baseUrl || dshProfile?.baseURL || 'https://api.siliconflow.cn';
    const isGlobal = urlMatchesHostSuffix(rawBase, ['siliconflow.com']);
    const origin = isGlobal ? 'https://api.siliconflow.com' : 'https://api.siliconflow.cn';
    return {
      token: cred.token,
      source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
      fingerprint: cred.fingerprint,
      origin,
      currency: isGlobal ? 'USD' : 'CNY',
    };
  },

  async fetch(runtime, source, { signal, matchCtx } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    let body;
    try {
      body = await fetchJson(`${source.origin}/v1/user/info`, {
        headers: { authorization: `Bearer ${source.token}` },
        signal,
        fetchImpl: runtime.fetchImpl,
      });
    } catch (err) {
      // SiliconFlow global (.com) deprecated /v1/user/info with HTTP 410 Gone (code 20092):
      // degrade cleanly to local DSH telemetry instead of surfacing a cryptic network error.
      if (err?.httpStatus === 410) {
        let tel = null;
        try { tel = await runtime.getProviderTelemetry?.(matchCtx?.providerId || 'siliconflow'); } catch {}
        return buildStatusSnapshot(this, {
          status: 'telemetry',
          kind: 'telemetry',
          source: source.source,
          plan: { productName: 'SiliconFlow', version: '', level: '', validEnd: '', renewAt: '' },
          coverage: `SiliconFlow (${source.origin})`,
          coverageEn: `SiliconFlow (${source.origin})`,
          statusMessage: 'SiliconFlow 已下线 /v1/user/info 余额接口（HTTP 410，2026-08-14 起全面停用），当前展示本机 DSH 实时统计用量',
          statusMessageEn: 'SiliconFlow retired /v1/user/info on 2026-08-14 (HTTP 410); showing local DSH usage telemetry',
          note: '官方已全面下线 /v1/user/info 且暂无替代公开余额接口，Token/速度由 DSH 本地实时统计。',
          noteEn: 'Official /v1/user/info is retired with no public balance API replacement; tokens & speed are tracked locally by DSH.',
          telemetry: {
            protocol: 'openai-completions',
            protocolLabel: 'OpenAI Chat Completions',
            baseHost: source.origin.replace(/^https?:\/\//, ''),
            todayTokens: tel?.todayTokens ?? 0,
            todayRequests: tel?.todayRequests ?? 0,
            totalTokens: tel?.totalTokens ?? 0,
            totalRequests: tel?.totalRequests ?? 0,
            avgTps: tel?.avgTps ?? null,
            avgTtftMs: tel?.avgTtftMs ?? null,
            cacheHitPercent: tel?.cacheHitPercent ?? null,
          },
          fetchedAt: now,
        });
      }
      throw err;
    }
    const d = body?.data || {};
    const parsed = parseCurrency(d.totalBalance ?? d.balance, d.currency || source.currency || 'CNY');
    if (!parsed) throw quotaError('parse_error', 'SiliconFlow user/info missing balance');
    const parts = [];
    const charge = parseCurrency(d.chargeBalance, parsed.currency);
    const gift = parseCurrency(d.balance, parsed.currency);
    if (charge && gift && d.totalBalance != null && gift.amount > 0 && charge.amount > 0) {
      parts.push({ label: '充值', labelEn: 'Top-up', amount: charge.amount });
      parts.push({ label: '赠送', labelEn: 'Bonus', amount: gift.amount });
    }
    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: 'balance',
      source: source.source,
      balance: { amount: parsed.amount, currency: parsed.currency, parts },
      coverage: 'SiliconFlow 全部模型',
      coverageEn: 'All SiliconFlow models',
      note: '余额来自 SiliconFlow /v1/user/info。单击胶囊立即刷新。',
      noteEn: 'Balance from SiliconFlow /v1/user/info. Click chip to refresh.',
      fetchedAt: now,
    });
  },
};

/* ============================================================================
 * 14. OpenCode Go (https://opencode.ai/console/api/go/status)
 * ========================================================================== */
const OPENCODE_MICROCENTS_PER_USD = 1e8;

export const opencodeAdapter = {
  id: 'opencode',
  name: 'OpenCode Go',
  shortName: 'OpenCode',
  category: 'plan',
  tier: 'beta',
  credentialRef: 'QUOTA_OPENCODE_API_KEY',
  defaultEnvRefs: ['OPENCODE_API_KEY'],
  description: 'OpenCode / OpenCode Go 5小时、每周与月度订阅额度（复用 DSH OPENCODE_API_KEY）',
  descriptionEn: 'OpenCode Go 5h, weekly, and monthly subscription meters (reuses DSH OPENCODE_API_KEY)',
  setupHintZh: '在 DSH「设置 → 模型」添加 opencode / opencode-go（OPENCODE_API_KEY）即可自动识别。',
  setupHintEn: 'Add opencode / opencode-go in DSH Settings → Models (OPENCODE_API_KEY).',

  match({ providerId = '' }) {
    return /^opencode/i.test(String(providerId || '')) ? 95 : 0;
  },

  async resolveSource(runtime, { matchCtx = {} } = {}) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    const dshProfile = runtime.getDshProviderProfile?.(matchCtx.providerId);
    const refs = [override.credentialRef, ownDshApiKeyEnv(runtime, this, matchCtx.providerId), this.credentialRef, ...this.defaultEnvRefs].filter(Boolean);
    const cred = await resolveFirstCredential(runtime, refs);
    if (!cred) return null;
    return {
      token: cred.token,
      source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
      fingerprint: cred.fingerprint,
    };
  },

  async fetch(runtime, source, { signal } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    const headers = { authorization: `Bearer ${source.token}` };
    const fetchImpl = runtime.fetchImpl;
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    if (override.extra?.orgId) headers['x-opencode-org-id'] = String(override.extra.orgId).slice(0, 80);
    const windows = [];

    // 1. Official: /inference/go/v1/usage → rolling / weekly / monthly { status, percent, resetsAt }
    const usageUrls = [
      'https://opencode.ai/inference/go/v1/usage', // documented (current)
      'https://opencode.ai/zen/go/v1/usage', // documented legacy alias, identical payload
    ];
    for (const url of usageUrls) {
      try {
        const pub = await fetchJson(url, { headers, signal, fetchImpl });
        const u = pub?.usage;
        for (const [k, id, sZh, sEn, lZh, lEn] of [
          ['rolling', 'fiveHour', '5时', '5h', '滚动 5小时窗口', 'Rolling 5-hour window'],
          ['weekly', 'weekly', '7天', '7d', '本周窗口', 'Weekly window'],
          ['monthly', 'monthly', '月度', 'Mo', '月度窗口', 'Monthly window'],
        ]) {
          const w = u?.[k];
          const pct = toNumber(w?.percent);
          if (!w || pct === null || pct < 0) continue;
          const exhausted = String(w.status || '').toLowerCase() === 'rate-limited';
          windows.push(makeWindow({
            id,
            shortLabel: sZh,
            shortLabelEn: sEn,
            label: lZh,
            labelEn: lEn,
            usedPercent: exhausted ? 100 : pct,
            resetsAt: w.resetsAt || null,
          }));
        }
        if (windows.length > 0) break;
      } catch (err) {
        if (err?.quotaCode === 'caller_aborted' || signal?.aborted) throw err;
        if (err?.httpStatus === 403) {
          throw quotaError('auth_failed', '该 Key 没有 OpenCode Go 订阅（EntitlementError: OpenCode Go subscription required）');
        }
        if (err?.quotaCode === 'auth_failed') {
          throw quotaError('auth_failed', 'OpenCode API Key 无效或已过期');
        }
        // A missing / renamed endpoint is not fatal: the next source is tried.
      }
    }

    // 2. Last resort: legacy console status endpoint (note: relies on browser session cookies;
    //    Bearer API keys usually receive 401/403 here).
    if (windows.length === 0) {
      let st = null;
      try {
        st = await fetchJson('https://opencode.ai/console/api/go/status', { headers, signal, fetchImpl });
      } catch (err) {
        if (err?.quotaCode === 'caller_aborted' || signal?.aborted) throw err;
        if (err?.quotaCode === 'auth_failed') {
          throw quotaError('auth_failed', 'OpenCode Go 用量接口不可用（兜底 /console/api/go/status 仅支持浏览器会话 Cookie）');
        }
        throw err;
      }
      const meters = st?.access?.meters;
      if (meters && typeof meters === 'object') {
        for (const [k, id, sZh, sEn, lZh, lEn] of [
          ['fiveHour', 'fiveHour', '5时', '5h', '滚动 5小时窗口', 'Rolling 5-hour window'],
          ['week', 'weekly', '7天', '7d', '本周窗口', 'Weekly window'],
          ['month', 'monthly', '月度', 'Mo', '月度窗口', 'Monthly window'],
        ]) {
          const m = meters[k];
          const lim = toNumber(m?.limitMicroCents);
          const used = toNumber(m?.usedMicroCents);
          if (lim && lim > 0 && used !== null) {
            const totalUsd = round2(lim / OPENCODE_MICROCENTS_PER_USD);
            const usedUsd = round2(used / OPENCODE_MICROCENTS_PER_USD);
            windows.push(makeWindow({
              id,
              shortLabel: sZh,
              shortLabelEn: sEn,
              label: lZh,
              labelEn: lEn,
              usedPercent: round1(clampPct((used / lim) * 100)),
              used: usedUsd,
              remaining: round2(Math.max(0, totalUsd - usedUsd)),
              total: totalUsd,
              unit: 'USD',
              resetsAt: m.resetsAt || (k === 'month' ? st?.access?.endsAt : null),
            }));
          }
        }
      }
    }

    if (!windows.length) throw quotaError('parse_error', 'OpenCode Go returned no quota windows');
    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: 'plan',
      source: source.source,
      plan: { productName: 'OpenCode Go', version: '', level: '', validEnd: '', renewAt: '' },
      windows,
      coverage: 'OpenCode Go 订阅池（5 小时窗为月额度的滚动部分，周一 00:00 UTC 重置周额度）',
      coverageEn: 'OpenCode Go subscription pool (rolling 5h window is part of the monthly allowance; weekly resets Monday 00:00 UTC)',
      note: '数据来自 OpenCode Go 官方用量接口 /inference/go/v1/usage。单击胶囊立即刷新。',
      noteEn: 'Quota from the documented OpenCode Go endpoint /inference/go/v1/usage. Click chip to refresh.',
      fetchedAt: now,
    });
  },
};

/* ============================================================================
 * 15. StepFun Step Plan (https://api.stepfun.com/step_plan/v1/usage)
 * ========================================================================== */
export const stepfunAdapter = {
  id: 'stepfun',
  name: 'StepFun (阶跃星辰)',
  shortName: 'StepFun',
  category: 'plan',
  tier: 'beta',
  credentialRef: 'QUOTA_STEPFUN_API_KEY',
  defaultEnvRefs: ['STEPFUN_API_KEY'],
  description: 'StepFun Step Plan 月度订阅 Credit 池与有效期',
  descriptionEn: 'StepFun Step Plan monthly subscription credit bucket & expiry',
  setupHintZh: '填写 STEPFUN_API_KEY 即可查询 Step Plan 月度套餐额度。',
  setupHintEn: 'Provide STEPFUN_API_KEY to query your Step Plan subscription bucket.',

  match({ providerId = '', modelId = '' }) {
    const p = String(providerId || '').toLowerCase();
    const m = String(modelId || '').toLowerCase();
    if (/stepfun/.test(p)) return 95;
    if (/^step[-_.]/.test(m)) return 85;
    return 0;
  },

  async resolveSource(runtime, { matchCtx = {} } = {}) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    const official = isOfficialBaseUrl(override.baseUrl, ['api.stepfun.com', 'api.stepfun.ai']);
    const dshProfile = runtime.getDshProviderProfile?.(matchCtx.providerId);
    const refs = official
      ? [override.credentialRef, ownDshApiKeyEnv(runtime, this, matchCtx.providerId), this.credentialRef, ...this.defaultEnvRefs].filter(Boolean)
      : [override.credentialRef, this.credentialRef].filter(Boolean);
    const cred = await resolveFirstCredential(runtime, refs);
    if (!cred) return null;
    const isGlobal = urlMatchesHostSuffix(override.baseUrl || dshProfile?.baseURL, ['stepfun.ai']);
    const defaultOrigin = isGlobal ? 'https://api.stepfun.ai' : 'https://api.stepfun.com';
    return {
      token: cred.token,
      source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
      fingerprint: `${isGlobal ? 'ai' : 'cn'}:${cred.fingerprint}`,
      baseUrl: (override.baseUrl || defaultOrigin).replace(/\/+$/, ''),
      currency: isGlobal ? 'USD' : 'CNY',
    };
  },

  async fetch(runtime, source, { signal, matchCtx } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    const headers = { authorization: `Bearer ${source.token}` };
    const fetchImpl = runtime.fetchImpl;
    const body = await fetchJson(`${source.baseUrl}/step_plan/v1/usage`, { headers, signal, fetchImpl });
    const quota = body?.quota && typeof body.quota === 'object' ? body.quota : {};
    const windows = [];

    // Rate-limit windows, when the plan reports them (used_percent, or total + remaining).
    (Array.isArray(quota.windows) ? quota.windows : []).forEach((w, index) => {
      if (!w || typeof w !== 'object') return;
      const pct = toNumber(w.used_percent);
      const total = toNumber(w.total);
      const remaining = toNumber(w.remaining);
      if (pct === null && !(total > 0 && remaining !== null)) return;
      const name = String(w.type || w.window || w.name || `window_${index + 1}`).slice(0, 24);
      const window = makeWindow({
        id: `win_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || index + 1}`,
        shortLabel: name.slice(0, 8),
        shortLabelEn: name.slice(0, 8),
        label: `${name} 窗口`,
        labelEn: `${name} window`,
        usedPercent: pct,
        used: total !== null && remaining !== null ? Math.max(0, total - remaining) : null,
        remaining,
        total,
        unit: 'credits',
        resetsAt: w.resets_at_ms ?? null,
      });
      if (window) windows.push(window);
    });

    // Credit buckets: the subscription pool plus any 加油包 (top-up packs with their own expiry).
    // Credit amounts are integer strings; 1 CNY = 1,000,000 credits.
    (Array.isArray(quota.credit_buckets) ? quota.credit_buckets : []).forEach((bucket, index) => {
      if (!bucket || typeof bucket !== 'object') return;
      const total = toNumber(bucket.total);
      const remaining = toNumber(bucket.remaining);
      if (!(total > 0) || remaining === null || remaining < 0) return;
      const subscription = bucket.type === 'subscription';
      const used = Math.max(0, total - remaining);
      windows.push(makeWindow({
        id: subscription ? 'monthly' : `addon_${index + 1}`,
        shortLabel: subscription ? '月度' : '加油包',
        shortLabelEn: subscription ? 'Mo' : 'Add-on',
        label: subscription ? '月度 Credit 池' : `加油包 ${index + 1}`,
        labelEn: subscription ? 'Monthly credit pool' : `Top-up pack ${index + 1}`,
        usedPercent: toNumber(bucket.used_percent) ?? round1(clampPct((used / total) * 100)),
        used,
        remaining,
        total,
        unit: 'credits',
        resetsAt: subscription ? (bucket.resets_at_ms ?? null) : (bucket.expires_at_ms ?? null),
        expires: !subscription,
      }));
    });

    if (windows.length > 0) {
      const expMs = normalizeResetMs(body?.plan?.subscription?.expires_at_ms);
      const validEnd = typeof expMs === 'number' ? new Date(expMs).toISOString().slice(0, 10) : '';
      return buildStatusSnapshot(this, {
        status: 'ok',
        kind: 'plan',
        source: source.source,
        plan: { productName: body?.plan?.name || 'StepFun Step Plan', tier: 'plan', tierLabel: 'Plan', version: '', level: 'plan', validEnd, renewAt: '' },
        windows,
        coverage: 'StepFun Step Plan 全部模型',
        coverageEn: 'All StepFun Step Plan models',
        note: '数据来自 StepFun /step_plan/v1/usage（1 元 = 1,000,000 Credit）。单击胶囊立即刷新。',
        noteEn: 'Quota from StepFun /step_plan/v1/usage (1 CNY = 1,000,000 credits). Click chip to refresh.',
        fetchedAt: now,
      });
    }

    // No Step Plan on this key: fall back to the pay-as-you-go account balance.
    // NOTE: In StepFun `/v1/accounts`, `balance` is the spendable balance, whereas
    // `total_cash_balance` is cumulative historical deposits (NOT remaining cash).
    try {
      const acct = await fetchJson(`${source.baseUrl}/v1/accounts`, { headers, signal, fetchImpl });
      const a = acct?.data && typeof acct.data === 'object' && !Array.isArray(acct.data) ? acct.data : acct;
      const cash = toNumber(a?.cash_balance);
      const voucher = toNumber(a?.voucher_balance);
      const cumCash = toNumber(a?.total_cash_balance);
      const totalVoucher = toNumber(a?.total_voucher_balance);
      const amount = toNumber(a?.balance) ?? ((cash !== null || voucher !== null) ? round2((cash ?? 0) + (voucher ?? 0)) : null);
      if (amount !== null) {
        const parts = [
          cash !== null ? { label: '现金余额', labelEn: 'Cash', amount: round2(cash) } : null,
          voucher !== null ? { label: '代金券', labelEn: 'Vouchers', amount: round2(voucher) } : null,
          cash === null && cumCash !== null ? { label: '累计充值', labelEn: 'Total deposited', amount: round2(cumCash) } : null,
          voucher === null && totalVoucher !== null ? { label: '累计代金券', labelEn: 'Total vouchers', amount: round2(totalVoucher) } : null,
        ].filter(Boolean);
        return buildStatusSnapshot(this, {
          status: 'ok',
          kind: 'balance',
          source: source.source,
          plan: { productName: 'StepFun 按量付费', tier: 'payg', tierLabel: 'PAYG', version: '', level: 'payg', validEnd: '', renewAt: '' },
          balance: { amount: round2(amount), currency: source.currency || 'CNY', note: 'PAYG', parts },
          coverage: 'StepFun 按量付费钱包余额（Step Plan 套餐窗口需订阅 Key）',
          coverageEn: 'StepFun pay-as-you-go wallet (Step Plan windows need a subscription key)',
          note: '该 Key 未订阅 Step Plan，显示的是按量付费账户余额（/v1/accounts）。单击胶囊立即刷新。',
          noteEn: 'No Step Plan on this key; showing the pay-as-you-go account balance (/v1/accounts). Click chip to refresh.',
          fetchedAt: now,
        });
      }
    } catch (err) {
      if (err?.quotaCode === 'caller_aborted' || signal?.aborted) throw err;
    }
    return buildStatusSnapshot(this, {
      status: 'telemetry',
      kind: 'telemetry',
      source: source.source,
      plan: { productName: 'StepFun API Key', version: '', level: '', validEnd: '', renewAt: '' },
      coverage: 'StepFun（未订阅 Step Plan）',
      coverageEn: 'StepFun (no Step Plan)',
      statusMessage: '当前 StepFun Key 未订阅 Step Plan，且未能读取按量余额；当前展示本机 DSH 实时用量',
      statusMessageEn: 'This StepFun key has no Step Plan and the pay-as-you-go balance was unavailable; showing local DSH usage telemetry',
      note: '订阅 Step Plan 后即可显示月度 Credit 池与加油包。',
      noteEn: 'Subscribe to Step Plan to see the monthly credit pool and top-up packs.',
      telemetry: await localTelemetry(runtime, matchCtx?.providerId || 'stepfun', 'openai-completions', 'OpenAI Chat Completions', 'api.stepfun.com'),
      fetchedAt: now,
    });
  },
};

/* ============================================================================
 * 16. Ollama Cloud (https://ollama.com/api/balance)
 * ========================================================================== */
export const ollamaCloudAdapter = {
  id: 'ollama',
  name: 'Ollama Cloud',
  shortName: 'Ollama',
  category: 'plan',
  tier: 'beta',
  credentialRef: 'QUOTA_OLLAMA_API_KEY',
  defaultEnvRefs: ['OLLAMA_API_KEY'],
  description: 'Ollama Cloud 官方套餐额度与充值余额（/api/balance）',
  descriptionEn: 'Ollama Cloud subscription allowance & purchased balance (/api/balance)',
  setupHintZh: '填写 OLLAMA_API_KEY 即可查询 Ollama Cloud 额度（本地 11434 代理走自定义 API）。',
  setupHintEn: 'Provide OLLAMA_API_KEY for Ollama Cloud (local 11434 uses DSH custom API).',

  match({ providerId = '' }) {
    return /^ollama(-cloud)?$/i.test(String(providerId || '')) ? 92 : 0;
  },

  async resolveSource(runtime, { matchCtx = {} } = {}) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    const official = isOfficialBaseUrl(override.baseUrl, ['ollama.com']);
    const dshProfile = runtime.getDshProviderProfile?.(matchCtx.providerId);
    const refs = official
      ? [override.credentialRef, ownDshApiKeyEnv(runtime, this, matchCtx.providerId), this.credentialRef, ...this.defaultEnvRefs].filter(Boolean)
      : [override.credentialRef, this.credentialRef].filter(Boolean);
    const cred = await resolveFirstCredential(runtime, refs);
    if (!cred) return null;
    return {
      token: cred.token,
      source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
      fingerprint: cred.fingerprint,
      baseUrl: (override.baseUrl || 'https://ollama.com').replace(/\/+$/, ''),
    };
  },

  async fetch(runtime, source, { signal } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    const body = await fetchJson(`${source.baseUrl}/api/balance`, {
      headers: { authorization: `Bearer ${source.token}` },
      signal,
      fetchImpl: runtime.fetchImpl,
    });
    const inc = body?.included && typeof body.included === 'object' ? body.included : null;
    const pur = body?.purchased && typeof body.purchased === 'object' ? body.purchased : null;
    const windows = [];

    if (inc?.session && toNumber(inc.session.remaining_percent) !== null) {
      windows.push(makeWindow({
        id: 'fiveHour',
        shortLabel: '5时',
        shortLabelEn: '5h',
        label: '会话窗口',
        labelEn: 'Session window',
        remainingPercent: toNumber(inc.session.remaining_percent),
        resetsAt: inc.session.resets_at ?? null,
      }));
    }
    if (inc?.weekly && toNumber(inc.weekly.remaining_percent) !== null) {
      windows.push(makeWindow({
        id: 'weekly',
        shortLabel: '7天',
        shortLabelEn: '7d',
        label: '本周窗口',
        labelEn: 'Weekly window',
        remainingPercent: toNumber(inc.weekly.remaining_percent),
        resetsAt: inc.weekly.resets_at ?? null,
      }));
    }
    if (inc && toNumber(inc.allowance_usd) > 0 && toNumber(inc.balance_usd) !== null) {
      const allowance = toNumber(inc.allowance_usd);
      const left = Math.max(0, Math.min(allowance, toNumber(inc.balance_usd)));
      const used = round2(allowance - left);
      windows.push(makeWindow({
        id: 'monthly',
        shortLabel: '月度',
        shortLabelEn: 'Mo',
        label: '套餐额度池',
        labelEn: 'Included allowance',
        usedPercent: round1(clampPct((used / allowance) * 100)),
        used,
        remaining: round2(left),
        total: round2(allowance),
        unit: 'USD',
        resetsAt: inc.period?.until ?? null,
      }));
    }

    // Purchased usage credits are spent after the included allowance; show them next to the plan windows.
    const purchasedUsd = toNumber(pur?.balance_usd);
    const purchasedBalance = purchasedUsd !== null && purchasedUsd >= 0
      ? { amount: round2(purchasedUsd), currency: 'USD', note: '已购买 credits / purchased' }
      : null;
    if (windows.length > 0) {
      return buildStatusSnapshot(this, {
        status: 'ok',
        kind: 'plan',
        source: source.source,
        plan: { productName: 'Ollama Cloud', version: '', level: '', validEnd: '', renewAt: '' },
        windows,
        balance: purchasedBalance,
        coverage: 'Ollama Cloud 全部模型',
        coverageEn: 'All Ollama Cloud models',
        note: '数据来自 Ollama Cloud /api/balance。单击胶囊立即刷新。',
        noteEn: 'Quota from Ollama Cloud /api/balance. Click chip to refresh.',
        fetchedAt: now,
      });
    }

    const bought = toNumber(pur?.balance_usd);
    if (bought !== null && bought >= 0) {
      return buildStatusSnapshot(this, {
        status: 'ok',
        kind: 'balance',
        source: source.source,
        balance: { amount: round2(bought), currency: 'USD' },
        coverage: 'Ollama Cloud 充值余额',
        coverageEn: 'Ollama Cloud purchased balance',
        fetchedAt: now,
      });
    }
    throw quotaError('parse_error', 'Ollama Cloud balance response empty');
  },
};

export const EXTRA_BUILTIN_ADAPTERS = [
  deepseekAdapter,
  openrouterAdapter,
  siliconflowAdapter,
  opencodeAdapter,
  stepfunAdapter,
  ollamaCloudAdapter,
  codexAdapter,
  claudeAdapter,
  geminiAdapter,
  grokAdapter,
  minimaxAdapter,
  kimiAdapter,
  antigravityAdapter,
  ohMyPiAdapter,
  workbuddyAdapter,
  copilotAdapter,
];
