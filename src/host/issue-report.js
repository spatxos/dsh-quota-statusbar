/**
 * Issue-report writer for dsh-quota-statusbar.
 *
 * When a quota fetch fails, the registry hands over the diagnostic trace that was
 * collected during that single fetch. This module renders a copy-paste-ready
 * Markdown issue body under `<plugin data dir>/issue-reports/`.
 *
 * Nothing sensitive ever reaches disk:
 *   • every secret resolved during the fetch is registered and scrubbed verbatim,
 *   • secret-looking strings (JWT, sk-/gh*_ tokens, Bearer …) are masked,
 *   • JSON keys that identify an account or carry credentials are masked,
 *   • URL query values and credential headers are masked.
 */
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeHeadersForTrace, sanitizeUrlForTrace } from './adapters/types.js';

export const ISSUE_REPORT_STATUSES = new Set(['parse_error', 'network_error', 'auth_failed', 'rate_limited']);
export const ISSUE_REPORT_DIR_NAME = 'issue-reports';
export const ISSUE_REPOSITORY_URL = 'https://github.com/spatxos/dsh-quota-statusbar/issues';

const FILE_RE = /^\d{4}-\d{2}-\d{2}_\d{6}_[\w.-]{1,80}\.md$/;
const READ_NAME_RE = /^[\w.-]{1,120}\.md$/;
const DEFAULT_MAX_FILES = 20;
const DEFAULT_MERGE_WINDOW_MS = 24 * 3600 * 1000;
const MAX_PREVIEW_CHARS = 4000;
const MAX_SETTINGS_CHARS = 6000;

/** Keys that carry a credential or identify an account / user (`credentialRef` is only a name). */
const SENSITIVE_KEY = /key|token|secret|passwd|password|authorization|cookie|credential(?!ref)|sso|session|signature|fingerprint|tracking|(^|_)ids?$|\bsub\b|login|email|avatar|organization|owner|phone|address|account|tenant|workspace|subject|user(name)?($|_)/i;
const URL_KEY = /^(url|baseurl|baseURL|endpoint|apibase|origin)$/i;

const SECRET_PATTERNS = [
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, // JWT
  /\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}/g, // GitHub tokens
  /\bsk-[A-Za-z0-9._-]{8,}/g, // OpenAI / Anthropic style keys
  /\bya29\.[A-Za-z0-9._-]{8,}/g, // Google OAuth access tokens
  /\bAIza[A-Za-z0-9_-]{20,}/g, // Google API keys
  /\bxox[baprs]-[A-Za-z0-9-]{8,}/g, // Slack tokens
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, // bearer credentials echoed in text
  /\btoken\s+[A-Za-z0-9._~+/=-]{12,}/gi, // `Authorization: token <...>` (e.g. GitHub Copilot)
];

/** Replace every registered secret and every secret-looking token in free text. */
export function scrubText(text, secrets = []) {
  let out = String(text);
  for (const secret of secrets) {
    if (secret && secret.length > 5) out = out.split(secret).join('<redacted>');
  }
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, '<redacted>');
  return out;
}

/** Recursively redact a JSON-like value. */
export function redactValue(value, secrets = [], key = '', depth = 0) {
  if (depth > 8) return '<max-depth>';
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactValue(item, secrets, key, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 200)) {
      out[k] = redactValue(v, secrets, k, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') {
    if (SENSITIVE_KEY.test(key) && value.length > 2) return '<redacted>';
    if (URL_KEY.test(key) && /^https?:\/\//i.test(value.trim())) return sanitizeUrlForTrace(value);
    const safe = scrubText(value, secrets);
    return safe.length > 400 ? `${safe.slice(0, 400)}…` : safe;
  }
  if (typeof value === 'number' && SENSITIVE_KEY.test(key)) return '<redacted>';
  return value;
}

/** Render a raw response body: pretty JSON when possible, collapsed text otherwise. */
export function formatPreview(raw, secrets = []) {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    const json = JSON.stringify(redactValue(JSON.parse(text), secrets), null, 2);
    return json.length > MAX_PREVIEW_CHARS ? `${json.slice(0, MAX_PREVIEW_CHARS)}\n… (truncated)` : json;
  } catch {}
  const plain = scrubText(text, secrets).replace(/\s+/g, ' ');
  return plain.length > 600 ? `${plain.slice(0, 600)}… (truncated)` : plain;
}

const ADAPTER_KIND_LABELS = {
  builtin: '内置 built-in',
  custom: '自定义 HTTP custom HTTP',
  dropin: 'drop-in 脚本',
  dynamic: 'DSH 动态适配器',
};
const REASON_LABELS = { manual: '手动刷新 manual refresh', hover: '悬停 hover', poll: '后台轮询 background poll' };

