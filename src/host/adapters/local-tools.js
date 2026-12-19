/**
 * Adapters for local coding-agent ecosystems that have no vendor quota API of
 * their own, or whose usage is only exposed through a local CLI / database.
 *
 *  - Oh My Pi (`omp`): `omp usage --json` is the documented machine-readable
 *    way to list plan limits across the providers omp is signed in to. The JSON
 *    schema is not published, so the parser is tolerant by design and reports
 *    the top-level keys it could not interpret instead of failing silently.
 *  - WorkBuddy (Tencent): no official quota API. `~/.workbuddy/workbuddy.db`
 *    records credits and requests consumed on this machine; it says nothing
 *    about the remaining plan balance, which only the WorkBuddy app shows.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildStatusSnapshot, clampPct, fetchJson, makeWindow, quotaError, toNumber } from './types.js';

/**
 * Run the documented `omp usage --json` command. The command line is a constant:
 * the executable is never taken from settings, so plugin settings cannot turn
 * into arbitrary code execution. stderr is never surfaced (account identifiers).
 */
function runOmpUsage(timeout = 25_000) {
  return new Promise((resolve, reject) => {
    const file = process.platform === 'win32' ? 'omp.cmd' : 'omp';
    const onDone = (err, stdout) => {
      if (err) {
        if (err.code === 'ENOENT') {
          reject(quotaError('not_found', 'omp executable not found'));
          return;
        }
        const killed = err.killed || err.signal === 'SIGTERM';
        reject(quotaError(killed ? 'network_error' : 'parse_error', killed ? 'omp usage --json timed out' : 'omp usage --json exited non-zero'));
        return;
      }
      resolve(String(stdout || ''));
    };
    execFile(file, ['usage', '--json'], { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err && err.code === 'ENOENT' && process.platform === 'win32') {
        execFile('omp', ['usage', '--json'], { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, onDone);
        return;
      }
      onDone(err, stdout);
    });
  });
}

function firstNumber(source, keys) {
  for (const key of keys) {
    const value = toNumber(source?.[key]);
    if (value !== null) return value;
  }
  return null;
}

const WINDOW_LIST_KEYS = ['windows', 'limits', 'meters', 'quotas', 'buckets', 'quota'];
const RESET_KEYS = ['resetAt', 'resetsAt', 'reset_time', 'resetTime', 'reset', 'reset_at'];

function windowName(entry, index) {
  for (const key of ['label', 'name', 'window', 'id', 'kind', 'type']) {
    if (typeof entry?.[key] === 'string' && entry[key].trim()) return entry[key].trim().slice(0, 24);
  }
  return `window-${index + 1}`;
}

/** `reset` may be an ISO timestamp, epoch seconds / ms, or a relative "{ value, unit }". */
function resetToMs(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') {
    const n = toNumber(value.value ?? value.seconds ?? value.ms);
    if (n === null) return null;
    const unit = String(value.unit || '').toLowerCase();
    return Date.now() + n * (unit.startsWith('ms') ? 1 : (unit.startsWith('h') ? 3_600_000 : (unit.startsWith('m') ? 60_000 : 1000)));
  }
  if (typeof value === 'number') return value > 1e12 ? value : (value > 1e9 ? value * 1000 : null);
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

