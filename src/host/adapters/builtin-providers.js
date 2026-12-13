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

    if (windows.length === 0 && !balance) {
      throw quotaError('parse_error', 'Codex response contained no rate_limit windows');
    }

    const planName = tierLabel ? `ChatGPT ${tierLabel}` : 'Codex Plan';
    const validEnd = source.jwtClaims?.activeUntil || '';
    const windowSummaryZh = windows.length === 1 && windows[0].id === 'weekly'
      ? `${planName}（仅周窗口）`
      : `${planName} 订阅额度池`;

    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: windows.length > 0 ? 'plan' : 'balance',
      source: source.source,
      plan: { productName: planName, tier, tierLabel, version: '', level: tier, validEnd, renewAt: '' },
      windows,
      balance,
      coverage: windowSummaryZh,
      coverageEn: `${planName} subscription pool`,
      note: '数据来自 Codex OAuth 账号订阅额度池（窗口按账号等级自动识别）。单击胶囊立即刷新。',
      noteEn: 'Codex OAuth subscription pool (windows adapt automatically to Plus/Pro/Team tier). Click chip to refresh.',
      fetchedAt: now,
    });
  },
};

/* ============================================================================
 * 3. Claude (Anthropic Claude Code OAuth — ~/.claude/.credentials.json)
 * ========================================================================== */
function parseClaudeTier(oauthObj) {
  const sub = String(oauthObj?.subscriptionType || oauthObj?.subscription_type || '').trim().toLowerCase();
  const rateTier = String(oauthObj?.rateLimitTier || oauthObj?.rate_limit_tier || '').trim().toLowerCase();
  if (rateTier.includes('20x')) return { tier: 'max_20x', tierLabel: 'Max 20x', productName: 'Claude Max 20x' };
  if (rateTier.includes('5x')) return { tier: 'max_5x', tierLabel: 'Max 5x', productName: 'Claude Max 5x' };
  if (sub === 'max' || rateTier.includes('max')) return { tier: 'max', tierLabel: 'Max', productName: 'Claude Max' };
  if (sub === 'pro' || rateTier.includes('pro')) return { tier: 'pro', tierLabel: 'Pro', productName: 'Claude Pro' };
  if (sub === 'team') return { tier: 'team', tierLabel: 'Team', productName: 'Claude Team' };
  if (sub === 'enterprise') return { tier: 'enterprise', tierLabel: 'Enterprise', productName: 'Claude Enterprise' };
  if (sub === 'free') return { tier: 'free', tierLabel: 'Free', productName: 'Claude Free' };
  return { tier: sub || '', tierLabel: sub ? sub[0].toUpperCase() + sub.slice(1) : '', productName: 'Claude Pro / Max' };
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
    const body = await fetchJson(`${source.baseUrl}/api/oauth/usage`, {
      headers: {
        authorization: `Bearer ${source.token}`,
        'anthropic-beta': 'oauth-2025-04-20',
      },
      signal,
      fetchImpl: runtime.fetchImpl,
    });
    const windows = [];
    for (const [field, id, shortLabel, shortLabelEn, label, labelEn] of [
      ['five_hour', 'fiveHour', '5时', '5h', '5小时窗口', '5-hour window'],
      ['seven_day', 'weekly', '7天', '7d', '本周窗口', '7-day window'],
      ['seven_day_sonnet', 'weeklySonnet', 'Sonnet', 'Sonnet', '本周 Sonnet 窗口', '7d Sonnet window'],
      ['seven_day_opus', 'weeklyOpus', 'Opus', 'Opus', '本周 Opus 窗口', '7d Opus window'],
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
      coverage: `${ti.productName} 订阅池全部模型`,
      coverageEn: `All models in ${ti.productName}`,
      note: '额度池为账号级共享。单击胶囊立即刷新。',
      noteEn: 'Account-level Claude subscription pool. Click chip to refresh.',
      fetchedAt: now,
    });
  },
};

/* ============================================================================
 * 4. MiniMax Coding / Token Plan
 * ========================================================================== */