function pad(n) {
  return String(n).padStart(2, '0');
}

/** Local wall-clock time with numeric UTC offset, e.g. 2026-12-13 21:08:38 (UTC+08:00). */
export function formatLocalTime(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(ms);
  const offMin = -d.getTimezoneOffset();
  const sign = offMin >= 0 ? '+' : '-';
  const off = `${sign}${pad(Math.floor(Math.abs(offMin) / 60))}:${pad(Math.abs(offMin) % 60)}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} (UTC${off})`;
}

function fileStamp(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** Inline code for Markdown: drop characters that would break the backtick span or a table cell. */
function code(value) {
  const clean = String(value ?? '').replace(/[`|\r\n]+/g, ' ').trim();
  return clean ? `\`${clean}\`` : '—';
}

function cell(value) {
  return String(value ?? '').replace(/[|\r\n]+/g, ' ').trim() || '—';
}

function table(rows) {
  return ['| 项 | 值 |', '| --- | --- |', ...rows.map(([k, v]) => `| ${cell(k)} | ${cell(v)} |`)].join('\n');
}

function renderTrace(trace, secrets) {
  const entries = Array.isArray(trace) ? trace.filter((e) => e && typeof e === 'object') : [];
  if (entries.length === 0) {
    return '_（没有记录到 HTTP 请求：错误发生在发出请求之前，例如未解析到凭据，或适配器在本地抛出了异常。）_\n\n_No HTTP request was recorded: the failure happened before any request was sent (no credential resolved, or the adapter threw locally)._';
  }
  return entries.map((entry, idx) => {
    const headers = Object.entries(sanitizeHeadersForTrace(entry.requestHeaders))
      .map(([k, v]) => `\`${k}: ${String(v).replace(/[`|\r\n]+/g, ' ').trim()}\``)
      .join(' ');
    const preview = formatPreview(entry.responsePreview, secrets);
    const outcome = entry.error ? `失败 ${entry.error.code}${entry.error.message ? ` — ${entry.error.message}` : ''}` : '成功 ok';
    return [
      `### ${idx + 1}. ${String(entry.method || 'GET').toUpperCase()} ${sanitizeUrlForTrace(entry.url)}`,
      `- HTTP 状态 / status: ${entry.httpStatus == null ? '—（未收到响应 no response）' : entry.httpStatus} · 耗时 / duration: ${Number(entry.durationMs) || 0} ms · 结果 / outcome: ${cell(outcome)}`,
      headers ? `- 请求头 / request headers: ${scrubText(headers, secrets)}` : '- 请求头 / request headers: —',
      preview
        ? `- 响应 / response（已脱敏 redacted）:\n\n\`\`\`\n${preview}\n\`\`\``
        : '- 响应 / response: _（空或不可读 empty or unreadable）_',
    ].join('\n');
  }).join('\n\n');
}