/** Turn whatever omp returned into windows; `unparsed` collects what was not understood. */
export function parseOmpWindows(report) {
  const windows = [];
  const unparsed = [];
  const listKey = WINDOW_LIST_KEYS.find((key) => Array.isArray(report?.[key]));
  const entries = listKey ? report[listKey] : [];
  if (!listKey) {
    for (const [key, value] of Object.entries(report || {})) {
      if (value && typeof value === 'object' && !Array.isArray(value)) entries.push({ __key: key, ...value });
    }
  }
  entries.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return;
    const usedPctRaw = firstNumber(entry, ['usedPercent', 'used_percent', 'percent']);
    const usedFracRaw = firstNumber(entry, ['utilization', 'usedRatio', 'used_ratio']);
    const remPctRaw = firstNumber(entry, ['remainingPercent', 'remaining_percent']);
    const remFracRaw = firstNumber(entry, ['remainingFraction', 'remaining_fraction', 'remainingRatio']);
    const usedCount = firstNumber(entry, ['used', 'usage']);
    const total = firstNumber(entry, ['total', 'limit', 'allowance', 'entitlement']);
    const name = windowName(entry, index);

    let usedPercent = usedPctRaw !== null ? clampPct(usedPctRaw) : null;
    if (usedPercent === null && usedFracRaw !== null) {
      usedPercent = clampPct(usedFracRaw <= 1 ? usedFracRaw * 100 : usedFracRaw);
    }
    let remainingPercent = remPctRaw !== null ? clampPct(remPctRaw) : null;
    if (remainingPercent === null && remFracRaw !== null) {
      remainingPercent = clampPct(remFracRaw <= 1 ? remFracRaw * 100 : remFracRaw);
    }
    if (usedPercent === null && remainingPercent !== null) usedPercent = clampPct(100 - remainingPercent);
    if (remainingPercent === null && usedPercent !== null) remainingPercent = clampPct(100 - usedPercent);

    const window = makeWindow({
      id: `omp_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 28) || index}`,
      shortLabel: name.slice(0, 10),
      shortLabelEn: name.slice(0, 10),
      label: name,
      labelEn: name,
      usedPercent,
      remainingPercent,
      used: usedCount,
      total,
      resetsAt: RESET_KEYS.map((key) => resetToMs(entry[key])).find((ms) => ms !== null) ?? null,
    });
    if (window) windows.push(window);
    else unparsed.push(Object.keys(entry).filter((k) => k !== '__key').slice(0, 8).join(','));
  });
  return { windows, unparsed, listKey };
}