export const minimaxAdapter = {
  id: 'minimax',
  name: 'MiniMax',
  shortName: 'MiniMax',
  category: 'plan',
  tier: 'beta',
  credentialRef: 'QUOTA_MINIMAX_API_KEY',
  defaultEnvRefs: ['MINIMAX_CN_API_KEY', 'MINIMAX_API_KEY', 'MINIMAX_CODING_API_KEY'],
  description: 'MiniMax / MiniMax CN Coding & Token Plan 5小时与每周额度',
  descriptionEn: 'MiniMax / MiniMax CN Coding & Token Plan 5h & weekly quota windows',
  setupHintZh: '在 MiniMax 控制台创建 Coding/Token Plan Key 后填入（DSH 中 minimax-cn 自动复用 MINIMAX_CN_API_KEY）。',
  setupHintEn: 'Create a Coding/Token Plan key in the MiniMax console (minimax-cn reuses MINIMAX_CN_API_KEY automatically).',

  match({ providerId = '', modelId = '' }) {
    const p = String(providerId || '').toLowerCase();
    const m = String(modelId || '').toLowerCase();
    if (/minimax/.test(p)) return 95;
    if (/^(minimax|abab)/.test(m)) return 88;
    return 0;
  },

  async resolveSource(runtime, { matchCtx = {} } = {}) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    const official = isOfficialBaseUrl(override.baseUrl, ['api.minimaxi.com', 'api.minimax.cn', 'api.minimax.io']);
    const dshProfile = runtime.getDshProviderProfile?.(matchCtx.providerId);
    const pLower = String(matchCtx.providerId || '').toLowerCase();
    const isGlobal = pLower === 'minimax' || String(dshProfile?.baseURL || '').includes('minimax.io');
    const orderedEnv = isGlobal
      ? ['MINIMAX_API_KEY', 'MINIMAX_CN_API_KEY', 'MINIMAX_CODING_API_KEY']
      : ['MINIMAX_CN_API_KEY', 'MINIMAX_API_KEY', 'MINIMAX_CODING_API_KEY'];
    const refs = official
      ? [override.credentialRef, ownDshApiKeyEnv(runtime, this, matchCtx.providerId), this.credentialRef, ...orderedEnv].filter(Boolean)
      : [override.credentialRef, this.credentialRef].filter(Boolean);
    const cred = await resolveFirstCredential(runtime, refs);
    if (!cred) return null;
    const defaultOrigin = isGlobal ? 'https://api.minimax.io' : 'https://api.minimaxi.com';
    return {
      token: cred.token,
      source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
      fingerprint: `${isGlobal ? 'io' : 'cn'}:${cred.fingerprint}`,
      baseUrl: (override.baseUrl || defaultOrigin).replace(/\/+$/, ''),
      isOfficial: official,
    };
  },

  async fetch(runtime, source, { signal } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    let body;
    try {
      body = await fetchJson(`${source.baseUrl}/v1/api/openplatform/coding_plan/remains`, {
        headers: { authorization: `Bearer ${source.token}` },
        signal,
        fetchImpl: runtime.fetchImpl,
      });
    } catch (err) {
      if (err?.quotaCode !== 'parse_error' || source.isOfficial === false) throw err;
      const altHost = source.baseUrl.includes('.io') ? 'https://www.minimax.io' : 'https://www.minimaxi.com';
      body = await fetchJson(`${altHost}/v1/token_plan/remains`, {
        headers: { authorization: `Bearer ${source.token}` },
        signal,
        fetchImpl: runtime.fetchImpl,
      });
    }
    const br = body?.base_resp;
    if (br && toNumber(br.status_code) !== 0) {
      throw quotaError(br.status_code === 401 || br.status_code === 403 ? 'auth_failed' : 'parse_error', `MiniMax status ${br.status_code}`);
    }
    const rows = Array.isArray(body?.model_remains)
      ? body.model_remains
      : (Array.isArray(body?.data?.model_remains) ? body.data.model_remains : []);
    const row = rows.find((r) => r && String(r.model_name || '').toLowerCase() === 'general')
      || rows.find((r) => /^minimax-m/i.test(String(r?.model_name || '')))
      || rows.find((r) => r && (toNumber(r.current_interval_remaining_percent) !== null || toNumber(r.current_weekly_remaining_percent) !== null));
    if (!row) throw quotaError('parse_error', 'MiniMax response missing model_remains row');
    const windows = [];
    const fiveRem = toNumber(row.current_interval_remaining_percent);
    if (fiveRem !== null) {
      windows.push(makeWindow({
        id: 'fiveHour',
        shortLabel: '5时',
        shortLabelEn: '5h',
        label: '5小时窗口',
        labelEn: '5-hour window',
        remainingPercent: fiveRem,
        resetsAt: row.end_time,
      }));
    }
    if (toNumber(row.current_weekly_status) === 1) {
      const wkRem = toNumber(row.current_weekly_remaining_percent);
      if (wkRem !== null) {
        windows.push(makeWindow({
          id: 'weekly',
          shortLabel: '7天',
          shortLabelEn: '7d',
          label: '本周窗口',
          labelEn: 'Weekly window',
          remainingPercent: wkRem,
          resetsAt: row.weekly_end_time,
        }));
      }
    }
    if (!windows.length) throw quotaError('parse_error', 'MiniMax response had no valid windows');
    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: 'plan',
      source: source.source,
      plan: { productName: 'MiniMax Coding Plan', version: '', level: '', validEnd: '', renewAt: '' },
      windows,
      coverage: 'MiniMax 套餐池',
      coverageEn: 'MiniMax plan pool',
      note: 'MiniMax 账号级套餐池。单击胶囊立即刷新。',
      noteEn: 'Account-level MiniMax plan pool. Click chip to refresh.',
      fetchedAt: now,
    });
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
      return {
        token: cred.token,
        source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
        fingerprint: cred.fingerprint,
        baseUrl: (override.baseUrl || 'https://api.kimi.com').replace(/\/+$/, ''),
        moonshotOrigin: String(matchCtx.providerId || '').toLowerCase() === 'moonshotai' ? 'https://api.moonshot.ai' : 'https://api.moonshot.cn',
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
        for (const [k, target] of [['limit_5h', 'fiveHour'], ['limit_7d', 'weekly'], ['limit_month_total', 'monthly']]) {
          const d = body.usages[k];
          const ratio = toNumber(d?.used_ratio ?? d?.usedRatio);
          if (ratio !== null) addWin(target, ratio * 100, d.reset_time ?? d.resetTime);
        }
      }
      const windows = ['fiveHour', 'weekly', 'monthly'].map((k) => map[k]).filter(Boolean);
      if (windows.length > 0) {
        return buildStatusSnapshot(this, {
          status: 'ok',
          kind: 'plan',
          source: source.source,
          plan: { productName: 'Kimi Code Plan', version: '', level: '', validEnd: '', renewAt: '' },
          windows,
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
    const raw = bal?.available_balance ?? bal?.balance ?? bal?.data?.available_balance ?? bal?.data?.balance;
    const v = toNumber(raw);
    if (v === null) throw quotaError('parse_error', 'Moonshot balance response invalid');
    const currency = moonOrigin.endsWith('.ai') ? 'USD' : 'CNY';
    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: 'balance',
      source: source.source,
      balance: { amount: round2(v), currency, note: 'PAYG' },
      coverage: 'Moonshot 按量余额',
      coverageEn: 'Moonshot PAYG balance',
      note: '按量付费余额。单击胶囊立即刷新。',
      noteEn: 'Moonshot PAYG balance. Click chip to refresh.',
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
        path.join(process.env.LOCALAPPDATA || '', 'github-copilot', 'hosts.json'),
        path.join(process.env.LOCALAPPDATA || '', 'github-copilot', 'apps.json'),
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
    const snaps = body?.quota_snapshots || {};
    const prem = snaps.premium_interactions;
    const windows = [];
    const resetAt = body?.quota_reset_date_utc || body?.quota_reset_date || null;
    if (prem && typeof prem === 'object' && !prem.unlimited) {
      const remPct = toNumber(prem.percent_remaining);
      const total = toNumber(prem.entitlement);
      const remaining = toNumber(prem.remaining);
      const used = total !== null && remaining !== null ? Math.max(0, total - remaining) : null;
      windows.push(makeWindow({
        id: 'monthly',
        shortLabel: '高级请求',
        shortLabelEn: 'Prem',
        label: '月度高级请求',
        labelEn: 'Monthly premium requests',
        remainingPercent: remPct,
        used,
        remaining,
        total,
        unit: 'reqs',
        resetsAt: resetAt,
      }));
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

    if (!windows.length) {
      return buildStatusSnapshot(this, {
        status: 'ok',
        kind: 'plan',
        source: source.source,
        plan: { productName: cpProductName, tier: rawCpTier, tierLabel: cpTierLabel, version: '', level: rawCpTier, validEnd: '', renewAt: '' },
        windows: [makeWindow({
          id: 'monthly',
          shortLabel: '额度',
          shortLabelEn: 'Quota',
          label: 'Copilot 订阅',
          labelEn: 'Copilot plan',
          usedPercent: 0,
          remainingPercent: 100,
          resetsAt: resetAt,
        })],
        coverage: 'GitHub Copilot 全部模型',
        coverageEn: 'All GitHub Copilot models',
        note: '当前套餐未限制高级请求或为不限量档位。',
        noteEn: 'Unlimited or unrestricted Copilot tier.',
        fetchedAt: now,
      });
    }
    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: 'plan',
      source: source.source,
      plan: { productName: cpProductName, tier: rawCpTier, tierLabel: cpTierLabel, version: '', level: rawCpTier, validEnd: '', renewAt: '' },
      windows,
      coverage: 'GitHub Copilot 高级模型池',
      coverageEn: 'GitHub Copilot premium model pool',
      note: '月度高级请求额度按账号共享。单击胶囊立即刷新。',
      noteEn: 'Account-level monthly premium request quota. Click chip to refresh.',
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
    const body = await fetchJson(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${source.token}`,
        'content-type': 'application/json',
      },
      body: source.projectId ? { project: source.projectId } : {},
      signal,
      fetchImpl: runtime.fetchImpl,
    });
    const buckets = Array.isArray(body?.buckets) ? body.buckets : [];
    const windows = [];
    for (const b of buckets.slice(0, 2)) {
      const remFrac = toNumber(b?.remainingFraction);
      if (remFrac === null) continue;
      const remPct = round1(clampPct(remFrac <= 1 ? remFrac * 100 : remFrac));
      const label = b.modelId || 'Gemini Quota';
      windows.push(makeWindow({
        id: windows.length === 0 ? 'fiveHour' : 'weekly',
        shortLabel: windows.length === 0 ? '主池' : '副池',
        shortLabelEn: windows.length === 0 ? 'Pool' : 'Alt',
        label,
        labelEn: label,
        remainingPercent: remPct,
        resetsAt: b.resetTime || null,
      }));
    }
    if (!windows.length) throw quotaError('parse_error', 'Gemini quota response had no buckets');
    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: 'plan',
      source: source.source,
      plan: { productName: 'Gemini Code Assist', version: '', level: '', validEnd: '', renewAt: '' },
      windows,
      coverage: 'Gemini 模型额度桶',
      coverageEn: 'Gemini model quota buckets',
      note: '数据来自 Gemini Code Assist 额度接口。',
      noteEn: 'Quota from Gemini Code Assist endpoint.',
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
  description: 'xAI Grok 余额/额度适配器（支持自定义管理端点或拓展脚本接入）',
  descriptionEn: 'xAI Grok balance/quota adapter (supports custom endpoint or drop-in script)',
  setupHintZh: 'xAI 推理 Key 无公开余额接口；请填写自定义额度端点，或放入 ~/.dsh/quota-adapters/grok.mjs。',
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
    const refs = [override.credentialRef, ownDshApiKeyEnv(runtime, this, matchCtx.providerId), this.credentialRef, ...this.defaultEnvRefs].filter(Boolean);
    const cred = await resolveFirstCredential(runtime, refs);
    if (!cred && !override.baseUrl) return null;
    return {
      token: cred?.token || '',
      baseUrl: (override.baseUrl || '').replace(/\/+$/, ''),
      source: cred ? (cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`) : 'custom-endpoint',
      fingerprint: cred ? cred.fingerprint : `grok:${sha16(override.baseUrl)}`,
    };
  },

  async fetch(runtime, source, { signal, matchCtx } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    if (!source.baseUrl) {
      let tel = null;
      try { tel = await runtime.getProviderTelemetry?.(matchCtx?.providerId || 'xai'); } catch {}
      return buildStatusSnapshot(this, {
        status: 'telemetry',
        kind: 'telemetry',
        source: source.source,
        plan: { productName: 'Grok (xAI)', version: 'OpenAI Chat Completions', level: '', validEnd: '', renewAt: '' },
        coverage: 'xAI Grok API Key',
        coverageEn: 'xAI Grok API Key',
        statusMessage: 'xAI 推理 Key 无公开余额接口，当前展示本机 DSH 实时统计用量（可在供应商设置填写自定义余额端点或放入 ~/.dsh/quota-adapters/grok.mjs）',
        statusMessageEn: 'xAI inference keys expose no public balance endpoint; showing local DSH usage telemetry',
        note: '当前展示本机 DSH 实时统计用量；如需余额可在插件设置配置自定义查询地址。',
        noteEn: 'Showing local DSH usage telemetry; set a custom endpoint in Settings if available.',
        telemetry: {
          protocol: 'openai-completions',
          protocolLabel: 'OpenAI Chat Completions',
          baseHost: 'api.x.ai',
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

/* ============================================================================
 * 9-11. Ecosystem Extensible Adapters: Antigravity, Oh My Pi, WorkBuddy
 * ========================================================================== */
function makeEcosystemAdapter({
  id,
  name,
  shortName,
  credentialRef,
  defaultEnvRefs,
  description,
  descriptionEn,
  matchPatterns,
  detectLocalFn,
  localHint,
  localHintEn,
}) {
  return {
    id,
    name,
    shortName,
    category: 'plan',
    tier: 'extensible',
    credentialRef,
    defaultEnvRefs,
    description,
    descriptionEn,
    setupHintZh: `也可填写自定义额度端点，或放入 ~/.dsh/quota-adapters/${id}.mjs 接入实时额度。`,
    setupHintEn: `Set a custom quota endpoint or drop ~/.dsh/quota-adapters/${id}.mjs for live quota.`,

    match({ providerId = '', modelId = '' }) {
      const p = String(providerId || '').toLowerCase();
      const m = String(modelId || '').toLowerCase();
      for (const re of matchPatterns) {
        if (re.test(p)) return 94;
        if (re.test(m)) return 86;
      }
      return 0;
    },

    async resolveSource(runtime) {
      const override = runtime.settings.providerOverrides?.[id] || {};
      const refs = [override.credentialRef, credentialRef, ...defaultEnvRefs].filter(Boolean);
      const cred = await resolveFirstCredential(runtime, refs);
      const baseUrl = (override.baseUrl || '').replace(/\/+$/, '');
      if (baseUrl) {
        return {
          token: cred?.token || '',
          baseUrl,
          source: cred ? `custom (${cred.ref})` : 'custom-endpoint',
          fingerprint: `${id}:${sha16(baseUrl + ':' + (cred?.fingerprint || ''))}`,
        };
      }
      if (runtime.settings.localCliAutoDiscovery && typeof detectLocalFn === 'function') {
        const local = detectLocalFn();
        if (local) {
          return {
            localDetected: true,
            localPath: local.path,
            source: local.label,
            fingerprint: `${id}:local:${sha16(local.path)}`,
          };
        }
      }
      if (cred) {
        return {
          token: cred.token,
          baseUrl: '',
          source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
          fingerprint: cred.fingerprint,
        };
      }
      return null;
    },

    async fetch(runtime, source, { signal } = {}) {
      const now = runtime.now ? runtime.now() : Date.now();
      if (source.baseUrl) {
        const body = await fetchJson(source.baseUrl, {
          headers: source.token ? { authorization: `Bearer ${source.token}` } : {},
          signal,
          fetchImpl: runtime.fetchImpl,
        });
        const windows = [];
        const p5 = toNumber(body?.fiveHour?.usedPercent ?? body?.usedPercent ?? body?.percent);
        const r5 = toNumber(body?.fiveHour?.remainingPercent ?? body?.remainingPercent);
        if (p5 !== null || r5 !== null) {
          windows.push(makeWindow({
            id: 'fiveHour',
            shortLabel: '5时',
            shortLabelEn: '5h',
            label: '当前窗口',
            labelEn: 'Primary window',
            usedPercent: p5,
            remainingPercent: r5,
            resetsAt: body?.fiveHour?.resetsAt ?? body?.resetsAt ?? null,
          }));
        }
        const p7 = toNumber(body?.weekly?.usedPercent);
        const r7 = toNumber(body?.weekly?.remainingPercent);
        if (p7 !== null || r7 !== null) {
          windows.push(makeWindow({
            id: 'weekly',
            shortLabel: '7天',
            shortLabelEn: '7d',
            label: '本周窗口',
            labelEn: 'Weekly window',
            usedPercent: p7,
            remainingPercent: r7,
            resetsAt: body?.weekly?.resetsAt ?? null,
          }));
        }
        if (windows.length > 0) {
          return buildStatusSnapshot(this, {
            status: 'ok',
            kind: 'plan',
            source: source.source,
            plan: { productName: body?.planName || name, version: '', level: '', validEnd: body?.validEnd || '', renewAt: '' },
            windows,
            coverage: `${name} 额度池`,
            coverageEn: `${name} quota pool`,
            fetchedAt: now,
          });
        }
        const bal = parseCurrency(body?.balance ?? body?.amount, body?.currency || 'USD');
        if (bal) {
          return buildStatusSnapshot(this, {
            status: 'ok',
            kind: 'balance',
            source: source.source,
            balance: bal,
            coverage: `${name} 余额`,
            coverageEn: `${name} balance`,
            fetchedAt: now,
          });
        }
        throw quotaError('parse_error', `${name} endpoint returned unrecognized payload`);
      }

      return buildStatusSnapshot(this, {
        status: 'stub',
        kind: 'plan',
        source: source.source,
        statusMessage: source.localDetected ? localHint : `已就绪可扩展适配器（${name}）：可在设置填入额度端点或放入 ~/.dsh/quota-adapters/${id}.mjs`,
        statusMessageEn: source.localDetected ? localHintEn : `Extensible adapter ready (${name}): set a custom endpoint in Settings or drop ~/.dsh/quota-adapters/${id}.mjs`,
        fetchedAt: now,
      });
    },
  };
}

export const antigravityAdapter = makeEcosystemAdapter({
  id: 'antigravity',
  name: 'Antigravity',
  shortName: 'Antigravity',
  credentialRef: 'QUOTA_ANTIGRAVITY_TOKEN',
  defaultEnvRefs: ['ANTIGRAVITY_API_KEY', 'ANTIGRAVITY_TOKEN'],
  description: 'Antigravity 额度适配器（自动检测 ~/.gemini/antigravity，支持自定义端点与脚本拓展）',
  descriptionEn: 'Antigravity quota adapter (detects ~/.gemini/antigravity + custom endpoint/script extension)',
  matchPatterns: [/antigravity/, /\bagy\b/],
  detectLocalFn() {
    const dir = path.join(os.homedir(), '.gemini', 'antigravity');
    return fs.existsSync(dir) ? { path: dir, label: 'local (~/.gemini/antigravity)' } : null;
  },
  localHint: '已检测到本机 ~/.gemini/antigravity；请在插件设置填写额度端点或放入 ~/.dsh/quota-adapters/antigravity.mjs 接入实时额度',
  localHintEn: 'Detected local ~/.gemini/antigravity; set an endpoint in Settings or drop ~/.dsh/quota-adapters/antigravity.mjs for live quota',
});

export const ohMyPiAdapter = makeEcosystemAdapter({
  id: 'oh-my-pi',
  name: 'Oh My Pi',
  shortName: 'OhMyPi',
  credentialRef: 'QUOTA_OMP_TOKEN',
  defaultEnvRefs: ['OH_MY_PI_API_KEY', 'OMP_API_KEY'],
  description: 'Oh My Pi / pi-ai 生态适配器（支持自动检测 ~/.pi/agent 或 ~/.omp 与自定义拓展）',
  descriptionEn: 'Oh My Pi / pi-ai ecosystem adapter (detects ~/.pi/agent or ~/.omp + extensible hook)',
  matchPatterns: [/oh[-_ ]?my[-_ ]?pi/, /\bomp\b/, /^pi[-_]/],
  detectLocalFn() {
    for (const rel of [['.omp'], ['.pi', 'agent']]) {
      const dir = path.join(os.homedir(), ...rel);
      if (fs.existsSync(dir)) return { path: dir, label: `local (~/${rel.join('/')})` };
    }
    return null;
  },
  localHint: '已检测到本机 Oh My Pi 目录；可在设置绑定自定义端点或放入 ~/.dsh/quota-adapters/oh-my-pi.mjs 接入实时额度',
  localHintEn: 'Detected local Oh My Pi directory; bind a custom endpoint or drop ~/.dsh/quota-adapters/oh-my-pi.mjs',
});

export const workbuddyAdapter = makeEcosystemAdapter({
  id: 'workbuddy',
  name: 'WorkBuddy',
  shortName: 'WorkBuddy',
  credentialRef: 'QUOTA_WORKBUDDY_TOKEN',
  defaultEnvRefs: ['WORKBUDDY_API_KEY', 'WORKBUDDY_TOKEN'],
  description: 'WorkBuddy 用量与额度适配器（自动检测 ~/.workbuddy/workbuddy.db 与自定义拓展）',
  descriptionEn: 'WorkBuddy usage & quota adapter (detects ~/.workbuddy/workbuddy.db + extensible hook)',
  matchPatterns: [/workbuddy/, /work-buddy/, /\bwb[-_]/],
  detectLocalFn() {
    const db = path.join(os.homedir(), '.workbuddy', 'workbuddy.db');
    return fs.existsSync(db) ? { path: db, label: 'local (~/.workbuddy/workbuddy.db)' } : null;
  },
  localHint: '已检测到 ~/.workbuddy/workbuddy.db；可在设置配置额度端点或通过 ~/.dsh/quota-adapters/workbuddy.mjs 拓展读取',
  localHintEn: 'Detected ~/.workbuddy/workbuddy.db; configure an endpoint or drop ~/.dsh/quota-adapters/workbuddy.mjs',
});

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

    // 1. Try /credits (total_credits & total_usage)
    try {
      const body = await fetchJson(`${source.baseUrl}/credits`, { headers, signal, fetchImpl });
      const d = body?.data || body;
      const total = toNumber(d?.total_credits);
      const used = toNumber(d?.total_usage);
      if (total !== null && used !== null) {
        const remaining = round2(Math.max(0, total - used));
        return buildStatusSnapshot(this, {
          status: 'ok',
          kind: 'balance',
          source: source.source,
          balance: {
            amount: remaining,
            currency: 'USD',
            parts: [
              { label: '总额', labelEn: 'Total', amount: round2(total) },
              { label: '已用', labelEn: 'Used', amount: round2(used) },
            ],
          },
          coverage: 'OpenRouter 账户点数',
          coverageEn: 'OpenRouter account credits',
          note: '余额来自 OpenRouter /api/v1/credits。单击胶囊立即刷新。',
          noteEn: 'Credits from OpenRouter /api/v1/credits. Click chip to refresh.',
          fetchedAt: now,
        });
      }
    } catch (err) {
      if (err?.quotaCode === 'auth_failed') throw err;
    }

    // 2. Fallback: /key (limit_remaining & usage)
    const keyBody = await fetchJson(`${source.baseUrl}/key`, { headers, signal, fetchImpl });
    const kd = keyBody?.data || keyBody;
    const rem = toNumber(kd?.limit_remaining);
    const lim = toNumber(kd?.limit);
    const used = toNumber(kd?.usage) ?? 0;
    if (rem !== null && lim !== null && lim > 0) {
      const usedPct = round1(clampPct(((lim - rem) / lim) * 100));
      return buildStatusSnapshot(this, {
        status: 'ok',
        kind: 'balance',
        source: `${source.source} (key)`,
        balance: {
          amount: round2(rem),
          currency: 'USD',
          parts: [
            { label: '限额', labelEn: 'Limit', amount: round2(lim) },
            { label: '已用', labelEn: 'Used', amount: round2(used) },
          ],
        },
        windows: [makeWindow({
          id: 'plan',
          shortLabel: '限额',
          shortLabelEn: 'Key',
          label: 'Key 限额',
          labelEn: 'API key limit',
          usedPercent: usedPct,
          remainingPercent: round1(clampPct(100 - usedPct)),
          used: round2(used),
          remaining: round2(rem),
          total: round2(lim),
          unit: 'USD',
        })],
        coverage: 'OpenRouter API Key 限额',
        coverageEn: 'OpenRouter API key limit',
        fetchedAt: now,
      });
    }
    throw quotaError('parse_error', 'OpenRouter returned no credits or key limit');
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
    const isGlobal = rawBase.includes('siliconflow.com');
    const origin = isGlobal ? 'https://api.siliconflow.com' : 'https://api.siliconflow.cn';
    return {
      token: cred.token,
      source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
      fingerprint: cred.fingerprint,
      origin,
      currency: isGlobal ? 'USD' : 'CNY',
    };
  },

  async fetch(runtime, source, { signal } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    const body = await fetchJson(`${source.origin}/v1/user/info`, {
      headers: { authorization: `Bearer ${source.token}` },
      signal,
      fetchImpl: runtime.fetchImpl,
    });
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
    const windows = [];

    // 1. Try console status meters (precise micro-cents)
    try {
      const st = await fetchJson('https://opencode.ai/console/api/go/status', { headers, signal, fetchImpl });
      const meters = st?.access?.meters;
      if (meters && typeof meters === 'object') {
        for (const [k, id, sZh, sEn, lZh, lEn] of [
          ['fiveHour', 'fiveHour', '5时', '5h', '5小时窗口', '5-hour window'],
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
    } catch (err) {
      if (err?.quotaCode === 'auth_failed') throw err;
    }

    // 2. Fallback to public usage endpoint
    if (windows.length === 0) {
      const pub = await fetchJson('https://opencode.ai/zen/go/v1/usage', { headers, signal, fetchImpl });
      const u = pub?.usage;
      for (const [k, id, sZh, sEn, lZh, lEn] of [
        ['rolling', 'fiveHour', '5时', '5h', '5小时窗口', '5-hour window'],
        ['weekly', 'weekly', '7天', '7d', '本周窗口', 'Weekly window'],
        ['monthly', 'monthly', '月度', 'Mo', '月度窗口', 'Monthly window'],
      ]) {
        const w = u?.[k];
        const pct = toNumber(w?.percent);
        if (pct === null || pct < 0) continue;
        windows.push(makeWindow({
          id,
          shortLabel: sZh,
          shortLabelEn: sEn,
          label: lZh,
          labelEn: lEn,
          usedPercent: pct,
          resetsAt: pct > 0 ? w.resetsAt : null,
        }));
      }
    }

    if (!windows.length) throw quotaError('parse_error', 'OpenCode Go returned no quota windows');
    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: 'plan',
      source: source.source,
      plan: { productName: 'OpenCode Go', version: '', level: '', validEnd: '', renewAt: '' },
      windows,
      coverage: 'OpenCode Go 订阅池',
      coverageEn: 'OpenCode Go subscription pool',
      note: '数据来自 OpenCode Go 订阅额度接口。单击胶囊立即刷新。',
      noteEn: 'Quota from OpenCode Go subscription endpoint. Click chip to refresh.',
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
    const official = isOfficialBaseUrl(override.baseUrl, ['api.stepfun.com']);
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
      baseUrl: (override.baseUrl || 'https://api.stepfun.com').replace(/\/+$/, ''),
    };
  },

  async fetch(runtime, source, { signal } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    const body = await fetchJson(`${source.baseUrl}/step_plan/v1/usage`, {
      headers: { authorization: `Bearer ${source.token}` },
      signal,
      fetchImpl: runtime.fetchImpl,
    });
    const buckets = (Array.isArray(body?.quota?.credit_buckets) ? body.quota.credit_buckets : [])
      .filter((b) => b && toNumber(b.total) > 0 && toNumber(b.remaining) >= 0);
    if (!buckets.length) {
      return buildStatusSnapshot(this, {
        status: 'unconfigured',
        kind: 'plan',
        statusMessage: '当前 StepFun 账号未检测到在订 Step Plan 额度桶',
        statusMessageEn: 'No active StepFun Step Plan bucket found',
        source: source.source,
        fetchedAt: now,
      });
    }
    const pick = buckets.find((b) => b.type === 'subscription') || buckets[0];
    const total = toNumber(pick.total);
    const remaining = toNumber(pick.remaining);
    const used = Math.max(0, total - remaining);
    const usedPct = toNumber(pick.used_percent) ?? round1(clampPct((used / total) * 100));
    const expMs = normalizeResetMs(body?.plan?.subscription?.expires_at_ms);
    const validEnd = typeof expMs === 'number' ? new Date(expMs).toISOString().slice(0, 10) : '';
    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: 'plan',
      source: source.source,
      plan: { productName: body?.plan?.name || 'StepFun Step Plan', version: '', level: '', validEnd, renewAt: '' },
      windows: [makeWindow({
        id: 'monthly',
        shortLabel: '月度',
        shortLabelEn: 'Mo',
        label: '月度 Credit 池',
        labelEn: 'Monthly credit pool',
        usedPercent: usedPct,
        used,
        remaining,
        total,
        unit: 'credits',
        resetsAt: pick.resets_at_ms ?? null,
      })],
      coverage: 'StepFun Step Plan 全部模型',
      coverageEn: 'All StepFun Step Plan models',
      note: '数据来自 StepFun /step_plan/v1/usage。单击胶囊立即刷新。',
      noteEn: 'Quota from StepFun /step_plan/v1/usage. Click chip to refresh.',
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

    if (windows.length > 0) {
      return buildStatusSnapshot(this, {
        status: 'ok',
        kind: 'plan',
        source: source.source,
        plan: { productName: 'Ollama Cloud', version: '', level: '', validEnd: '', renewAt: '' },
        windows,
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
