/**
 * ZCode / BigModel / Z.ai (GLM Coding Plan & ZCode Start Plan) quota adapter.
 *
 * Verified live against:
 *   - https://bigmodel.cn/api/monitor/usage/quota/limit
 *   - https://bigmodel.cn/api/biz/subscription/list
 *   - https://api.z.ai/api/monitor/usage/quota/limit (Z.ai global)
 *   - https://zcode.z.ai/api/v1/zcode-plan/billing/balance (ZCode Start Plan fallback)
 *
 * Credential resolution priority:
 *   1. User-configured credentialRef in DSH `ctx.credentials` (default `QUOTA_ZCODE_API_KEY`)
 *   2. DSH provider credentials & env (`ZAI_CODING_CN_API_KEY`, `ZCODE_BIGMODEL_USAGE_API_KEY`,
 *      `BIGMODEL_USAGE_API_KEY`, `BIGMODEL_API_KEY`, `ZHIPU_API_KEY`, `ZAI_API_KEY`)
 *   3. Local ZCode OAuth credentials (`~/.zcode/v2/credentials.json`, enc:v1 / enc:v2)
 */
import {
  buildStatusSnapshot,
  clampPct,
  fetchJson,
  makeWindow,
  maybeFetchJson,
  normalizeResetMs,
  ownDshApiKeyEnv,
  quotaError,
  resolveFirstCredential,
  round1,
  toNumber,
} from './types.js';

const BIGMODEL_ORIGIN = 'https://bigmodel.cn';
const ZAI_ORIGIN = 'https://api.z.ai';
const QUOTA_PATH = '/api/monitor/usage/quota/limit';
const SUBSCRIPTION_PATH = '/api/biz/subscription/list';
const RESET_LIST_PATH = '/api/biz/customer-package-reset/list?targetType=PERSONAL';
const ZCODE_RESET_USE_URL = 'https://zcode.z.ai/api/v1/coding-plan/reset/use';
const START_PLAN_URL = 'https://zcode.z.ai/api/v1/zcode-plan/billing/balance';

const SUB_TZ_OFFSET_MS = 8 * 3600 * 1000;
const BIGMODEL_TIER_LABELS = {
  free: 'Free',
  start: 'Start',
  lite: 'Lite',
  pro: 'Pro',
  max: 'Max',
  team: 'Team',
  enterprise: 'Enterprise',
};

function formatBigModelTier(level) {
  const k = String(level || '').trim().toLowerCase();
  return BIGMODEL_TIER_LABELS[k] || (k ? k[0].toUpperCase() + k.slice(1) : '');
}

/**
 * Normalize BigModel `/api/biz/customer-package-reset/list` (read-only).
 * Returns unified `resetCards` summary or null when response shape is absent/invalid.
 */