export const ohMyPiAdapter = {
  id: 'oh-my-pi',
  name: 'Oh My Pi (omp)',
  shortName: 'OhMyPi',
  category: 'plan',
  tier: 'beta',
  credentialRef: 'QUOTA_OMP_TOKEN',
  defaultEnvRefs: ['OH_MY_PI_API_KEY', 'OMP_API_KEY'],
  modelScoped: true,
  description: 'Oh My Pi：通过官方 `omp usage --json` 读取已登录各供应商的套餐额度窗口',
  descriptionEn: 'Oh My Pi: plan limits of every signed-in provider through the official `omp usage --json`',
  setupHintZh: '安装并登录 Oh My Pi（omp）后自动读取；需要 omp 命令在 PATH 中（只运行官方的 omp usage --json）。',
  setupHintEn: 'Detected automatically once Oh My Pi (omp) is installed and signed in; the omp command must be on PATH (only the official omp usage --json is run).',

  match({ providerId = '', modelId = '' }) {
    const p = String(providerId || '').toLowerCase();
    const m = String(modelId || '').toLowerCase();
    if (/oh[-_ ]?my[-_ ]?pi/.test(p) || /\bomp\b/.test(p)) return 94;
    if (/^omp[-_]/.test(m) || /oh[-_ ]?my[-_ ]?pi/.test(m)) return 86;
    return 0;
  },

  async resolveSource(runtime) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    if (override.baseUrl) {
      return { token: '', baseUrl: override.baseUrl.replace(/\/+$/, ''), source: 'custom-endpoint', fingerprint: `oh-my-pi:${override.baseUrl}` };
    }
    if (runtime.settings.localCliAutoDiscovery === false) return null;
    for (const rel of [['.omp'], ['.pi', 'agent']]) {
      if (fs.existsSync(path.join(os.homedir(), ...rel))) {
        return { token: '', source: 'omp usage --json', fingerprint: 'oh-my-pi:local' };
      }
    }
    return null;
  },

  async fetch(runtime, source, { signal, matchCtx } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    if (signal?.aborted) throw quotaError('caller_aborted', 'request aborted');
    // Custom endpoint: any JSON that carries omp-style usage windows.
    if (source.baseUrl) {
      const body = await fetchJson(source.baseUrl, {
        headers: source.token ? { authorization: `Bearer ${source.token}` } : {},
        signal,
        fetchImpl: runtime.fetchImpl,
      });
      const { windows } = parseOmpWindows(body?.reports?.[0] && body.reports[0] || body);
      if (windows.length === 0) throw quotaError('parse_error', 'Custom Oh My Pi endpoint returned no recognisable windows');
      return buildStatusSnapshot(this, {
        status: 'ok', kind: 'plan', source: source.source,
        plan: { productName: 'Oh My Pi', version: '', level: '', validEnd: '', renewAt: '' },
        windows, coverage: 'Oh My Pi（自定义端点）', coverageEn: 'Oh My Pi (custom endpoint)',
        fetchedAt: now,
      });
    }
    let stdout;
    try {
      stdout = await runOmpUsage();
    } catch (err) {
      if (err?.quotaCode === 'not_found') {
        return buildStatusSnapshot(this, {
          status: 'stub',
          kind: 'plan',
          source: source.source,
          statusMessage: '未能在 PATH 中运行 omp：请确认已安装 Oh My Pi 且 omp 命令可用',
          statusMessageEn: 'Could not run omp from PATH: install Oh My Pi and make sure the omp command is available',
          fetchedAt: now,
        });
      }
      throw err;
    }
    let parsed;
    try { parsed = JSON.parse(stdout); } catch { throw quotaError('parse_error', 'omp usage --json did not return JSON'); }
    const reports = Array.isArray(parsed?.reports) ? parsed.reports : [];
    const providerOf = (report) => String(report?.provider || report?.providerId || report?.vendor || '').toLowerCase();
    const model = String(matchCtx?.modelId || '').toLowerCase();
    // Prefer the report whose provider matches the selected model, else the first with windows.
    const ordered = [...reports].sort((a, b) => Number(/claude|sonnet|opus/.test(model) && /anthropic|claude/.test(providerOf(b)) ? 1 : 0) - Number(/claude|sonnet|opus/.test(model) && /anthropic|claude/.test(providerOf(a)) ? 1 : 0));
    let best = null;
    const unparsed = [];
    for (const report of ordered) {
      const result = parseOmpWindows(report);
      if (result.windows.length > 0 && !best) best = { report, ...result };
      else if (result.windows.length === 0) unparsed.push(...result.unparsed.map((u) => `${providerOf(report) || 'report'}{${u}}`));
    }
    if (!best) {
      return buildStatusSnapshot(this, {
        status: 'stub',
        kind: 'plan',
        source: source.source,
        statusMessage: `omp 未返回可识别的额度窗口（omp usage 的 JSON 结构未公开）。返回的顶层字段：${Object.keys(parsed || {}).join(', ')}${reports[0] ? `；报告字段：${Object.keys(reports[0]).join(', ')}` : ''}${unparsed.length ? `；未识别：${unparsed.slice(0, 3).join(' | ')}` : ''}`,
        statusMessageEn: `omp returned no recognised quota windows (its JSON schema is unpublished). Top-level keys: ${Object.keys(parsed || {}).join(', ')}${reports[0] ? `; report keys: ${Object.keys(reports[0]).join(', ')}` : ''}`,
        fetchedAt: now,
      });
    }
    const provider = providerOf(best.report) || 'omp';
    const tierLabel = String(best.report?.plan || best.report?.tier || best.report?.planName || '').trim().slice(0, 24);
    return buildStatusSnapshot(this, {
      status: 'ok',
      kind: 'plan',
      source: `${source.source} · ${provider}`,
      plan: { productName: `Oh My Pi · ${provider}`, tier: provider, tierLabel, version: '', level: provider, validEnd: '', renewAt: '' },
      windows: best.windows,
      coverage: `Oh My Pi 已登录的 ${provider} 账号额度`,
      coverageEn: `Plan limits of the ${provider} account signed in to Oh My Pi`,
      note: '数据来自官方命令 omp usage --json（按已登录账号实时查询）。单击胶囊立即刷新。',
      noteEn: 'Served by the official omp usage --json command (live, per signed-in account). Click chip to refresh.',
      fetchedAt: now,
    });
  },
};

