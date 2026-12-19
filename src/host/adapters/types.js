/**
 * Shared adapter helpers, normalized QuotaSnapshot builders, and safe HTTP client.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { AsyncLocalStorage } from 'node:async_hooks';

export const DEFAULT_FETCH_TIMEOUT_MS = 10_000;
export const MAX_RESPONSE_BYTES = 256 * 1024;

function isLoopbackHostname(host) {
  const h = String(host || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

/**
 * Zero-dependency HTTP(S) JSON request over an HTTP CONNECT proxy (used when
 * `proxyUrl` or `HTTPS_PROXY` is configured and target is non-loopback).
 * Enforces timeout, MAX_RESPONSE_BYTES, no redirects, and clean error sanitization.
 */
function fetchViaHttpProxy(targetUrl, proxyUrl, { method = 'GET', headers = {}, body, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS, signal } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(targetUrl);
    const proxy = new URL(proxyUrl);
    const proxyHost = proxy.hostname;
    const isHttpsProxy = proxy.protocol === 'https:';
    const proxyPort = Number(proxy.port) || (isHttpsProxy ? 443 : 80);
    const proxyMod = isHttpsProxy ? https : http;
    const isHttpsTarget = target.protocol === 'https:';
    const targetPort = Number(target.port) || (isHttpsTarget ? 443 : 80);

    let settled = false;
    let connectReq = null;
    let activeReq = null;
    let tunnelSocket = null;

    const cleanup = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      try { connectReq?.destroy(); } catch {}
      try { activeReq?.destroy(); } catch {}
      try { tunnelSocket?.destroy(); } catch {}
      reject(err);
    };
    const onAbort = () => fail(quotaError('caller_aborted', 'request aborted'));
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => fail(quotaError('network_error', 'request timed out')), timeoutMs);
    if (timer && typeof timer.unref === 'function') timer.unref();

    const sendHttp = (socketForTls) => {
      const reqHeaders = {
        accept: 'application/json',
        host: target.host,
        connection: 'close',
        ...headers,
      };
      const payload = body !== undefined ? Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8') : null;
      if (payload) reqHeaders['content-length'] = String(payload.byteLength);

      const mod = isHttpsTarget ? https : proxyMod;
      const reqOpts = isHttpsTarget
        ? {
            method,
            hostname: target.hostname,
            port: targetPort,
            path: `${target.pathname}${target.search}`,
            headers: reqHeaders,
            createConnection: () => tls.connect({ socket: socketForTls, servername: target.hostname }),
          }
        : {
            method,
            hostname: proxyHost,
            port: proxyPort,
            path: targetUrl,
            headers: reqHeaders,
          };

      activeReq = mod.request(reqOpts, (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400) {
          res.resume();
          fail(quotaError('network_error', `HTTP ${status} redirect blocked`, { httpStatus: status }));
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > MAX_RESPONSE_BYTES) {
            try { res.destroy(); } catch {}
            fail(quotaError('parse_error', 'response exceeds size limit'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          cleanup();
          const text = Buffer.concat(chunks).toString('utf8');
          const hdrs = res.headers || {};
          resolve({
            ok: status >= 200 && status < 300,
            status,
            headers: { get: (k) => { const v = hdrs[String(k).toLowerCase()]; return Array.isArray(v) ? v.join(', ') : (v ?? null); } },
            text: async () => text,
          });
        });
        res.on('error', () => fail(quotaError('network_error', 'proxy response error')));
      });
      activeReq.on('error', () => fail(quotaError('network_error', 'proxy request failed')));
      if (payload) activeReq.write(payload);
      activeReq.end();
    };

    if (!isHttpsTarget) {
      sendHttp(null);
      return;
    }

    connectReq = proxyMod.request({
      host: proxyHost,
      port: proxyPort,
      method: 'CONNECT',
      path: `${target.hostname}:${targetPort}`,
      headers: { host: `${target.hostname}:${targetPort}` },
    });
    connectReq.on('connect', (res, socket) => {
      tunnelSocket = socket;
      if (res.statusCode !== 200) {
        fail(quotaError('network_error', `proxy CONNECT HTTP ${res.statusCode || 0}`));
        return;
      }
      sendHttp(socket);
    });
    connectReq.on('error', () => fail(quotaError('network_error', 'proxy unreachable')));
    connectReq.end();
  });
}

