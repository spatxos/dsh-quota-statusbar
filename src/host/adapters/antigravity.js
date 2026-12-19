/**
 * Google Antigravity quota adapter for dsh-quota-statusbar.
 *
 * Antigravity reports one quota per model group ("Gemini Models", "Claude and
 * GPT models"), each with a 5-hour and a weekly bucket. Two read-only sources
 * are tried in order:
 *
 *   1. The loopback language server Antigravity runs while it is open
 *      (`~/.gemini/antigravity/daemon/hub_<pid>.json` → Connect-RPC).
 *   2. Google's Code Assist API with the account's own sign-in token, which the
 *      `agy` CLI and the desktop app keep in the OS keychain (Windows Credential
 *      Manager target `gemini:antigravity`). The keychain is only ever READ; an
 *      expired access token is refreshed in memory and never written back.
 *
 * Antigravity has no reset-card mechanism.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildStatusSnapshot,
  clampPct,
  fetchJson,
  makeWindow,
  normalizeResetMs,
  quotaError,
  registerTraceSecret,
  resolveFirstCredential,
  sha16,
  toNumber,
} from './types.js';

// Public "installed application" OAuth client embedded in Antigravity and in every
// open-source quota tool. These constants are published code, not user secrets.
const OAUTH_CLIENT_ID = '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com';
const OAUTH_CLIENT_SECRET = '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';
const CODE_ASSIST_BASE = 'https://daily-cloudcode-pa.googleapis.com';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const KEYCHAIN_TARGET = 'gemini:antigravity';
const LS_RPC = 'exa.language_server_pb.LanguageServerService';
const IDE_VERSION = '1.20.5';
const CLI_VERSION = '1.4.10';
const X_GOOG_API_CLIENT = 'gl-node/22.21.1';

/**
 * Access token refreshed in memory (never persisted). Keychain reads and token
 * refreshes cost several seconds, so a valid token is reused until it expires
 * and dropped immediately if Google rejects it (for example after an account switch).
 */
const tokenCache = { fingerprint: '', accessToken: '', expiresAtMs: 0 };

/** Test seam: forget the in-memory access token. */
export function resetTokenCache() {
  tokenCache.fingerprint = '';
  tokenCache.accessToken = '';
  tokenCache.expiresAtMs = 0;
}

/** Known buckets, in display order: Gemini first, then Claude / GPT. */
const KNOWN_BUCKETS = Object.freeze([
  { family: 'gemini', weekly: false, id: 'gemini5h', shortLabel: 'Gemini 5时', shortLabelEn: 'Gemini 5h', label: 'Gemini 模型 5小时窗口', labelEn: 'Gemini models · 5-hour window' },
  { family: 'gemini', weekly: true, id: 'geminiWeekly', shortLabel: 'Gemini 7天', shortLabelEn: 'Gemini 7d', label: 'Gemini 模型本周窗口', labelEn: 'Gemini models · weekly window' },
  { family: 'claudeGpt', weekly: false, id: 'claudeGpt5h', shortLabel: 'C/GPT 5时', shortLabelEn: 'C/GPT 5h', label: 'Claude / GPT 模型 5小时窗口', labelEn: 'Claude / GPT models · 5-hour window' },
  { family: 'claudeGpt', weekly: true, id: 'claudeGptWeekly', shortLabel: 'C/GPT 7天', shortLabelEn: 'C/GPT 7d', label: 'Claude / GPT 模型本周窗口', labelEn: 'Claude / GPT models · weekly window' },
]);
const TIER_LABELS = Object.freeze({
  'free-tier': 'Free',
  'g1-pro-tier': 'Google AI Pro',
  'g1-ultra-tier': 'Google AI Ultra',
  'standard-tier': 'Standard',
  'enterprise-tier': 'Enterprise',
});

export const ADAPTER_ID = 'antigravity';