export function normalizeBigModelResetCards(body, nowMs = Date.now()) {
  if (!body || typeof body !== 'object') return null;
  if ((body.code !== 0 && body.code !== 200) || body.success === false) return null;
  const data = body.data;
  if (!data || typeof data !== 'object' || !Array.isArray(data.fiveHourResets) || !Array.isArray(data.weekResets)) {
    return null;
  }
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  const parseList = (arr, kind) => {
    const out = [];
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const stamp = parseSubscriptionTimestamp(item.expireTime);
      const expireAt = stamp?.at ?? (stamp?.day ? serviceDayMs(stamp.day, true) : null);
      if (!expireAt) continue;
      const available = item.available === true && expireAt > nowMs;
      if (!available && nowMs - expireAt > sevenDaysMs) continue;
      const recordId = item.recordId != null
        ? String(item.recordId).trim()
        : (item.id != null ? String(item.id).trim() : '');
      const grantType = typeof item.grantType === 'string' ? item.grantType.slice(0, 24) : '';
      out.push({
        id: recordId,
        recordId,
        kind,
        resetType: kind === 'weekly' ? 'WEEK' : 'FIVE_HOUR',
        grantType,
        expireAt,
        available,
      });
    }
    out.sort((a, b) => a.expireAt - b.expireAt);
    return out;
  };

  const fiveHourCards = parseList(data.fiveHourResets, 'fiveHour');
  const weeklyCards = parseList(data.weekResets, 'weekly');
  const allCards = [...fiveHourCards, ...weeklyCards];
  const avail5h = fiveHourCards.filter((c) => c.available);
  const availWk = weeklyCards.filter((c) => c.available);
  const allAvail = [...avail5h, ...availWk];
  const recentExpired = allCards.filter((c) => !c.available);

  const cleanTime = (v) => (typeof v === 'string' && parseSubscriptionTimestamp(v) ? v.trim() : null);

  return {
    available: allAvail.length,
    fiveHourAvailable: avail5h.length,
    weeklyAvailable: availWk.length,
    // Official ZCode reset/use picks the soonest-expiring card by reset_type;
    // actual redeemability is further gated on ZCode JWT availability in fetch().
    canRedeem: allAvail.length > 0,
    serverSelectsCard: true,
    nextExpireAt: allAvail.length ? Math.min(...allAvail.map((c) => c.expireAt)) : null,
    lastFiveHourReset: cleanTime(data.lastFiveHourResetTime),
    lastWeeklyReset: cleanTime(data.lastWeekResetTime),
    recentExpiredCount: recentExpired.length,
    latestExpiredAt: recentExpired.length ? Math.max(...recentExpired.map((c) => c.expireAt)) : null,
    cards: allCards.slice(0, 12),
  };
}

function isNoPlanMessage(msg) {
  const compact = String(msg || '').toLowerCase().replace(/[\s_-]/g, '');
  return compact.includes('noplan') || compact.includes('notfound') || compact.includes('未开通') || compact.includes('无有效套餐');
}

function computeUsedPercent(limit) {
  const cur = toNumber(limit?.currentValue);
  const total = toNumber(limit?.usage);
  const rawPct = toNumber(limit?.percentage);
  if (cur !== null && total !== null && total > 0) {
    const exact = clampPct((cur / total) * 100);
    // Use 1-decimal precision when consistent with server percentage (e.g. 36.2% vs integer 36)
    if (rawPct === null || Math.abs(exact - rawPct) <= 2) {
      return round1(exact);
    }
  }
  if (rawPct !== null && rawPct >= 0) return round1(clampPct(rawPct));
  const rem = toNumber(limit?.remaining);
  if (rem !== null && total !== null && total > 0) {
    return round1(clampPct(((total - rem) / total) * 100));
  }
  return 0;
}

function parseSubscriptionTimestamp(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(s);
  if (!m) return null;
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  if (m[4] === undefined) return { day, at: null };
  const ss = m[6] === undefined ? 0 : Number(m[6]);
  let at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), ss);
  if (m[7] === undefined) {
    at -= SUB_TZ_OFFSET_MS;
  } else if (m[7] !== 'Z') {
    const sign = m[7][0] === '+' ? -1 : 1;
    const digits = m[7].slice(1).replace(':', '');
    const hh = Number(digits.slice(0, 2));
    const mm = Number(digits.slice(2, 4));
    at += sign * (hh * 60 + mm) * 60_000;
  }
  return { day, at };
}

function serviceDayMs(day, endOfDay) {
  const parts = day.split('-').map(Number);
  return Date.UTC(parts[0], parts[1] - 1, parts[2] + (endOfDay ? 1 : 0)) - SUB_TZ_OFFSET_MS;
}

function parseValidPeriod(validStr, nowMs) {
  if (typeof validStr !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?)\s*-\s*(\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?)$/.exec(validStr.trim());
  if (!m) return null;
  const start = parseSubscriptionTimestamp(m[1]);
  const end = parseSubscriptionTimestamp(m[2]);
  if (!start || !end) return null;
  const startMs = start.at ?? serviceDayMs(start.day, false);
  const endMs = end.at ?? serviceDayMs(end.day, true);
  return { start: start.day, end: end.day, current: startMs <= nowMs && nowMs < endMs };
}