/**
 * Host suffixes that stay on a DIRECT connection even when a proxy is
 * configured: mainland-China API hosts are reachable without an overseas proxy
 * and are often slower or flaky through one. Shown (and editable) in Settings.
 */
export const DEFAULT_PROXY_BYPASS = '.cn,kimi.com,minimaxi.com,deepseek.com,stepfun.com,aliyuncs.com,volces.com,tencent.com,baichuan-ai.com,lingyiwanwu.com';

/**
 * Normalize a comma / whitespace separated bypass list ("NO_PROXY" style
 * entries such as `.cn`, `*.kimi.com` or `kimi.com`) into bare host suffixes.
 */
export function parseProxyBypass(list) {
  const out = new Set();
  const push = (raw) => {
    for (const token of String(raw || '').split(/[\s,;]+/)) {
      const t = token.trim().toLowerCase().replace(/^\*\./, '').replace(/^\./, '');
      if (t && /^[a-z0-9*.-]+$/.test(t)) out.add(t);
    }
  };
  if (Array.isArray(list)) list.forEach(push);
  else push(list);
  return [...out];
}

/** Loopback and bypass-listed hosts never go through the proxy. */
export function isProxyBypassedHost(hostname, bypass = []) {
  const host = String(hostname || '').toLowerCase();
  if (!host) return false;
  if (isLoopbackHostname(host)) return true;
  return bypass.some((suffix) => suffix === '*' || host === suffix || host.endsWith(`.${suffix}`));
}

/**
 * Create a proxy-aware fetch wrapper when `proxyUrl` (or HTTPS_PROXY/HTTP_PROXY) is configured.
 * Bypasses the proxy for loopback targets (e.g. a local CPA relay) and for
 * hosts listed in `bypass` (defaults to mainland-China API hosts).
 */
export function makeProxyAwareFetch(baseFetch, proxyUrl, bypass = []) {
  if (!proxyUrl || baseFetch !== globalThis.fetch) return baseFetch;
  const bypassList = parseProxyBypass(bypass);
  return async (url, init = {}) => {
    try {
      if (isProxyBypassedHost(new URL(url).hostname, bypassList)) return baseFetch(url, init);
    } catch {
      return baseFetch(url, init);
    }
    return fetchViaHttpProxy(url, proxyUrl, {
      method: init.method || 'GET',
      headers: init.headers || {},
      body: init.body,
      signal: init.signal,
    });
  };
}

export function sha16(value) {
  return crypto.createHash('sha256').update(String(value ?? '')).digest('hex').slice(0, 16);
}

export function clampPct(x) {
  const n = Number(x);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

export function round1(x) {
  const n = Number(x);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10) / 10;
}

export function round2(x) {
  const n = Number(x);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

export function toNumber(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^[+-]?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function normalizeResetMs(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
    return v < 1e12 ? Math.round(v * 1000) : Math.round(v);
  }
  if (typeof v === 'string' && v.trim()) {
    const trimmed = v.trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n > 0) return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return parsed;
    return trimmed;
  }
  return null;
}

export function makeWindow({
  id,
  shortLabel,
  shortLabelEn,
  label,
  labelEn,
  usedPercent,
  remainingPercent,
  used = null,
  remaining = null,
  total = null,
  unit = '',
  resetsAt = null,
  expires = false,
}) {
  let uPct = toNumber(usedPercent);
  let rPct = toNumber(remainingPercent);
  if (uPct === null && rPct !== null) uPct = clampPct(100 - rPct);
  if (rPct === null && uPct !== null) rPct = clampPct(100 - uPct);
  if (uPct === null && used !== null && total !== null && total > 0) {
    uPct = clampPct((used / total) * 100);
    rPct = clampPct(100 - uPct);
  }
  if (uPct === null) return null;
  uPct = round1(clampPct(uPct));
  rPct = round1(clampPct(rPct ?? (100 - uPct)));
  return {
    id,
    shortLabel,
    shortLabelEn: shortLabelEn || shortLabel,
    label,
    labelEn: labelEn || label,
    usedPercent: uPct,
    remainingPercent: rPct,
    used: toNumber(used),
    remaining: toNumber(remaining),
    total: toNumber(total),
    unit: unit || '',
    resetsAt: normalizeResetMs(resetsAt),
    expires: Boolean(expires),
  };
}

export function getByDotPath(obj, dotPath) {
  if (!obj || typeof dotPath !== 'string' || !dotPath.trim()) return undefined;
  const parts = dotPath.trim().split('.');
  let cur = obj;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    if (/^\d+$/.test(part) && Array.isArray(cur)) {
      cur = cur[Number(part)];
    } else {
      cur = cur[part];
    }
  }
  return cur;
}