function osName() {
  if (process.platform === 'darwin') return 'darwin';
  if (process.platform === 'linux') return 'linux';
  return 'windows';
}

function archName() {
  return process.arch === 'arm64' ? 'arm64' : 'amd64';
}

function platformName() {
  const osPart = osName() === 'darwin' ? 'DARWIN' : (osName() === 'linux' ? 'LINUX' : 'WINDOWS');
  return `${osPart}_${archName() === 'arm64' ? 'ARM64' : 'AMD64'}`;
}

function readTextFile(file) {
  try {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  } catch {
    return '';
  }
}

/** `2026-12-13T04:07:47.4855387+08:00` (Go time) → epoch ms; JS guarantees only 3 fraction digits. */
export function parseGoTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 1e12) return value;
    return value > 1e9 ? value * 1000 : 0;
  }
  if (typeof value !== 'string' || !value.trim()) return 0;
  const ms = Date.parse(value.trim().replace(/\.(\d{3})\d+/, '.$1'));
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Accept the `go-keyring-base64:<b64>` wrapper used by go-keyring and both the
 * nested `{ token: { … } }` and the flat token payload.
 */
export function parseTokenPayload(raw) {
  let text = String(raw || '').trim();
  if (!text) return null;
  if (text.startsWith('go-keyring-base64:')) {
    try { text = Buffer.from(text.slice('go-keyring-base64:'.length), 'base64').toString('utf8'); } catch { return null; }
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch { return null; }
  const tok = parsed && typeof parsed === 'object' ? (parsed.token && typeof parsed.token === 'object' ? parsed.token : parsed) : null;
  if (!tok || typeof tok.access_token !== 'string' || !tok.access_token.trim()) return null;
  return {
    accessToken: tok.access_token.trim(),
    refreshToken: typeof tok.refresh_token === 'string' ? tok.refresh_token.trim() : '',
    expiresAtMs: parseGoTime(tok.expiry ?? tok.expiry_date ?? tok.expires_at),
  };
}

/** A pasted value is either a JSON token payload or a bare access token. */
function parsePastedCredential(value) {
  const text = String(value || '').trim();
  if (text.startsWith('{')) return parseTokenPayload(text);
  return text ? { accessToken: text, refreshToken: '', expiresAtMs: 0 } : null;
}

/**
 * Read one generic credential's blob from Windows Credential Manager.
 * READ-ONLY: only `CredReadW` and `CredFree` are ever called. The returned
 * bytes must never be logged or persisted. In `CREDENTIALW` the blob size sits
 * at offset 32 and the blob pointer at offset 40 on x64 (24 / 28 on x86).
 */
function readWindowsCredentialBlob(target) {
  const is64 = process.arch === 'x64' || process.arch === 'arm64';
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -Namespace Dqs -Name CredMan -MemberDefinition @'",
    '[System.Runtime.InteropServices.DllImport("advapi32.dll", SetLastError = true, CharSet = System.Runtime.InteropServices.CharSet.Unicode)]',
    'public static extern bool CredReadW(string target, int type, int flags, out IntPtr credential);',
    '[System.Runtime.InteropServices.DllImport("advapi32.dll")]',
    'public static extern void CredFree(IntPtr credential);',
    "'@",
    '$p = [IntPtr]::Zero',
    `$target = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${Buffer.from(target, 'utf8').toString('base64')}'))`,
    'if (-not [Dqs.CredMan]::CredReadW($target, 1, 0, [ref]$p)) { exit 2 }',
    'try {',
    `  $size = [System.Runtime.InteropServices.Marshal]::ReadInt32($p, ${is64 ? 32 : 24})`,
    '  if ($size -le 0 -or $size -gt 1048576) { exit 3 }',
    `  $blob = [System.Runtime.InteropServices.Marshal]::ReadIntPtr($p, ${is64 ? 40 : 28})`,
    '  $bytes = New-Object byte[] $size',
    '  [System.Runtime.InteropServices.Marshal]::Copy($blob, $bytes, 0, $size)',
    '  [Console]::Out.Write([System.Convert]::ToBase64String($bytes))',
    '} finally { [Dqs.CredMan]::CredFree($p) }',
  ].join('\n');
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      windowsHide: true,
      timeout: 20_000,
      maxBuffer: 1024 * 1024,
    }, (err, stdout) => {
      if (err) {
        reject(quotaError(err.code === 2 ? 'not_found' : 'network_error', 'Windows Credential Manager read failed'));
        return;
      }
      const text = String(stdout || '').trim();
      resolve(text ? Buffer.from(text, 'base64') : null);
    });
  });
}