/** Build the Markdown issue body. Pure function (no I/O). */
export function buildIssueReport(info) {
  const {
    env = {},
    status = '',
    statusMessage = '',
    adapter = {},
    provider = '',
    model = '',
    credentialSource = '',
    reason = '',
    error = null,
    trace = [],
    secrets = [],
    settings = null,
    occurrence = { count: 1, firstAt: Date.now(), lastAt: Date.now() },
    pluginVersion = '',
  } = info || {};

  const adapterKind = ADAPTER_KIND_LABELS[adapter.kind] || adapter.kind || '—';
  const adapterLabel = [adapter.name || adapter.id || '—', adapter.id ? `(${adapter.id})` : '', `[${adapterKind}]`, adapter.protocol ? `{protocol: ${adapter.protocol}}` : '', adapter.dropinFile ? `{file: ${adapter.dropinFile}}` : ''].filter(Boolean).join(' ');
  const runtimeParts = [`Node.js v${env.nodeVersion || '?'}`, env.electronVersion ? `Electron ${env.electronVersion}` : '', `${env.platform || '?'} ${env.arch || ''}`.trim()].filter(Boolean).join(' · ');
  const proxy = settings?.proxyUrl ? `已配置 ${sanitizeUrlForTrace(settings.proxyUrl)}；直连域名: ${settings.proxyBypass || '（无）'}` : '未配置（直连 / 读取系统 HTTPS_PROXY）';

  let settingsJson = '';
  if (settings && typeof settings === 'object') {
    settingsJson = JSON.stringify(redactValue(settings, secrets), null, 2);
    if (settingsJson.length > MAX_SETTINGS_CHARS) settingsJson = `${settingsJson.slice(0, MAX_SETTINGS_CHARS)}\n… (truncated)`;
  }

  const target = provider || model ? `${provider || '—'} / ${model || '—'}` : '—（显式测试适配器 / explicit adapter test）';
  const steps = [
    `在 DSH 中把模型切换为 ${code(target)}；或打开「设置 → 插件 → 用量额度与综合状态栏 → 模型与供应商 → ${adapter.name || adapter.id || '对应适配器'}」`,
    '点击顶部的额度胶囊手动刷新，或等待后台轮询 / Switch to that model and click the quota chip (or wait for the background poll).',
    `额度卡片显示 ${code(statusMessage || status)} / The quota card shows this error.`,
  ];

  const document = `# [Bug] 额度查询报错 / Quota fetch failed：${adapter.name || adapter.id || '—'}（${status}）

> 由 dsh-quota-statusbar v${pluginVersion || '?'} 自动生成，可直接作为 Issue 正文粘贴（提交地址：${ISSUE_REPOSITORY_URL}）。
> 凭据与账号标识已自动脱敏；提交前请再浏览一遍，并补充文末的「预期行为」。
>
> Generated automatically by dsh-quota-statusbar v${pluginVersion || '?'}. Credentials and account identifiers were redacted automatically — please skim the text once and fill in "Expected behavior" before submitting.

## 概要 / Summary

${table([
  ['插件判定状态 status', code(status)],
  ['错误信息 message', code(statusMessage)],
  ['适配器 adapter', code(adapterLabel)],
  ['供应商 / 模型 provider / model', code(target)],
  ['凭据来源 credential source', code(`${credentialSource || 'none'}（仅名称，不含密钥 / name only, no secret）`)],
  ['触发方式 trigger', REASON_LABELS[reason] || reason || '—'],
  ['上游 HTTP 状态 upstream HTTP status', error?.httpStatus == null ? '—' : String(error.httpStatus)],
  ['首次发生 first seen', formatLocalTime(occurrence.firstAt)],
  ['最近发生 last seen', formatLocalTime(occurrence.lastAt)],
  ['累计次数 occurrences', String(occurrence.count || 1)],
])}

## 环境 / Environment

${table([
  ['插件版本 plugin version', pluginVersion || '—'],
  ['DSH 版本 DSH version', env.dshVersion || '（请填写：设置 → 关于 Please fill in from Settings → About）'],
  ['运行时 runtime', runtimeParts],
  ['DSH 配置 profile', env.dshProfile || '—'],
  ['HTTP 代理 proxy', proxy],
])}

## 请求记录 / Request trace（按时间顺序，已脱敏 redacted）

${renderTrace(trace, secrets)}

## 插件设置 / Plugin settings（非敏感项，已脱敏）

${settingsJson ? `\`\`\`json\n${settingsJson}\n\`\`\`` : '_（未提供 not available）_'}

## 复现步骤 / Steps to reproduce

${steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}

## 预期行为 / Expected behavior

（请补充：你期望看到的结果，例如「显示 5 小时窗口的剩余百分比」或「显示账户余额」。
Please describe what you expected to see, e.g. "remaining percentage of the 5-hour window" or "account balance".）

## 补充信息 / Additional context