export function quotaError(code, message, extra = {}) {
  const err = new Error(message || code);
  err.quotaCode = code;
  Object.assign(err, extra);
  return err;
}

/* ----------------------------------------------------------------------------
 * Diagnostic trace (used to write an issue report when a quota fetch fails)
 *
 * The registry opens one AsyncLocalStorage scope per fetch. `fetchJson` appends
 * sanitized request metadata and `resolveFirstCredential` REGISTERS every secret
 * it hands out. Secret values are never stored in the trace and never written to
 * disk; the list only exists (in memory, for the lifetime of that single fetch)
 * so the report writer can scrub each of them verbatim from any text.
 * ------------------------------------------------------------------------- */
export const quotaTraceStorage = new AsyncLocalStorage();

export function createTraceScope() {
  return { startedAt: Date.now(), entries: [], secrets: [] };
}

/** Remember a secret for the current fetch so it can be scrubbed from the report. */
export function registerTraceSecret(token) {
  const scope = quotaTraceStorage.getStore();
  if (scope && typeof token === 'string' && token.length > 5 && !scope.secrets.includes(token)) {
    scope.secrets.push(token);
  }
}

const TRACE_SAFE_QUERY_KEYS = new Set(['targettype', 'model', 'protocol', 'version']);
const TRACE_SENSITIVE_HEADER = /auth|key|token|cookie|secret|signature|credential|session|(^|-)id$/i;

/** Mask userinfo and query values of a URL (they can carry tokens or account ids). */
export function sanitizeUrlForTrace(url) {
  try {
    const u = new URL(String(url));
    if (u.username || u.password) {
      u.username = '<redacted>';
      u.password = '';
    }
    const params = Array.from(u.searchParams.entries()).map(([k, v]) =>
      `${encodeURIComponent(k)}=${TRACE_SAFE_QUERY_KEYS.has(k.toLowerCase()) ? `${encodeURIComponent(String(v).slice(0, 60))}` : '<redacted>'}`);
    return `${u.origin}${u.pathname}${params.length ? `?${params.join('&')}` : ''}${u.hash}`;
  } catch {
    return '<invalid-url>';
  }
}

/** Keep header names and harmless values (accept, user-agent…); mask credentials and ids. */
export function sanitizeHeadersForTrace(headers = {}) {
  const out = {};
  for (const [name, value] of Object.entries(headers || {})) {
    const key = String(name).toLowerCase();
    out[key] = TRACE_SENSITIVE_HEADER.test(key)
      ? '<redacted>'
      : String(value).replace(/[\r\n]+/g, ' ').slice(0, 80);
  }
  return out;
}

/** Best-effort body preview (≤ 2 KiB) for failed responses. Never throws. */
async function peekResponsePreview(res) {
  try {
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      while (total < 2048) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(Buffer.from(value));
          total += value.byteLength;
        }
      }
      try { await reader.cancel(); } catch {}
      return Buffer.concat(chunks).subarray(0, 4096).toString('utf8');
    }
    if (typeof res.text === 'function') return String(await res.text()).slice(0, 2048);
  } catch {}
  return '';
}

const MAX_TRACE_ENTRIES = 12;

function pushTrace(scope, entry) {
  if (scope.entries.length < MAX_TRACE_ENTRIES) scope.entries.push(entry);
}

/**
 * `fetchJson` = bounded fetch + diagnostic trace (when a trace scope is open).
 */
export async function fetchJson(url, options = {}) {
  const scope = quotaTraceStorage.getStore();
  if (!scope) return fetchJsonInner(url, options);
  const startedAt = Date.now();
  let httpStatus = null;
  let preview = '';
  const base = {
    method: options.method || 'GET',
    url,
    requestHeaders: options.headers || {},
  };
  try {
    const result = await fetchJsonInner(url, {
      ...options,
      hooks: {
        onStatus: (status) => { httpStatus = status; },
        onPreview: async (res) => { preview = await peekResponsePreview(res); },
        onText: (text) => { preview = String(text).slice(0, 4096); },
      },
    });
    pushTrace(scope, { ...base, httpStatus, durationMs: Date.now() - startedAt, responsePreview: preview, error: null });
    return result;
  } catch (err) {
    pushTrace(scope, {
      ...base,
      httpStatus: httpStatus ?? err?.httpStatus ?? null,
      durationMs: Date.now() - startedAt,
      responsePreview: preview,
      error: { code: err?.quotaCode || 'network_error', message: String(err?.message || err).slice(0, 160) },
    });
    throw err;
  }
}