function execToFile(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 10_000, maxBuffer: 256 * 1024 }, (err, stdout) => resolve(err ? '' : String(stdout || '')));
  });
}

/** Read the signed-in Antigravity token from the OS keychain. Returns null when absent. */
export async function readKeychainToken(env = process.env) {
  let raw = '';
  if (process.platform === 'win32') {
    const blob = await readWindowsCredentialBlob(KEYCHAIN_TARGET).catch((err) => {
      if (err?.quotaCode === 'not_found') return null;
      throw err;
    });
    raw = blob ? blob.toString('utf8') : '';
  } else if (process.platform === 'darwin') {
    raw = await execToFile('security', ['find-generic-password', '-s', 'gemini', '-a', 'antigravity', '-w']);
  } else if (process.platform === 'linux') {
    raw = await execToFile('secret-tool', ['lookup', 'service', 'gemini', 'username', 'antigravity']);
  }
  void env;
  return raw.trim() ? parseTokenPayload(raw) : null;
}

function fallbackTokenFile() {
  return path.join(os.homedir(), '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
}

function localStateDir() {
  return path.join(os.homedir(), '.gemini', 'antigravity');
}

/** Loopback language servers Antigravity registered; stale files simply fail fast later. */
export function daemonCandidates() {
  const dir = path.join(localStateDir(), 'daemon');
  const out = [];
  try {
    if (!fs.existsSync(dir)) return out;
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      let hub = null;
      try { hub = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { continue; }
      const port = toNumber(hub?.httpPort);
      if (port !== null && port > 0 && port < 65536) out.push({ port, csrfToken: typeof hub?.csrfToken === 'string' ? hub.csrfToken : '' });
    }
  } catch {}
  return out;
}

async function daemonRpc(runtime, port, csrfToken, method, signal) {
  const headers = { 'content-type': 'application/json', 'x-codeium-csrf-token': csrfToken };
  return fetchJson(`http://127.0.0.1:${port}/${LS_RPC}/${method}`, {
    method: 'POST', headers, body: '{}', timeoutMs: 4000, signal, fetchImpl: runtime.fetchImpl,
  });
}

/** Quota from a running Antigravity; null when no local language server answers. */
async function fetchFromDaemon(runtime, signal) {
  for (const candidate of daemonCandidates()) {
    if (candidate.csrfToken) registerTraceSecret(candidate.csrfToken);
    try {
      const status = await daemonRpc(runtime, candidate.port, candidate.csrfToken, 'GetUserStatus', signal);
      const quota = await daemonRpc(runtime, candidate.port, candidate.csrfToken, 'RetrieveUserQuotaSummary', signal);
      const tierName = String(status?.userStatus?.userTier?.name || status?.userStatus?.planStatus?.planInfo?.planName || '').trim();
      return { groups: extractGroups(quota), tierName };
    } catch (err) {
      if (err?.quotaCode === 'caller_aborted' || signal?.aborted) throw err;
    }
  }
  return null;
}

/** The summary arrives under `groups`, `response.groups` or `quotaSummary.groups`. */
export function extractGroups(body) {
  const root = body && typeof body === 'object' ? body : {};
  for (const candidate of [root.groups, root.response?.groups, root.quotaSummary?.groups]) {
    if (Array.isArray(candidate)) return candidate;
  }
  return [];
}

/** Refresh in memory only: Google does not rotate the refresh token, so nothing is written back. */
async function refreshAccessToken(runtime, refreshToken, signal) {
  const response = await fetchJson(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      client_id: OAUTH_CLIENT_ID,
      client_secret: OAUTH_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }).toString(),
    signal,
    fetchImpl: runtime.fetchImpl,
  }).catch((err) => {
    if (err?.quotaCode === 'auth_failed' || err?.httpStatus === 400) {
      throw quotaError('auth_failed', 'Google 拒绝了 Antigravity 刷新令牌，请重新登录 Antigravity');
    }
    throw err;
  });
  if (!response?.access_token) throw quotaError('auth_failed', 'Google 拒绝了 Antigravity 刷新令牌，请重新登录 Antigravity');
  return { accessToken: String(response.access_token), expiresAtMs: Date.now() + (toNumber(response.expires_in) ?? 3600) * 1000 };
}