（可选：截图、服务商套餐类型、是否通过代理或中转、该 Key 在厂商控制台是否正常。
Optional: screenshots, plan type, proxy / relay setup, whether the key works in the vendor console.）
`;
  // The builder is safe on its own: free-text fields such as the error message are scrubbed here,
  // and `IssueReporter.write` scrubs the whole document once more as a second layer.
  return scrubText(document, secrets);
}

function shortHash(text) {
  let h = 0;
  for (let i = 0; i < text.length; i += 1) h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36).padStart(6, '0').slice(-6);
}

function safeFilePart(text) {
  return String(text || 'unknown').toLowerCase().replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'unknown';
}

function reportKey({ status = '', adapter = {}, provider = '', statusMessage = '', error = null }, secrets) {
  return [
    status,
    adapter.id || '',
    provider,
    error?.httpStatus ?? '',
    scrubText(String(statusMessage || error?.message || ''), secrets).replace(/\s+/g, ' ').slice(0, 200),
  ].join('|');
}

export class IssueReporter {
  /**
   * @param {object} options
   * @param {string} options.dir Directory reports are written to.
   * @param {string} [options.pluginVersion]
   * @param {object} [options.env] Environment facts for the report header.
   * @param {number} [options.maxFiles] Newest reports kept on disk.
   * @param {number} [options.mergeWindowMs] Repeated identical errors within this window update one report.
   * @param {() => number} [options.now]
   */
  constructor({
    dir,
    pluginVersion = '',
    env = {},
    maxFiles = DEFAULT_MAX_FILES,
    mergeWindowMs = DEFAULT_MERGE_WINDOW_MS,
    now = () => Date.now(),
  } = {}) {
    this.dir = dir || '';
    this.pluginVersion = pluginVersion;
    this.env = env;
    this.maxFiles = maxFiles;
    this.mergeWindowMs = mergeWindowMs;
    this.now = now;
    /** Map<dedupeKey, { fileName, path, info, secrets, firstAt, lastAt, count }> */
    this.recent = new Map();
  }

  /**
   * Record a failed fetch. Returns `{ fileName, path, generatedAt, occurrences }` or null.
   * Never throws: diagnostics must not break quota fetching.
   */
  record(info) {
    try {
      if (!this.dir || !info || !ISSUE_REPORT_STATUSES.has(info.status)) return null;
      const at = this.now();
      const secrets = Array.isArray(info.secrets) ? info.secrets.filter(Boolean) : [];
      const key = reportKey(info, secrets);
      const prev = this.recent.get(key);

      if (prev && at - prev.lastAt <= this.mergeWindowMs) {
        prev.count += 1;
        prev.lastAt = at;
        prev.info = info;
        prev.secrets = secrets;
        this.write(prev.path, buildIssueReport({
          ...prev.info,
          env: prev.info.env || this.env,
          pluginVersion: prev.info.pluginVersion || this.pluginVersion,
          occurrence: { count: prev.count, firstAt: prev.firstAt, lastAt: at },
        }), prev.secrets);
        return { fileName: prev.fileName, path: prev.path, generatedAt: prev.firstAt, occurrences: prev.count };
      }

      const stamp = fileStamp(at);
      const fileName = `${stamp}_${safeFilePart(info.adapter?.id)}_${safeFilePart(info.status)}_${shortHash(key)}.md`;
      const reportPath = path.join(this.dir, fileName);
      const entry = { fileName, path: reportPath, info, secrets, firstAt: at, lastAt: at, count: 1 };
      this.write(reportPath, buildIssueReport({
        ...info,
        env: info.env || this.env,
        pluginVersion: info.pluginVersion || this.pluginVersion,
        occurrence: { count: 1, firstAt: at, lastAt: at },
      }), secrets);
      this.recent.set(key, entry);
      this.prune();
      return { fileName, path: reportPath, generatedAt: at, occurrences: 1 };
    } catch {
      return null;
    }
  }

  write(file, markdown, secrets) {
    // Final safety net: scrub the complete document once more before it touches disk.
    const safe = scrubText(markdown, secrets);
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
    try {
      fs.writeFileSync(tmp, safe, 'utf8');
      fs.renameSync(tmp, file);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch {}
      throw err;
    }
  }

  /** Keep only the newest `maxFiles` reports. */
  prune() {
    const names = this.list().map((r) => r.fileName);
    for (const name of names.slice(this.maxFiles)) {
      try { fs.unlinkSync(path.join(this.dir, name)); } catch {}
    }
    for (const [key, entry] of this.recent) {
      if (!names.slice(0, this.maxFiles).includes(entry.fileName)) this.recent.delete(key);
    }
  }

  /** Newest first. */
  list() {
    try {
      return fs.readdirSync(this.dir, { withFileTypes: true })
        .filter((d) => d.isFile() && FILE_RE.test(d.name))
        .map((d) => {
          const full = path.join(this.dir, d.name);
          const stat = fs.statSync(full);
          return { fileName: d.name, path: full, generatedAt: stat.mtimeMs, size: stat.size };
        })
        .sort((a, b) => (a.fileName < b.fileName ? 1 : a.fileName > b.fileName ? -1 : 0));
    } catch {
      return [];
    }
  }

  /** Read one report by file name. Refuses anything that is not a plain `.md` name. */
  read(fileName) {
    const name = String(fileName || '');
    if (!READ_NAME_RE.test(name) || name.startsWith('.')) return null;
    const full = path.resolve(this.dir, name);
    if (path.dirname(full) !== path.resolve(this.dir)) return null;
    try {
      return fs.readFileSync(full, 'utf8');
    } catch {
      return null;
    }
  }

  clear() {
    let removed = 0;
    for (const report of this.list()) {
      try {
        fs.unlinkSync(report.path);
        removed += 1;
      } catch {}
    }
    this.recent.clear();
    return removed;
  }
}