function workbuddyDataDirs(env = process.env) {
  const out = [];
  for (const base of [env.WB_DATA_DIR, env.CODEBUDDY_CONFIG_DIR, path.join(os.homedir(), '.workbuddy'), path.join(os.homedir(), '.workbuddy-ai')]) {
    if (base && fs.existsSync(path.join(base, 'workbuddy.db')) && !out.includes(base)) out.push(base);
  }
  return out;
}

/** Copy the database (and its WAL) aside, then read it read-only so WorkBuddy's own writes never block. */
function snapshotSqlite(dbFile) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dqs-workbuddy-'));
  const target = path.join(dir, 'workbuddy.db');
  try {
    fs.copyFileSync(dbFile, target);
    for (const suffix of ['-wal', '-shm']) {
      try { fs.copyFileSync(`${dbFile}${suffix}`, `${target}${suffix}`); } catch {}
    }
    return { dir, target };
  } catch (err) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    throw err;
  }
}

/** Credits and requests this machine has burned through, from `session_usage`. Tolerant to schema drift. */
export async function readWorkBuddyUsage(dbFile) {
  const { DatabaseSync } = await import('node:sqlite');
  const copy = snapshotSqlite(dbFile);
  try {
    const db = new DatabaseSync(copy.target, { readOnly: true });
    try {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => String(row.name));
      if (!tables.includes('session_usage')) return { supported: false, tables, requests: 0, credits: 0, sessions: 0 };
      const columns = db.prepare('PRAGMA table_info(session_usage)').all().map((row) => String(row.name));
      const requests = toNumber(db.prepare('SELECT COUNT(*) AS n FROM session_usage').get()?.n) ?? 0;
      const sessions = toNumber(db.prepare('SELECT COUNT(DISTINCT session_id) AS n FROM session_usage').get()?.n) ?? 0;
      let credits = 0;
      if (columns.includes('credit_json')) {
        for (const row of db.prepare('SELECT credit_json AS c FROM session_usage LIMIT 20000').all()) {
          try {
            const map = JSON.parse(row.c || 'null');
            if (map && typeof map === 'object') for (const value of Object.values(map)) credits += toNumber(value) ?? 0;
          } catch {}
        }
      }
      return { supported: true, tables, columns, requests, sessions, credits: Math.round(credits * 1e6) / 1e6 };
    } finally {
      db.close();
    }
  } finally {
    try { fs.rmSync(copy.dir, { recursive: true, force: true }); } catch {}
  }
}