export function normalizeBigModelSubscription(body, nowMs = Date.now()) {
  const list = body && typeof body === 'object' && Array.isArray(body.data) ? body.data : null;
  if (!list || list.length === 0) return null;
  const active = list.filter((e) => e && typeof e === 'object' && e.status === 'VALID' && e.inCurrentPeriod === true);
  const chosen = active[0] || list.find((e) => e && e.status === 'VALID');
  if (!chosen) return null;

  const autoRenew = chosen.autoRenew === true || chosen.autoRenew === 1;
  const nextRenew = parseSubscriptionTimestamp(chosen.nextRenewTime);
  const currentRenew = parseSubscriptionTimestamp(chosen.currentRenewTime);
  const valid = parseValidPeriod(chosen.valid, nowMs);

  const plan = {
    productName: typeof chosen.productName === 'string' ? chosen.productName.trim().slice(0, 48) : '',
    version: typeof chosen.version === 'string' ? chosen.version.trim().slice(0, 12) : '',
    billingCycle: typeof chosen.billingCycle === 'string' ? chosen.billingCycle.trim() : '',
    validStart: '',
    validEnd: '',
    renewAt: '',
    autoRenew,
  };

  const renewBoundary = nextRenew && (nextRenew.at ?? serviceDayMs(nextRenew.day, true)) > nowMs
    ? nextRenew
    : null;
  if (renewBoundary && currentRenew && currentRenew.day <= renewBoundary.day) {
    plan.validStart = currentRenew.day;
  } else if (renewBoundary && valid && valid.current) {
    plan.validStart = valid.start;
  }

  if (renewBoundary) {
    if (autoRenew) plan.renewAt = renewBoundary.day;
    else plan.validEnd = renewBoundary.day;
    return plan;
  }
  if (valid && valid.current) {
    plan.validStart = valid.start;
    if (!autoRenew) plan.validEnd = valid.end;
    else plan.renewAt = valid.end;
  }
  return plan;
}

export function normalizeBigModelQuota(body) {
  if (!body || typeof body !== 'object') {
    throw quotaError('parse_error', 'BigModel returned non-object response');
  }
  if (body.success === false) {
    const msg = String(body.msg || '');
    if (isNoPlanMessage(msg)) return { noPlan: true };
    throw quotaError('network_error', `BigModel error: ${msg.slice(0, 80)}`);
  }
  const data = body.data;
  if (!data || typeof data !== 'object' || !Array.isArray(data.limits)) {
    throw quotaError('parse_error', 'BigModel response missing data.limits');
  }

  let fiveHour = null;
  let weekly = null;
  let tools = null;
  const unclassified = [];

  for (const limit of data.limits) {
    if (!limit || typeof limit !== 'object') continue;
    const type = String(limit.type || '').toUpperCase();
    if (type === 'TIME_LIMIT') {
      if (!tools) {
        tools = {
          used: toNumber(limit.currentValue),
          total: toNumber(limit.usage),
          remaining: toNumber(limit.remaining),
          resetsAt: normalizeResetMs(limit.nextResetTime),
        };
      }
      continue;
    }
    if (type !== 'TOKENS_LIMIT' && type !== 'CREDIT_LIMIT') continue;

    const usedPercent = computeUsedPercent(limit);
    const total = toNumber(limit.usage);
    const used = toNumber(limit.currentValue);
    const remaining = toNumber(limit.remaining) ?? (total !== null && used !== null ? Math.max(0, total - used) : null);
    const unitCode = toNumber(limit.unit);
    const resetsAt = normalizeResetMs(limit.nextResetTime);

    const rawEntry = {
      usedPercent,
      remainingPercent: round1(clampPct(100 - usedPercent)),
      used,
      remaining,
      total,
      unit: type === 'CREDIT_LIMIT' ? 'credits' : 'tokens',
      resetsAt,
    };

    if (unitCode === 3 && !fiveHour) {
      fiveHour = makeWindow({
        id: 'fiveHour',
        shortLabel: '5时',
        shortLabelEn: '5h',
        label: '5小时窗口',
        labelEn: '5-hour window',
        ...rawEntry,
      });
    } else if (unitCode === 6 && !weekly) {
      weekly = makeWindow({
        id: 'weekly',
        shortLabel: '7天',
        shortLabelEn: '7d',
        label: '本周窗口',
        labelEn: 'This week',
        ...rawEntry,
      });
    } else if (unitCode === null) {
      unclassified.push(rawEntry);
    }
  }

  unclassified.sort((a, b) => (Number(a.resetsAt) || 0) - (Number(b.resetsAt) || 0));
  for (const entry of unclassified) {
    if (!fiveHour) {
      fiveHour = makeWindow({
        id: 'fiveHour',
        shortLabel: '5时',
        shortLabelEn: '5h',
        label: '5小时窗口',
        labelEn: '5-hour window',
        ...entry,
      });
    } else if (!weekly) {
      weekly = makeWindow({
        id: 'weekly',
        shortLabel: '7天',
        shortLabelEn: '7d',
        label: '本周窗口',
        labelEn: 'This week',
        ...entry,
      });
    }
  }

  return {
    noPlan: false,
    level: typeof data.level === 'string' ? data.level : '',
    windows: [fiveHour, weekly].filter(Boolean),
    tools,
  };
}