/**
 * Bounded JSON fetch with timeout and structured error classification.
 * Never logs Authorization headers or credential contents.
 */
async function fetchJsonInner(url, {
  method = 'GET',
  headers = {},
  body,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  signal,
  fetchImpl = globalThis.fetch,
  hooks = {},
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw quotaError('network_error', 'fetch is unavailable in this runtime');
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  if (timer && typeof timer.unref === 'function') timer.unref();

  const onAbort = () => ac.abort();
  if (signal) {
    if (signal.aborted) ac.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    const res = await fetchImpl(url, {
      method,
      redirect: 'error',
      headers: {
        accept: 'application/json',
        ...headers,
      },
      body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
      signal: ac.signal,
    });

    if (hooks.onStatus) hooks.onStatus(res.status);
    // Diagnostic body preview for failed responses (never throws, at most 2 KiB).
    if (!res.ok && hooks.onPreview) await hooks.onPreview(res);
    if (res.status === 401 || res.status === 403) {
      throw quotaError('auth_failed', `HTTP ${res.status}`, { httpStatus: res.status });
    }
    if (res.status === 429) {
      const retryAfter = res.headers?.get?.('retry-after');
      throw quotaError('rate_limited', 'HTTP 429 rate limited', {
        httpStatus: 429,
        retryAfterSec: toNumber(retryAfter),
      });
    }
    if (!res.ok) {
      throw quotaError('network_error', `HTTP ${res.status}`, { httpStatus: res.status });
    }

    // Stream-cap response size before buffering full body into memory
    let text = '';
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let totalBytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            totalBytes += value.byteLength;
            if (totalBytes > MAX_RESPONSE_BYTES) {
              try { await reader.cancel(); } catch {}
              throw quotaError('parse_error', 'response exceeds size limit');
            }
            chunks.push(Buffer.from(value));
          }
        }
      } finally {
        try { reader.releaseLock(); } catch {}
      }
      text = Buffer.concat(chunks).toString('utf8');
    } else {
      text = await res.text();
      if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
        throw quotaError('parse_error', 'response exceeds size limit');
      }
    }

    if (hooks.onText) hooks.onText(text);
    try {
      return JSON.parse(text);
    } catch {
      throw quotaError('parse_error', 'invalid JSON response');
    }
  } catch (err) {
    if (err && err.quotaCode) throw err;
    if (err && err.name === 'AbortError') {
      throw quotaError(signal?.aborted ? 'caller_aborted' : 'network_error', signal?.aborted ? 'request aborted' : 'request timed out');
    }
    // Never echo raw TypeError details (which in Undici can reflect malformed Authorization header text)
    if (err instanceof TypeError) {
      throw quotaError('network_error', 'request failed');
    }
    throw quotaError('network_error', 'network failure');
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

export async function maybeFetchJson(url, opts) {
  try {
    return await fetchJson(url, opts);
  } catch {
    return null;
  }
}

/**
 * Classify a rate-limit window dynamically from its duration in seconds
 * (handles e.g. Codex Plus 5h+7d vs Codex Pro 7d-only without mislabeling 604800s as "168h").
 */
export function classifyRateWindow(windowSeconds, fallbackId = 'fiveHour') {
  const sec = toNumber(windowSeconds);
  if (sec !== null && sec > 0) {
    if (sec <= 5400) {
      const mins = Math.max(1, Math.round(sec / 60));
      return { id: 'short', shortLabel: `${mins}分`, shortLabelEn: `${mins}m`, label: `${mins}分钟窗口`, labelEn: `${mins}-min window` };
    }
    if (sec <= 22 * 3600) {
      const hrs = Math.max(1, Math.round(sec / 3600));
      return { id: hrs === 5 ? 'fiveHour' : `h${hrs}`, shortLabel: `${hrs}时`, shortLabelEn: `${hrs}h`, label: `${hrs}小时窗口`, labelEn: `${hrs}-hour window` };
    }
    if (sec <= 36 * 3600) {
      return { id: 'daily', shortLabel: '今日', shortLabelEn: '1d', label: '每日窗口', labelEn: 'Daily window' };
    }
    if (sec <= 10 * 86400) {
      const days = Math.max(2, Math.round(sec / 86400));
      return { id: 'weekly', shortLabel: `${days}天`, shortLabelEn: `${days}d`, label: days === 7 ? '本周窗口' : `${days}天窗口`, labelEn: days === 7 ? 'Weekly window' : `${days}-day window` };
    }
    return { id: 'monthly', shortLabel: '月度', shortLabelEn: 'Mo', label: '月度窗口', labelEn: 'Monthly window' };
  }
  if (fallbackId === 'weekly') return { id: 'weekly', shortLabel: '7天', shortLabelEn: '7d', label: '本周窗口', labelEn: 'Weekly window' };
  if (fallbackId === 'daily') return { id: 'daily', shortLabel: '今日', shortLabelEn: '1d', label: '每日窗口', labelEn: 'Daily window' };
  if (fallbackId === 'monthly') return { id: 'monthly', shortLabel: '月度', shortLabelEn: 'Mo', label: '月度窗口', labelEn: 'Monthly window' };
  return { id: 'fiveHour', shortLabel: '5时', shortLabelEn: '5h', label: '5小时窗口', labelEn: '5-hour window' };
}

export function buildStatusSnapshot(adapter, {
  status = 'unconfigured',
  kind = adapter.category || 'plan',
  statusMessage = '',
  statusMessageEn = '',
  source = 'none',
  coverage = '',
  coverageEn = '',
  note = '',
  noteEn = '',
  plan = null,
  windows = [],
  balance = null,
  tools = null,
  resetCards = null,
  telemetry = null,
  fetchedAt = Date.now(),
} = {}) {
  return {
    adapterId: adapter.id,
    adapterName: adapter.name,
    shortName: adapter.shortName || adapter.name,
    tier: adapter.tier || 'extensible',
    kind,
    status,
    statusMessage,
    statusMessageEn: statusMessageEn || statusMessage,
    source,
    plan,
    windows: Array.isArray(windows) ? windows.filter(Boolean) : [],
    balance,
    tools,
    resetCards,
    telemetry,
    coverage,
    coverageEn: coverageEn || coverage,
    note,
    noteEn: noteEn || note,
    fetchedAt,
  };
}

/**
 * Helper to resolve a credential across DSH `ctx.credentials`, process env, and
 * per-adapter configured credentialRef.
 */
export async function resolveFirstCredential(runtime, refs = []) {
  for (const ref of refs) {
    if (!ref || typeof ref !== 'string') continue;
    if (runtime.resolveCredential) {
      try {
        const hit = await runtime.resolveCredential(ref);
        if (hit && typeof hit.value === 'string' && hit.value.trim()) {
          registerTraceSecret(hit.value.trim());
          return {
            token: hit.value.trim(),
            ref,
            source: hit.source || 'dsh-credentials',
            fingerprint: `cred:${ref}:${sha16(hit.value.trim())}`,
          };
        }
      } catch {}
    }
    const envVal = runtime.env?.[ref];
    if (typeof envVal === 'string' && envVal.trim()) {
      registerTraceSecret(envVal.trim());
      return {
        token: envVal.trim(),
        ref,
        source: 'env',
        fingerprint: `env:${ref}:${sha16(envVal.trim())}`,
      };
    }
  }
  return null;
}

/**
 * Defense-in-depth: return a DSH provider's `apiKeyEnv` ONLY when `providerId`
 * actually belongs to `adapter` (prevents cross-provider key leakage during
 * explicit adapter testing or manual peeking).
 */
export function ownDshApiKeyEnv(runtime, adapter, providerId) {
  if (!providerId || !runtime?.getDshProviderProfile) return null;
  let score = 0;
  try {
    score = Number(adapter?.match?.({ providerId, modelId: '' })) || 0;
  } catch {
    score = 0;
  }
  if (score < 80) return null;
  const prof = runtime.getDshProviderProfile(providerId);
  return prof?.apiKeyEnv || null;
}

export function matchAnyPattern(text, patterns) {
  if (!text) return false;
  const s = String(text);
  for (const pat of patterns) {
    if (pat instanceof RegExp) {
      if (pat.test(s)) return true;
    } else if (typeof pat === 'string' && pat.trim()) {
      try {
        if (new RegExp(pat.trim(), 'i').test(s)) return true;
      } catch {
        if (s.toLowerCase().includes(pat.trim().toLowerCase())) return true;
      }
    }
  }
  return false;
}