export const workbuddyAdapter = {
  id: 'workbuddy',
  name: 'WorkBuddy',
  shortName: 'WorkBuddy',
  category: 'plan',
  tier: 'beta',
  credentialRef: 'QUOTA_WORKBUDDY_TOKEN',
  defaultEnvRefs: ['WORKBUDDY_API_KEY', 'WORKBUDDY_TOKEN'],
  description: '腾讯 WorkBuddy：读取本机 workbuddy.db 的积分与请求消耗（官方未提供余额接口）',
  descriptionEn: 'Tencent WorkBuddy: credits and requests consumed on this machine from workbuddy.db (no official balance API)',
  setupHintZh: '检测到 ~/.workbuddy/workbuddy.db 后自动读取本机消耗；剩余积分请在 WorkBuddy 应用的「套餐与积分」页查看。',
  setupHintEn: 'Detected from ~/.workbuddy/workbuddy.db; it shows local consumption only. See the remaining credits in the WorkBuddy app (Plan & Credits).',

  match({ providerId = '', modelId = '' }) {
    const p = String(providerId || '').toLowerCase();
    const m = String(modelId || '').toLowerCase();
    if (/work[-_ ]?buddy|\bwb[-_]/.test(p)) return 94;
    if (/^work[-_]?buddy/.test(m)) return 86;
    return 0;
  },

  async resolveSource(runtime) {
    const override = runtime.settings.providerOverrides?.[this.id] || {};
    if (override.baseUrl) return { token: '', baseUrl: override.baseUrl.replace(/\/+$/, ''), source: 'custom-endpoint', fingerprint: `workbuddy:${override.baseUrl}` };
    if (runtime.settings.localCliAutoDiscovery === false) return null;
    const dirs = workbuddyDataDirs(runtime.env);
    if (dirs.length === 0) return null;
    return { token: '', baseUrl: '', dbFile: path.join(dirs[0], 'workbuddy.db'), source: `local (${dirs[0]})`, fingerprint: `workbuddy:${dirs[0]}` };
  },

  async fetch(runtime, source, { signal } = {}) {
    const now = runtime.now ? runtime.now() : Date.now();
    if (signal?.aborted) throw quotaError('caller_aborted', 'request aborted');
    if (source.baseUrl) {
      const body = await fetchJson(source.baseUrl, {
        headers: source.token ? { authorization: `Bearer ${source.token}` } : {},
        signal,
        fetchImpl: runtime.fetchImpl,
      });
      const amount = toNumber(body?.balance ?? body?.credits ?? body?.data?.balance);
      if (amount === null) throw quotaError('parse_error', 'Custom WorkBuddy endpoint returned unrecognized payload');
      return buildStatusSnapshot(this, { status: 'ok', kind: 'balance', source: source.source, balance: { amount, currency: 'credits' }, fetchedAt: now });
    }
    let usage;
    try {
      usage = await readWorkBuddyUsage(source.dbFile);
    } catch (err) {
      throw quotaError('parse_error', `读取 WorkBuddy 本地数据库失败 (${String(err?.message || err).slice(0, 80)})`);
    }
    if (!usage.supported) {
      return buildStatusSnapshot(this, {
        status: 'stub',
        kind: 'plan',
        source: source.source,
        statusMessage: 'WorkBuddy 本地数据库中没有 session_usage 表（可能是新版本变更了结构）',
        statusMessageEn: 'The WorkBuddy database has no session_usage table (the schema may have changed)',
        fetchedAt: now,
      });
    }
    return buildStatusSnapshot(this, {
      status: 'telemetry',
      kind: 'telemetry',
      source: source.source,
      plan: { productName: 'WorkBuddy', tier: 'local', tierLabel: 'Local', version: '', level: 'local', validEnd: '', renewAt: '' },
      windows: usage.credits > 0 ? [makeWindow({
        id: 'creditsUsed', shortLabel: '已耗积分', shortLabelEn: 'Credits used', label: '本机已消耗积分', labelEn: 'Credits consumed on this machine',
        usedPercent: 0, used: usage.credits, total: null, unit: 'credits',
      })] : [],
      coverage: 'WorkBuddy 本机消费记录（剩余积分无官方接口）',
      coverageEn: 'WorkBuddy local consumption (no official balance API)',
      statusMessage: 'WorkBuddy 未提供官方余额接口；当前展示本机累计消耗，剩余积分请在 WorkBuddy 应用内查看',
      statusMessageEn: 'WorkBuddy exposes no official balance API; showing local consumption. See the remaining credits in the WorkBuddy app',
      note: `本机共 ${usage.sessions} 个会话、${usage.requests} 条用量记录${usage.credits > 0 ? `、约 ${usage.credits} 积分` : ''}。单击胶囊立即刷新。`,
      noteEn: `${usage.sessions} sessions and ${usage.requests} usage records on this machine${usage.credits > 0 ? `, about ${usage.credits} credits` : ''}. Click chip to refresh.`,
      telemetry: {
        protocol: 'workbuddy', protocolLabel: 'WorkBuddy (local SQLite)', baseHost: 'local',
        todayTokens: 0, todayRequests: 0, totalTokens: 0, totalRequests: usage.requests,
        avgTps: null, avgTtftMs: null, cacheHitPercent: null,
      },
      fetchedAt: now,
    });
  },
};