function normalizeStartPlanBalance(body, nowMs = Date.now()) {
  if (!body || typeof body !== 'object') return null;
  if (body.success === false || (body.code !== undefined && body.code !== 0 && body.code !== 200)) {
    return null;
  }
  const data = body.data;
  if (!data || typeof data !== 'object') return null;
  const serverMs = normalizeResetMs(data.server_time) || nowMs;
  const plans = Array.isArray(data.plans) ? data.plans : [];
  const activePlans = plans.filter((p) => {
    if (!p || typeof p !== 'object') return false;
    const endMs = normalizeResetMs(p.ends_at);
    return String(p.status || '').toLowerCase() === 'active' && endMs && endMs > serverMs;
  });
  if (activePlans.length === 0) return null;
  activePlans.sort((a, b) => (toNumber(b.priority) ?? -1) - (toNumber(a.priority) ?? -1));
  const top = activePlans[0];
  const balances = Array.isArray(data.balances) ? data.balances : [];
  let total = 0;
  let used = 0;
  for (const b of balances) {
    const t = toNumber(b?.total_units);
    const u = toNumber(b?.used_units) ?? 0;
    if (t !== null && t > 0) {
      total += t;
      used += Math.max(0, u);
    }
  }
  if (total <= 0) return null;
  const usedPercent = round1(clampPct((used / total) * 100));
  const endMs = normalizeResetMs(top.ends_at);
  const win = makeWindow({
    id: 'plan',
    shortLabel: '套餐',
    shortLabelEn: 'Plan',
    label: 'Start Plan 额度池',
    labelEn: 'Start Plan pool',
    usedPercent,
    remainingPercent: round1(clampPct(100 - usedPercent)),
    used,
    remaining: Math.max(0, total - used),
    total,
    unit: 'units',
    resetsAt: endMs,
    expires: true,
  });
  return {
    plan: {
      productName: typeof top.name === 'string' && top.name ? top.name : 'ZCode Start Plan',
      version: '',
      level: 'start',
      validEnd: endMs ? new Date(endMs).toISOString().slice(0, 10) : '',
      renewAt: '',
      autoRenew: false,
    },
    windows: win ? [win] : [],
  };
}

function isGlobalZaiContext(matchCtx = {}) {
  const p = String(matchCtx.providerId || '').toLowerCase();
  if (!p) return false;
  if (p.includes('bigmodel') || p.includes('coding-cn') || p.includes('zhipu') || p.includes('cn')) return false;
  return p === 'zai' || p.startsWith('zai-global') || p.startsWith('account:zai');
}