async function codeAssist(runtime, accessToken, endpoint, payload, userAgent, signal) {
  try {
    return await fetchJson(`${CODE_ASSIST_BASE}/v1internal:${endpoint}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
        accept: '*/*',
        'user-agent': userAgent,
        'x-goog-api-client': X_GOOG_API_CLIENT,
      },
      body: payload,
      signal,
      fetchImpl: runtime.fetchImpl,
    });
  } catch (err) {
    if (err?.quotaCode === 'auth_failed') {
      throw quotaError('auth_failed', 'Antigravity 令牌被 Google 拒绝，请重新登录 Antigravity');
    }
    throw err;
  }
}

/** Project id arrives as a bare string or as `{ id }` / `{ projectId }`. */
export function extractProject(load) {
  const field = load?.cloudaicompanionProject;
  const value = typeof field === 'string' ? field : (field?.id ?? field?.projectId);
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

/**
 * One window per recognised bucket. A bucket without a valid `remainingFraction`
 * is skipped rather than assumed full; a `disabled` bucket has 0% remaining.
 */
export function buildWindows(groups) {
  const windows = [];
  const taken = new Set();
  for (const group of Array.isArray(groups) ? groups : []) {
    const groupName = String(group?.displayName || '');
    for (const bucket of Array.isArray(group?.buckets) ? group.buckets : []) {
      const bucketId = String(bucket?.bucketId || '').toLowerCase();
      const weekly = bucketId.endsWith('weekly') || bucket?.window === 'weekly';
      const fiveHour = bucketId.endsWith('5h') || bucket?.window === '5h';
      if (!weekly && !fiveHour) continue;
      const family = bucketId.startsWith('gemini') || /gemini/i.test(groupName)
        ? 'gemini'
        : (bucketId.startsWith('3p') || /claude|gpt/i.test(groupName) ? 'claudeGpt' : '');
      const known = KNOWN_BUCKETS.find((def) => def.family === family && def.weekly === weekly);
      const slotId = known ? known.id : `agy_${sha16(`${groupName}:${bucketId}`).slice(0, 8)}`;
      if (taken.has(slotId)) continue;
      const fraction = toNumber(bucket?.remainingFraction);
      const remainingPercent = bucket?.disabled === true ? 0 : (fraction !== null && fraction >= 0 && fraction <= 1 ? clampPct(fraction * 100) : null);
      if (remainingPercent === null) continue;
      const window = makeWindow({
        id: slotId,
        shortLabel: known ? known.shortLabel : `${groupName.slice(0, 10)} ${weekly ? '7天' : '5时'}`,
        shortLabelEn: known ? known.shortLabelEn : `${groupName.slice(0, 10)} ${weekly ? '7d' : '5h'}`,
        label: known ? known.label : `${groupName || bucketId} ${weekly ? '本周窗口' : '5小时窗口'}`,
        labelEn: known ? known.labelEn : `${groupName || bucketId} ${weekly ? 'weekly window' : '5-hour window'}`,
        remainingPercent,
        resetsAt: normalizeResetMs(bucket?.resetTime),
      });
      if (window) {
        taken.add(slotId);
        windows.push(window);
      }
    }
  }
  return windows;
}

export function buildPlan(load, tierName) {
  const id = String(load?.currentTier?.id || '').trim().toLowerCase();
  const name = String(load?.currentTier?.name || tierName || '').trim();
  const tierLabel = TIER_LABELS[id] || (id && id !== 'free-tier' ? id.replace(/-tier$/, '').replace(/-/g, ' ') : '');
  return {
    productName: name && name.toLowerCase() !== 'antigravity' ? `Antigravity · ${name}` : 'Antigravity',
    tier: id,
    tierLabel: tierLabel ? tierLabel.charAt(0).toUpperCase() + tierLabel.slice(1) : '',
    version: '',
    level: id,
    validEnd: '',
    renewAt: '',
  };
}

function snapshot(adapter, source, { windows, plan, origin, now }) {
  return buildStatusSnapshot(adapter, {
    status: 'ok',
    kind: 'plan',
    source,
    plan,
    windows,
    coverage: 'Antigravity 各模型组额度（Gemini 与 Claude/GPT 分别计算）',
    coverageEn: 'Antigravity quota per model group (Gemini and Claude/GPT are metered separately)',
    note: origin === 'daemon'
      ? '数据来自本机正在运行的 Antigravity。Antigravity 没有重置卡：付费套餐基础额度用尽后可按设置使用 Google AI 积分超额。单击胶囊立即刷新。'
      : '数据来自 Google Code Assist 接口（使用系统钥匙串中的 Antigravity 登录令牌，只读不写）。Antigravity 没有重置卡。单击胶囊立即刷新。',
    noteEn: origin === 'daemon'
      ? 'Served by the local Antigravity language server. Antigravity has no reset cards; paid plans may spend Google AI credits as overage. Click chip to refresh.'
      : 'Served by the Google Code Assist API with the sign-in token read from the OS keychain (read-only). Antigravity has no reset cards. Click chip to refresh.',
    fetchedAt: now,
  });
}

export const antigravityAdapter = {
  id: ADAPTER_ID,
  name: 'Antigravity (Google)',
  shortName: 'Antigravity',
  category: 'plan',
  tier: 'beta',
  credentialRef: 'QUOTA_ANTIGRAVITY_ACCESS_TOKEN',
  defaultEnvRefs: ['ANTIGRAVITY_ACCESS_TOKEN'],
  description: 'Google Antigravity 额度：Gemini 与 Claude/GPT 两组模型的 5 小时 / 周窗口（只读系统钥匙串中的登录令牌，或 Antigravity 运行时的本地接口）',
  descriptionEn: 'Google Antigravity quota: 5-hour / weekly windows for the Gemini and Claude/GPT model groups (read-only OS keychain token or the local Antigravity server)',
  setupHintZh: '请先登录 Antigravity（桌面版或 agy CLI）；登录令牌保存在系统钥匙串，插件只读不写。也可填写访问令牌或自定义端点。',
  setupHintEn: 'Sign in to Antigravity (desktop app or agy CLI) first; the sign-in token lives in the OS keychain and is only read, never written. A pasted access token or custom endpoint works too.',

  match({ providerId = '', modelId = '' }) {
    const p = String(providerId || '').toLowerCase();
    const m = String(modelId || '').toLowerCase();
    if (/antigravity/.test(p)) return 95;
    if (/antigravity/.test(m) || /^agy[-_]/.test(m)) return 90;
    return 0;
  },

  /** The chip shows two windows: surface the model group the selected model belongs to. */
  orderWindows(windows, modelId) {
    const thirdParty = /claude|sonnet|opus|haiku|gpt|o3|o4|codex/i.test(String(modelId || ''));
    const leads = thirdParty ? /^claudeGpt/ : /^gemini/;
    return windows.map((window, index) => ({ window, index }))
      .sort((a, b) => (Number(leads.test(b.window.id)) - Number(leads.test(a.window.id))) || (a.index - b.index))
      .map((item) => item.window);
  },

  /** Cheap detection only: the keychain itself is read later, inside `fetch`. */
  async resolveSource(runtime, { matchCtx = {} } = {}) {
    const override = runtime.settings.providerOverrides?.[ADAPTER_ID] || {};
    const refs = [override.credentialRef, this.credentialRef, ...this.defaultEnvRefs].filter(Boolean);
    const cred = await resolveFirstCredential(runtime, refs);
    if (override.baseUrl || cred) {
      return {
        token: cred?.token || '',
        baseUrl: (override.baseUrl || '').replace(/\/+$/, ''),
        source: cred ? (cred.source === 'env' ? `env (${cred.ref})` : `dsh (${cred.ref})`) : 'custom-endpoint',
        fingerprint: `${ADAPTER_ID}:${cred?.fingerprint || sha16(override.baseUrl || '')}`,
      };
    }
    if (runtime.settings.localCliAutoDiscovery === false) return null;
    const hasLocal = fs.existsSync(localStateDir()) || fs.existsSync(fallbackTokenFile());
    if (!hasLocal) return null;
    return { token: '', baseUrl: '', local: true, source: 'keychain (Antigravity 登录)', fingerprint: `${ADAPTER_ID}:local` };
  },

  async fetch(runtime, source, { signal, matchCtx } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    const adapter = this;

    // Custom endpoint: an Antigravity-style `groups` payload or a generic window payload.
    if (source.baseUrl) {
      const body = await fetchJson(source.baseUrl, {
        headers: source.token ? { authorization: `Bearer ${source.token}` } : {},
        signal,
        fetchImpl: runtime.fetchImpl,
      });
      const groups = extractGroups(body);
      if (groups.length > 0) {
        return snapshot(adapter, source.source, { windows: buildWindows(groups), plan: buildPlan(body, ''), origin: 'custom', now });
      }
      const generic = [];
      for (const [key, id, shortLabel, shortLabelEn, label, labelEn] of [
        ['fiveHour', 'fiveHour', '5时', '5h', '当前窗口', 'Primary window'],
        ['weekly', 'weekly', '7天', '7d', '本周窗口', 'Weekly window'],
      ]) {
        const w = makeWindow({
          id,
          shortLabel, shortLabelEn, label, labelEn,
          usedPercent: toNumber(body?.[key]?.usedPercent),
          remainingPercent: toNumber(body?.[key]?.remainingPercent),
          resetsAt: body?.[key]?.resetsAt ?? null,
        });
        if (w) generic.push(w);
      }
      if (generic.length > 0) {
        return snapshot(adapter, source.source, { windows: generic, plan: { productName: 'Antigravity', tier: '', tierLabel: '', version: '', level: '', validEnd: '', renewAt: '' }, origin: 'custom', now });
      }
      throw quotaError('parse_error', 'Antigravity endpoint returned unrecognized payload');
    }

    // 1. A running Antigravity answers on loopback within milliseconds.
    if (source.local && runtime.settings.localCliAutoDiscovery !== false) {
      const local = await fetchFromDaemon(runtime, signal);
      if (local) {
        const windows = buildWindows(local.groups);
        if (windows.length > 0) {
          return snapshot(adapter, `${source.source} + 本地接口`, { windows, plan: buildPlan({}, local.tierName), origin: 'daemon', now });
        }
      }
    }

    // 2. Cloud: the account's own sign-in token.
    const queryCloud = async (accessToken) => {
      const metadata = {
        mode: 'FULL_ELIGIBILITY_CHECK',
        metadata: {
          ideName: 'antigravity',
          ideType: 'ANTIGRAVITY',
          ideVersion: IDE_VERSION,
          pluginVersion: 'dsh-quota-statusbar',
          platform: platformName(),
          updateChannel: 'stable',
          pluginType: 'GEMINI',
        },
      };
      const ideUserAgent = `antigravity/${IDE_VERSION} ${osName()}/${archName()} google-api-nodejs-client/10.3.0`;
      const load = await codeAssist(runtime, accessToken, 'loadCodeAssist', metadata, ideUserAgent, signal);
      const project = extractProject(load);
      if (!project) throw quotaError('parse_error', 'Antigravity did not report a project to query quota for');
      // The quota endpoint answers with empty buckets unless the models call ran first.
      await codeAssist(runtime, accessToken, 'fetchAvailableModels', { project }, ideUserAgent, signal).catch((err) => {
        if (err?.quotaCode === 'caller_aborted' || signal?.aborted) throw err;
        return null;
      });
      const quota = await codeAssist(
        runtime, accessToken, 'retrieveUserQuotaSummary', { project },
        `antigravity/cli/${CLI_VERSION} ${osName()}/${archName()}`, signal,
      );
      return { load, quota };
    };
    const resolveLocalToken = async () => {
      const pasted = source.token ? parsePastedCredential(source.token) : null;
      if (pasted) return pasted;
      const fromFile = readTextFile(fallbackTokenFile());
      const parsedFile = fromFile.trim() ? parseTokenPayload(fromFile) : null;
      return parsedFile || readKeychainToken(runtime.env).catch(() => null);
    };

    let accessToken = '';
    let usedCachedToken = false;
    const cacheFp = String(source.fingerprint || 'local');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!accessToken) {
        if (tokenCache.accessToken && tokenCache.fingerprint === cacheFp && tokenCache.expiresAtMs > now + 60_000) {
          accessToken = tokenCache.accessToken;
          usedCachedToken = true;
        } else {
          const token = await resolveLocalToken();
          if (!token) {
            throw quotaError('unconfigured', '未找到 Antigravity 登录令牌：请先登录 Antigravity（桌面版或 agy CLI），或在设置中填写访问令牌');
          }
          registerTraceSecret(token.accessToken);
          if (token.refreshToken) registerTraceSecret(token.refreshToken);
          accessToken = token.accessToken;
          let expiresAtMs = token.expiresAtMs || 0;
          if (expiresAtMs && expiresAtMs <= now + 60_000) {
            if (!token.refreshToken) throw quotaError('auth_failed', 'Antigravity 访问令牌已过期且没有刷新令牌，请重新登录 Antigravity');
            const refreshed = await refreshAccessToken(runtime, token.refreshToken, signal);
            registerTraceSecret(refreshed.accessToken);
            accessToken = refreshed.accessToken;
            expiresAtMs = refreshed.expiresAtMs;
          }
          if (expiresAtMs > now + 60_000) {
            tokenCache.fingerprint = cacheFp;
            tokenCache.accessToken = accessToken;
            tokenCache.expiresAtMs = expiresAtMs;
          }
        }
      }
      try {
        const { load, quota } = await queryCloud(accessToken);
        const windows = buildWindows(extractGroups(quota));
        if (windows.length === 0) throw quotaError('parse_error', 'Antigravity quota summary contained no usable bucket');
        return snapshot(adapter, source.source, { windows, plan: buildPlan(load, ''), origin: 'cloud', now });
      } catch (err) {
        if (err?.quotaCode !== 'auth_failed' || !usedCachedToken) throw err;
        // The cached token may belong to an account the user signed out of: drop it and retry once.
        tokenCache.fingerprint = '';
        tokenCache.accessToken = '';
        tokenCache.expiresAtMs = 0;
        accessToken = '';
        usedCachedToken = false;
      }
    }
    throw quotaError('auth_failed', 'Antigravity 令牌被 Google 拒绝，请重新登录 Antigravity');
  },
};

export default antigravityAdapter;