export const zcodeBigModelAdapter = {
  id: 'zcode-bigmodel',
  name: 'ZCode / BigModel (GLM)',
  shortName: 'ZCode',
  category: 'plan',
  tier: 'verified',
  credentialRef: 'QUOTA_ZCODE_API_KEY',
  defaultEnvRefs: [
    'ZAI_CODING_CN_API_KEY',
    'ZCODE_BIGMODEL_USAGE_API_KEY',
    'BIGMODEL_USAGE_API_KEY',
    'BIGMODEL_API_KEY',
    'ZHIPU_API_KEY',
    'ZAI_API_KEY',
  ],
  description: '智谱 BigModel / ZCode / Z.ai GLM Coding Plan 套餐额度与余量（5小时 + 每周窗口 + 套餐有效期）',
  descriptionEn: 'BigModel / ZCode / Z.ai GLM Coding Plan quota & remaining allowance (5h + weekly windows + plan validity)',

  match({ providerId = '', modelId = '' }) {
    const p = String(providerId || '').toLowerCase();
    const m = String(modelId || '').toLowerCase();
    if (/^(zai-coding-cn|zai-coding|bigmodel|zhipu|zai|zcode|account:bigmodel|account:zai)/.test(p)) return 100;
    if (/bigmodel|zhipu|zcode|zai-coding/.test(p)) return 90;
    if (/^(glm-|codegeex|chatglm)/.test(m)) return 85;
    if (/\bglm[-_.]?\d/.test(m)) return 80;
    return 0;
  },

  async resolveSource(runtime, { matchCtx = {}, force = false } = {}) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    const dshKeyEnv = ownDshApiKeyEnv(runtime, this, matchCtx.providerId);
    const globalZai = isGlobalZaiContext(matchCtx);
    const family = globalZai ? 'zai' : 'bigmodel';
    const origin = override.baseUrl
      ? override.baseUrl.replace(/\/+$/, '')
      : (globalZai ? ZAI_ORIGIN : BIGMODEL_ORIGIN);

    // Security guard: if override.baseUrl points to a non-official host, NEVER transmit
    // DSH provider keys or decrypted ZCode OAuth tokens there — only allow QUOTA_* refs!
    let isOfficialOrigin = true;
    if (override.baseUrl) {
      try {
        const h = new URL(origin).hostname.toLowerCase();
        isOfficialOrigin = h === 'bigmodel.cn' || h === 'open.bigmodel.cn' || h === 'api.z.ai';
      } catch { isOfficialOrigin = false; }
    }

    const pluginRefs = [override.credentialRef, this.credentialRef].filter(Boolean);
    const dshAndEnvRefs = isOfficialOrigin ? [dshKeyEnv, ...this.defaultEnvRefs].filter(Boolean) : [];

    // 1. Plugin-saved credential (and DSH/env credentials only for official origins)
    const cred = await resolveFirstCredential(runtime, [...pluginRefs, ...dshAndEnvRefs]);
    if (cred) {
      let zcodeJwt = '';
      let oauthAccessToken = '';
      if (isOfficialOrigin && family === 'bigmodel' && runtime.settings.zcodeCredentialsFallback && runtime.zcodeReader) {
        // An API key can list reset cards, but the official reset/use endpoint authenticates with
        // the local ZCode OAuth access token plus the ZCode JWT (see redeemResetCard).
        try {
          // Sequential: the second read reuses the key the first one cached from the OS keychain.
          const jwtRes = await runtime.zcodeReader.resolveStartPlanJwt(force);
          const oauthRes = await runtime.zcodeReader.resolveOAuthToken('bigmodel', force);
          if (jwtRes && jwtRes.token) zcodeJwt = jwtRes.token;
          if (oauthRes && oauthRes.token) oauthAccessToken = oauthRes.token;
        } catch {}
      }
      return {
        token: cred.token,
        source: cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`,
        fingerprint: `${family}:${cred.fingerprint}`,
        origin,
        bearer: globalZai,
        family,
        ...(zcodeJwt && oauthAccessToken ? { redeemToken: { jwt: zcodeJwt, accessToken: oauthAccessToken } } : {}),
      };
    }

    // 2. Fallback to local ZCode desktop OAuth credentials (official origins only!)
    if (isOfficialOrigin && runtime.settings.zcodeCredentialsFallback && runtime.zcodeReader) {
      if (force) runtime.zcodeReader.resetCooldown();
      const zc = await runtime.zcodeReader.resolveOAuthToken(family, force);
      if (zc && zc.token) {
        let zcodeJwt = '';
        if (family === 'bigmodel') {
          try {
            const jwtRes = await runtime.zcodeReader.resolveStartPlanJwt(force);
            if (jwtRes && jwtRes.token) zcodeJwt = jwtRes.token;
          } catch {}
        }
        return {
          token: zc.token,
          source: 'zcode-oauth',
          fingerprint: zc.fingerprint,
          origin,
          bearer: globalZai,
          family,
          ...(zcodeJwt ? { redeemToken: { jwt: zcodeJwt, accessToken: zc.token } } : {}),
        };
      }
      // Try ZCode Start Plan JWT if no Coding Plan OAuth token was decrypted
      const startJwt = await runtime.zcodeReader.resolveStartPlanJwt(force);
      if (startJwt && startJwt.token) {
        return {
          token: startJwt.token,
          deviceMid: startJwt.deviceMid,
          source: 'zcode-start-jwt',
          fingerprint: startJwt.fingerprint,
          origin,
          bearer: true,
          family: 'zcode-start',
        };
      }
    }

    return null;
  },

  async fetch(runtime, source, { signal } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    const fetchImpl = runtime.fetchImpl || globalThis.fetch;

    if (source.family === 'zcode-start') {
      const headers = {
        authorization: `Bearer ${source.token}`,
      };
      if (source.deviceMid) headers['X-Device-Mid'] = source.deviceMid;
      const body = await fetchJson(START_PLAN_URL, { headers, signal, fetchImpl });
      const sp = normalizeStartPlanBalance(body, now);
      if (!sp || sp.windows.length === 0) {
        return buildStatusSnapshot(this, {
          status: 'unconfigured',
          statusMessage: '未检测到生效的 ZCode Start Plan 额度池',
          statusMessageEn: 'No active ZCode Start Plan pool detected',
          source: source.source,
          fetchedAt: now,
        });
      }
      return buildStatusSnapshot(this, {
        status: 'ok',
        kind: 'plan',
        source: source.source,
        plan: sp.plan,
        windows: sp.windows,
        coverage: '套餐内全部模型',
        coverageEn: 'All models in plan',
        note: '套餐池为账号级：同账号所有模型共用，不是单个模型独享。单击胶囊立即刷新，悬停仅查看详情。',
        noteEn: 'Account-level pool shared across all models on this account. Click chip to refresh; hover previews details.',
        fetchedAt: now,
      });
    }

    const authHeader = source.bearer ? `Bearer ${source.token}` : source.token;
    const quotaUrl = `${source.origin}${QUOTA_PATH}`;
    const subUrl = source.family === 'bigmodel' ? `${source.origin}${SUBSCRIPTION_PATH}` : null;
    const resetUrl = source.family === 'bigmodel' ? `${source.origin}${RESET_LIST_PATH}` : null;

    // Fetch subscription metadata and read-only reset card inventory in parallel (both non-fatal)
    const subPromise = subUrl
      ? maybeFetchJson(subUrl, { headers: { authorization: authHeader }, signal, fetchImpl })
      : Promise.resolve(null);
    const resetPromise = resetUrl
      ? maybeFetchJson(resetUrl, { headers: { authorization: authHeader }, signal, fetchImpl })
      : Promise.resolve(null);

    const quotaBody = await fetchJson(quotaUrl, {
      headers: { authorization: authHeader },
      signal,
      fetchImpl,
    });

    const normalized = normalizeBigModelQuota(quotaBody);
    const [subBody, resetBody] = await Promise.all([subPromise, resetPromise]);

    if (normalized.noPlan) {
      return buildStatusSnapshot(this, {
        status: 'unconfigured',
        kind: 'plan',
        statusMessage: '当前账号未开通有效的 GLM Coding Plan',
        statusMessageEn: 'No active GLM Coding Plan on this account',
        source: source.source,
        fetchedAt: now,
      });
    }

    const sub = subBody ? normalizeBigModelSubscription(subBody, now) : null;
    const rawResetCards = resetBody ? normalizeBigModelResetCards(resetBody, now) : null;
    const resetCards = rawResetCards
      ? {
          ...rawResetCards,
          // Official ZCode reset/use requires BOTH the ZCode JWT (`zcodejwttoken`) and the BigModel
          // OAuth access token; an API key alone can list cards but cannot redeem them.
          canRedeem: Boolean(rawResetCards.canRedeem && source.family === 'bigmodel' && source.redeemToken),
        }
      : null;
    const tierKey = String(normalized.level || '').toLowerCase();
    const tierLabel = formatBigModelTier(tierKey);
    const plan = sub
      ? { ...sub, level: normalized.level || '', tier: tierKey, tierLabel }
      : {
          productName: source.family === 'zai' ? 'Z.ai Coding Plan' : 'GLM Coding Plan',
          version: '',
          level: normalized.level || '',
          tier: tierKey,
          tierLabel,
          validEnd: '',
          renewAt: '',
          autoRenew: false,
        };

    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: 'plan',
      source: source.source,
      plan,
      windows: normalized.windows,
      tools: normalized.tools,
      resetCards,
      coverage: '套餐内全部模型',
      coverageEn: 'All models in plan',
      note: '套餐池为账号级：同账号所有模型共用，不是单个模型独享。单击胶囊立即刷新，悬停仅查看详情。',
      noteEn: 'Account-level pool shared across all models on this account. Click chip to refresh; hover previews details.',
      fetchedAt: now,
    });
  },

  /**
   * Redeem one BigModel reset card via the official ZCode endpoint:
   * `POST https://zcode.z.ai/api/v1/coding-plan/reset/use`.
   * Authenticates with the local ZCode JWT (`Authorization: Bearer <jwt>`) and the BigModel
   * OAuth access token (`X-Bigmodel-Authorization: <token>`); `source.redeemToken` carries both
   * as `{ jwt, accessToken }`. The server always picks the soonest-expiring card matching
   * `reset_type` (`FIVE_HOUR` | `WEEK`).
   * Only invoked from UI confirmation or user-confirmed auto-redeem rules (never Agent tools).
   */
  async redeemResetCard(runtime, source, { cardId = '', resetType = 'FIVE_HOUR', requestId, signal } = {}) {
    if (!source || source.family !== 'bigmodel') {
      throw quotaError('unsupported', '当前登录态不支持在插件内使用 BigModel 重置卡');
    }
    const jwt = String(source.redeemToken?.jwt || '').trim();
    const accessToken = String(source.redeemToken?.accessToken || '').trim();
    if (!jwt || !accessToken) {
      throw quotaError('unsupported', '需要本机 ZCode 登录态（OAuth 访问令牌与 zcodejwttoken）才能调用官方核销接口；仅 API Key 无法核销');
    }
    // ZCode's own client caps the idempotency key at 64 characters.
    const cleanRequestId = String(requestId || '').trim().slice(0, 64);
    if (!cleanRequestId) {
      throw quotaError('unsupported', '缺少幂等 requestId');
    }
    const cleanResetType = resetType === 'WEEK' ? 'WEEK' : 'FIVE_HOUR';
    const jwtHeader = /^Bearer\s/i.test(jwt) ? jwt : `Bearer ${jwt}`;
    const body = await fetchJson(ZCODE_RESET_USE_URL, {
      method: 'POST',
      headers: {
        authorization: jwtHeader,
        'X-Bigmodel-Authorization': accessToken,
        'Bigmodel-Target-Type': 'PERSONAL',
        'content-type': 'application/json',
      },
      body: {
        idempotency_key: cleanRequestId,
        reset_type: cleanResetType,
      },
      signal,
      fetchImpl: runtime.fetchImpl || globalThis.fetch,
    });
    if (
      !body
      || typeof body !== 'object'
      || body.success === false
      || (body.code !== 0 && body.code !== 200)
      || !body.data
      || typeof body.data !== 'object'
      || body.data.used !== true
    ) {
      const msg = String(body?.msg || body?.message || 'ZCode rejected reset-card redemption').slice(0, 120);
      throw quotaError('redeem_rejected', msg);
    }
    return {
      ok: true,
      adapterId: this.id,
      cardId: String(cardId || '').trim(),
      resetType: cleanResetType,
      message: '重置卡已使用（服务端自动消耗最早到期卡），额度窗口已刷新',
      messageEn: 'Reset card redeemed (soonest-expiring card used); quota window refreshed',
    };
  },
};
