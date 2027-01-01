/**
 * Host plugin entry for dsh-quota-statusbar.
 *
 * Provides:
 *  1. Persistent live settings (`$DSH_HOME/storages/dsh-quota-statusbar/settings.json`)
 *  2. Multi-provider QuotaRegistryService (ZCode/BigModel verified + 11 extensible
 *     built-in providers + custom HTTP JSON adapters + ~/.dsh/quota-adapters/*.mjs
 *     drop-ins + programmatic `ctx.quotaStatusbar.registerAdapter`)
 *  3. Same-origin HTTP API at `/quota-statusbar/api/*` (works in both Desktop Electron
 *     `dsh-app://app` and Web browser deployments)
 *  4. Agent tool `quota_statusbar` sharing the exact same Host service methods
 */
import fs from 'node:fs';
import path from 'node:path';
import { ALLOWED_EXTRA_KEYS, PLUGIN_ID, SettingsStore } from './src/host/settings.js';
import { ZCodeCredentialReader } from './src/host/zcode-decrypt.js';
import { QuotaRegistryService } from './src/host/adapters/registry.js';
import { canonicalDshProviderId } from './src/host/adapters/dsh-dynamic.js';
import { SessionAnalyticsService } from './src/host/analytics.js';
import { IssueReporter, ISSUE_REPORT_DIR_NAME } from './src/host/issue-report.js';
import { AutoRedeemHistoryStore, AUTO_REDEEM_HISTORY_FILE } from './src/host/auto-redeem.js';
import { createLiveSpeedTracker, STALL_MS as LIVE_SPEED_STALL_MS } from './src/host/live-speed.js';
import { FxRateService } from './src/host/fx-rate.js';

export const name = PLUGIN_ID;

const API_PREFIX = '/quota-statusbar/api';
const MAX_BODY_BYTES = 64 * 1024;
const MAX_SPEED_WATCHERS = 16;
const CRED_REF_RE = /^[A-Z][A-Z0-9_]{2,95}$/;
const PLUGIN_VERSION = (() => {
  try {
    return String(JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version || '');
  } catch {
    return '';
  }
})();

/** Non-secret environment facts printed in the header of an issue report. */
function collectReportEnv(ctx) {
  let dshVersion = '';
  // The Desktop host exports DSH_CLIENT_VERSION to plugins; when it is absent, fall back to the
  // `@deepseek-ai/dsh` manifest next to the running executable (or $DSH_INSTALL_DIR).
  const clientVersion = String(process.env.DSH_CLIENT_VERSION || '').trim();
  if (/^\d+\.\d+\.\d+/.test(clientVersion)) dshVersion = clientVersion;
  const manifests = [];
  if (process.env.DSH_INSTALL_DIR) manifests.push(path.join(String(process.env.DSH_INSTALL_DIR), 'package.json'));
  for (const executable of [process.env.DSH_NODE_EXECUTABLE, process.execPath].filter(Boolean)) {
    const resources = path.join(path.dirname(String(executable)), 'resources', 'app.asar');
    manifests.push(path.join(resources, 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), path.join(resources, 'package.json'));
  }
  for (const manifestPath of manifests) {
    if (dshVersion) break;
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (typeof manifest?.name === 'string' && manifest.name.startsWith('@deepseek-ai/dsh') && typeof manifest.version === 'string') {
        dshVersion = manifest.version.trim();
      }
    } catch {}
  }
  if (!dshVersion) {
    for (const pick of [() => ctx?.app?.version, () => ctx?.pkg?.version, () => ctx?.version]) {
      try {
        const v = pick();
        if (typeof v === 'string' && v.trim()) {
          dshVersion = v.trim();
          break;
        }
      } catch {}
    }
  }
  return {
    dshVersion,
    nodeVersion: process.versions.node || '',
    electronVersion: process.versions.electron || '',
    platform: process.platform || '',
    arch: process.arch || '',
    dshProfile: String(process.env.DSH_PROFILE || ''),
  };
}

const DATA_AFFECTING_SETTINGS_KEYS = new Set([
  'autoFollowModel',
  'pinnedAdapterId',
  'proxyUrl',
  'proxyBypass',
  'zcodeCredentialsFallback',
  'localCliAutoDiscovery',
  'disabledAdapters',
  'providerOverrides',
  'customAdapters',
  'autoRedeem',
]);

function isDataAffectingPatch(patch) {
  if (!patch || typeof patch !== 'object') return false;
  return Object.keys(patch).some((k) => DATA_AFFECTING_SETTINGS_KEYS.has(k));
}

const AGENT_WRITABLE_SETTINGS_KEYS = new Set([
  'enabled',
  'chipPlacement',
  'quotaDisplayMode',
  'speedDisplayMode',
  'statusbarEnabled',
  'turnRateLineEnabled',
  'turnRateCompact',
  'replaceNativeStats',
  'hideExternalStatsConfig',
  'dockItems',
  'template',
  'autoFollowModel',
  'pinnedAdapterId',
  'refreshIntervalSec',
  'hoverRefreshEnabled',
  'pricing',
  'alerts',
  'disabledAdapters',
]);

function isAllowedOrigin(origin, requestHost) {
  if (!origin) return true;
  if (origin === 'dsh-app://app') return true;
  if (origin === 'null') return false;
  try {
    const u = new URL(origin);
    if (u.protocol === 'dsh-app:') return u.hostname === 'app';
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const isLoopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
    if (!isLoopback) return false;
    if (requestHost && u.host.toLowerCase() !== String(requestHost).toLowerCase()) return false;
    return true;
  } catch {
    return false;
  }
}

function checkSameOriginRequest(req, method) {
  const sfs = String(req.headers?.['sec-fetch-site'] || '').toLowerCase();
  if (sfs && sfs !== 'same-origin' && sfs !== 'none') {
    throw Object.assign(new Error('Cross-site request rejected'), { statusCode: 403 });
  }
  const origin = req.headers?.origin;
  if (origin && !isAllowedOrigin(String(origin), req.headers?.host)) {
    throw Object.assign(new Error('Disallowed Origin header'), { statusCode: 403 });
  }
  if (method === 'POST' || method === 'PUT' || method === 'DELETE') {
    const ct = String(req.headers?.['content-type'] || '').toLowerCase();
    // Require application/json on mutating routes to guarantee CORS preflight against simple CSRF POSTs
    if (!ct.includes('application/json')) {
      throw Object.assign(new Error('Content-Type must be application/json'), { statusCode: 415 });
    }
  }
}

function formatNeutralTimestamp(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(ms);
  const p = (n) => (n < 10 ? `0${n}` : String(n));
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * Delegate request admission to the DSH host.
 *
 * Every route of this plugin declares `auth: 'required'`, so DSH authenticates the request before
 * calling the handler and passes the admitted Peer as the handler's third argument. When a request
 * reaches the handler without that Peer, it is admitted here explicitly through
 * `connection.admit(request)`, which applies the Host/Origin checks and the registered credential
 * verifiers and answers with either the Peer or a rejection status.
 *
 * @returns 0 when the host admitted the request, otherwise the HTTP status to answer with.
 */
function admitByHost(ctx, req) {
  let connection;
  try {
    connection = typeof ctx?.get === 'function' ? ctx.get('connection') : undefined;
  } catch {
    connection = undefined;
  }
  // No admission service means nothing can vouch for the request: fail closed.
  if (!connection || typeof connection.admit !== 'function') return 401;
  try {
    const admission = connection.admit({
      headers: req.headers,
      method: req.method,
      url: req.url,
      socket: req.socket,
    });
    return admission && admission.rejection ? admission.rejection : 0;
  } catch {
    return 403;
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        try { req.pause?.(); req.destroy?.(); } catch {}
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (chunks.length === 0) { resolve({}); return; }
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) { resolve({}); return; }
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('JSON request body must be an object'), { statusCode: 400 }));
          return;
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('Invalid JSON request body'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function toLosslessJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function sendJson(res, statusCode, payload) {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function formatSnapshotText(res) {
  const snap = res?.snapshot;
  if (!snap) return 'No quota snapshot available.';
  const lines = [];
  // The tier is only appended when the plan title does not already spell it out.
  const tierTag = snap.plan?.tierLabel && !String(snap.plan?.productName || '').includes(snap.plan.tierLabel)
    ? ` [${snap.plan.tierLabel}]`
    : '';
  const planHead = snap.plan?.productName
    ? `${snap.plan.productName}${tierTag}${snap.plan.version ? ` · ${snap.plan.version}` : ''}${snap.plan.validEnd ? ` · valid until ${snap.plan.validEnd}` : ''}`
    : `${snap.adapterName}${tierTag}`;
  lines.push(`[${snap.adapterId}] ${planHead} (${snap.status})`);
  if (snap.activeModel || snap.activeProvider) {
    lines.push(`Active model: ${snap.activeModel || '—'} (provider: ${snap.activeProvider || '—'})`);
  }
  for (const w of snap.windows || []) {
    const counts = w.used != null && w.total != null ? ` (${w.used}/${w.total} ${w.unit || ''})`.trimEnd() : '';
    const reset = w.resetsAt ? ` · reset ${typeof w.resetsAt === 'number' ? formatNeutralTimestamp(w.resetsAt) : w.resetsAt}` : '';
    lines.push(`- ${w.label}: used ${w.usedPercent}% / remaining ${w.remainingPercent}%${counts}${reset}`);
  }
  if (snap.balance) {
    const parts = Array.isArray(snap.balance.parts) && snap.balance.parts.length
      ? ` (${snap.balance.parts.map((p) => `${p.label} ${p.amount}`).join(', ')})`
      : '';
    lines.push(`- Balance: ${snap.balance.amount} ${snap.balance.currency}${parts}`);
  }
  if (snap.resetCards) {
    const rc = snap.resetCards;
    const expStr = rc.nextExpireAt ? ` · earliest expiry ${formatNeutralTimestamp(rc.nextExpireAt)}` : '';
    const recentExp = rc.available === 0 && rc.recentExpiredCount > 0 ? ` (${rc.recentExpiredCount} expired in last 7d)` : '';
    lines.push(`- Reset cards: ${rc.available} available (5h=${rc.fiveHourAvailable}, weekly=${rc.weeklyAvailable})${expStr}${recentExp}`);
  }
  if (snap.telemetry) {
    const t = snap.telemetry;
    lines.push(`- Protocol: ${t.protocolLabel || t.protocol}${t.baseHost ? ` (${t.baseHost})` : ''}`);
    lines.push(`- Local DSH telemetry: today=${t.todayTokens} tokens (${t.todayRequests} reqs), avg=${t.avgTps ?? '—'} tok/s, cacheHit=${t.cacheHitPercent ?? '—'}%`);
  }
  if (snap.status !== 'ok' && snap.statusMessage) {
    lines.push(`Detail: ${snap.statusMessage}`);
  }
  if (snap.issueReport?.path) {
    lines.push(`Issue report (redacted, copy-paste ready): ${snap.issueReport.path}`);
  }
  if (snap.source && snap.source !== 'none') {
    lines.push(`Source: ${snap.source}`);
  }
  return lines.join('\n');
}

export function apply(ctx, config = {}) {
  const logger = ctx.logger;

  const settingsStore = new SettingsStore({
    initialConfig: config,
    logger,
  });

  const zcodeReader = new ZCodeCredentialReader({ env: process.env });
  const fxRateService = new FxRateService();

  const getDefaultModel = () => {
    try {
      const svc = ctx.get?.('agentDefaultModel');
      if (svc && typeof svc.currentSelection === 'function') {
        const sel = svc.currentSelection();
        if (sel && (sel.provider || sel.model)) {
          const out = {
            provider: String(sel.provider || ''),
            model: String(sel.model || ''),
          };
          if (sel.reasoningEffort) out.reasoningEffort = String(sel.reasoningEffort);
          return out;
        }
      }
    } catch {}
    return null;
  };

  const listLlmProviders = () => {
    try {
      const llm = ctx.get?.('llm');
      if (llm && typeof llm.listProviders === 'function') {
        return llm.listProviders().map((p) => ({ id: p.id, name: p.name }));
      }
    } catch {}
    return [];
  };

  /**
   * Read every Third-Party Provider & Custom Model API configured in DSH
   * ("Settings → Models → Add model provider") directly from `llm-pi-ai` settings
   * merged with `ctx.llm.listConfigurableProviders()`. Zero secrets are read here.
   */
  const listDshConfiguredProviders = () => {
    const configurableById = new Map();
    try {
      const llm = ctx.get?.('llm');
      if (llm && typeof llm.listConfigurableProviders === 'function') {
        for (const item of llm.listConfigurableProviders() || []) {
          if (item && item.provider) configurableById.set(item.provider, item);
        }
      }
    } catch {}

    let piProviders = null;
    try {
      const settingsSvc = ctx.get?.('settings');
      if (settingsSvc && typeof settingsSvc.describe === 'function') {
        const descriptors = settingsSvc.describe() || [];
        const piDesc = descriptors.find((d) => d && d.ns === 'llm-pi-ai');
        if (piDesc && piDesc.value && typeof piDesc.value === 'object' && piDesc.value.providers && typeof piDesc.value.providers === 'object') {
          piProviders = piDesc.value.providers;
        }
      }
    } catch {}

    const out = [];
    if (piProviders) {
      for (const [provider, raw] of Object.entries(piProviders)) {
        if (!raw || typeof raw !== 'object') continue;
        const meta = configurableById.get(provider);
        out.push({
          provider,
          displayName: (typeof raw.displayName === 'string' && raw.displayName.trim()) || meta?.displayName || provider,
          api: typeof raw.api === 'string' ? raw.api : '',
          baseURL: (typeof raw.baseURL === 'string' && raw.baseURL.trim()) || '',
          defaultBaseURL: meta?.defaultBaseURL || '',
          apiKeyEnv: typeof raw.apiKeyEnv === 'string' ? raw.apiKeyEnv.trim() : '',
          nativeAuth: meta?.nativeAuth || null,
          modelCount: Array.isArray(raw.models) ? raw.models.length : 0,
        });
      }
    }
    return out;
  };

  const getDshProviderProfile = (providerId) => {
    if (!providerId) return null;
    const rawId = String(providerId).trim();
    const canonical = canonicalDshProviderId(rawId);
    const configured = listDshConfiguredProviders();
    const exact = configured.find((p) => p.provider === rawId)
      || configured.find((p) => p.provider === canonical);
    if (exact) return exact;

    // Also inspect DSH's configurable-provider directory for built-in catalog defaults
    try {
      const llm = ctx.get?.('llm');
      if (llm && typeof llm.listConfigurableProviders === 'function') {
        const hit = (llm.listConfigurableProviders() || []).find(
          (item) => item && (item.provider === rawId || item.provider === canonical),
        );
        if (hit) {
          return {
            provider: hit.provider,
            settingsNs: hit.settingsNs || '',
            displayName: hit.displayName || hit.provider,
            api: '',
            baseURL: '',
            defaultBaseURL: hit.defaultBaseURL || '',
            apiKeyEnv: hit.nativeAuth?.env?.[0] || '',
            nativeAuth: hit.nativeAuth || null,
            modelCount: 0,
          };
        }
      }
    } catch {}
    return null;
  };

  const resolveCredential = async (ref) => {
    const creds = ctx.get?.('credentials');
    if (creds && typeof creds.resolve === 'function') {
      try {
        return await creds.resolve(ref);
      } catch {}
    }
    return undefined;
  };

  const describeCredential = async (ref) => {
    const creds = ctx.get?.('credentials');
    if (creds && typeof creds.describe === 'function') {
      try {
        return await creds.describe(ref);
      } catch {}
    }
    return { configured: false };
  };

  const getDeepSeekAccountBalance = async () => {
    const svc = ctx.get?.('deepseekAccount');
    if (!svc || typeof svc.getBalance !== 'function') {
      return { available: false, reason: 'service_unavailable' };
    }
    try {
      const version = String(
        ctx.get?.('appBoot')?.version
        || ctx.get?.('harnessDevContext')?.version
        || process.env.DSH_VERSION
        || '0.0.0',
      );
      let locale = 'zh-CN';
      try {
        locale = String(Intl.DateTimeFormat().resolvedOptions().locale || 'zh-CN');
      } catch {}
      const timezoneOffsetSeconds = -new Date().getTimezoneOffset() * 60;
      const balance = await svc.getBalance({ version, locale, timezoneOffsetSeconds });
      if (balance === null || balance === undefined) {
        return { available: false, reason: 'signed_out' };
      }
      if (balance.status !== 'ready') {
        return { available: false, reason: 'failed' };
      }
      return {
        available: true,
        wallets: Array.isArray(balance.value) ? balance.value : [],
        bonusWallets: Array.isArray(balance.bonusWallets) ? balance.bonusWallets : [],
      };
    } catch (err) {
      return { available: false, reason: String(err?.code || err?.message || 'error').slice(0, 80) };
    }
  };

  const analytics = new SessionAnalyticsService({
    env: process.env,
    logger,
  });

  // A redacted, copy-paste-ready issue report is written here whenever a quota fetch fails
  const issueReporter = new IssueReporter({
    dir: path.join(settingsStore.dataDir, ISSUE_REPORT_DIR_NAME),
    pluginVersion: PLUGIN_VERSION,
    env: collectReportEnv(ctx),
  });

  const autoRedeemHistory = new AutoRedeemHistoryStore({
    filePath: path.join(settingsStore.dataDir, AUTO_REDEEM_HISTORY_FILE),
    logger,
  });

  const registry = new QuotaRegistryService({
    settingsStore,
    zcodeReader,
    issueReporter,
    autoRedeemHistory,
    resolveCredential,
    describeCredential,
    getDeepSeekAccountBalance,
    getDshProviderProfile,
    listDshConfiguredProviders,
    getProviderTelemetry: (providerId) => analytics.getProviderTelemetry(providerId),
    getDefaultModel,
    listLlmProviders,
    logger,
  });

  // Load any user drop-in adapters in ~/.dsh/quota-adapters/ on startup
  void registry.reloadDropinAdapters().catch((err) => {
    logger?.warn?.('dsh-quota-statusbar: initial drop-in load failed: %s', err?.message || err);
  });

  // Auto-invalidate quota cache immediately when the user adds/edits providers or saves keys in DSH Settings → Models
  if (typeof ctx.on === 'function') {
    for (const evt of ['llm/adapters-updated', 'credentials/reference-updated', 'credentials/record-updated']) {
      try {
        ctx.on(evt, () => { registry.invalidateCache(); });
      } catch {}
    }
  }

  /* -------------------------------------------------------------------------
   * Live generation speed.
   *
   * Token counts for a model step only exist once the step finishes, so a speed
   * derived from finished steps never moves while the model is generating. The
   * host publishes `agent/assistant-stream` frames while an attempt is in
   * flight (one per streamed chunk, each with a host timestamp); folding them
   * into a 2-second sliding window yields an instantaneous estimate. It is
   * pushed to the UI over SSE (plain JSON when `stream` is absent).
   * ------------------------------------------------------------------------- */
  const liveSpeed = createLiveSpeedTracker();
  /** SSE subscribers: { sessionId, write(key, payload), last, timer } */
  const speedWatchers = new Set();
  /** Sessions whose finished attempt still awaits a committed token count. */
  const pendingCalibration = new Map();
  let stepUsageReader = null;

  const listenGlobally = (event, listener) => {
    for (const args of [[event, listener, { global: true }], [event, listener]]) {
      try {
        const off = ctx.on(...args);
        return typeof off === 'function' ? off : () => {};
      } catch {}
    }
    return () => {};
  };

  // The exact token count of each finished step arrives as a committed event. Read it
  // through the session-projection registry (driven by committed events) rather than
  // by subscribing to the raw event stream.
  ctx.inject(['sessionProjections'], async (projectionCtx) => {
    try {
      const handle = await projectionCtx.sessionProjections.register({
        key: 'quotaStatusbar.stepUsage',
        stateVersion: 1,
        stateSchema: { parse: (value) => value },
        init: () => ({ seq: -1, turn: null, step: null, outputTokens: null }),
        apply: (state, event) => {
          if (!event || event.type !== 'assistant/message') return state;
          const data = event.data || {};
          const tokens = data.usage && typeof data.usage.outputTokens === 'number' ? data.usage.outputTokens : null;
          return { seq: event.seq ?? -1, turn: data.turn ?? null, step: data.step ?? null, outputTokens: tokens };
        },
      });
      stepUsageReader = (session) => handle.stateOf(session);
    } catch (err) {
      logger?.warn?.('dsh-quota-statusbar: live speed calibration unavailable: %s', err?.message || err);
    }
  });

  const resolveCalibration = (sessionId) => {
    if (!stepUsageReader || !pendingCalibration.has(sessionId)) return;
    try {
      const latest = stepUsageReader(pendingCalibration.get(sessionId));
      if (latest) liveSpeed.settle(sessionId, latest);
    } catch {}
    if (!liveSpeed.pendingOf(sessionId)) pendingCalibration.delete(sessionId);
  };

  const speedSnapshot = (sessionId) => ({
    ok: true,
    sessionId,
    ...liveSpeed.read(sessionId),
  });

  const offStreamListener = listenGlobally('agent/assistant-stream', ({ agent, frame } = {}) => {
    const session = agent?.session;
    const sessionId = session?.id;
    if (!sessionId || !frame || typeof frame !== 'object') return;
    liveSpeed.onFrame(sessionId, frame);
    if (frame.type === 'start') pendingCalibration.delete(sessionId);
    if (frame.type === 'end' && frame.outcome && frame.outcome.kind === 'committed') {
      pendingCalibration.set(sessionId, session);
      resolveCalibration(sessionId);
    }
  });
  const offDisposeListener = listenGlobally('agent/disposed', ({ agent } = {}) => {
    const sessionId = agent?.session?.id;
    if (!sessionId) return;
    liveSpeed.forget(sessionId);
    pendingCalibration.delete(sessionId);
  });

  // Shared Host operations (called by both HTTP UI routes and the Agent tool)
  const service = {
    registerAdapter: (adapter) => registry.registerAdapter(adapter),
    reloadDropinAdapters: () => registry.reloadDropinAdapters(),
    listIssueReports: () => ({
      dir: issueReporter.dir,
      enabled: settingsStore.get().issueReportEnabled !== false,
      reports: issueReporter.list(),
    }),
    readIssueReport(name) {
      const content = issueReporter.read(name);
      if (content == null) {
        throw Object.assign(new Error('Issue report not found'), { statusCode: 404 });
      }
      return { fileName: path.basename(String(name || '')), path: path.join(issueReporter.dir, path.basename(String(name || ''))), content };
    },
    clearIssueReports: () => ({ removed: issueReporter.clear() }),
    listAutoRedeemHistory: () => ({ history: autoRedeemHistory.list() }),
    clearAutoRedeemHistory: () => autoRedeemHistory.clear(),
    getSettings: () => settingsStore.get(),
    async updateSettings(patch, opts = {}) {
      const safePatch = patch && typeof patch === 'object' && !Array.isArray(patch) ? { ...patch } : {};
      if (safePatch.autoRedeem && typeof safePatch.autoRedeem === 'object' && !Array.isArray(safePatch.autoRedeem)) {
        const prevRule = settingsStore.get().autoRedeem || { enabled: false, confirmedAt: 0 };
        const incoming = { ...safePatch.autoRedeem };
        delete incoming.confirmedAt;
        const wantEnabled = typeof incoming.enabled === 'boolean' ? incoming.enabled : Boolean(prevRule.enabled);
        const uiConfirmed = opts.autoRedeemConfirmed === true;
        if (wantEnabled && !prevRule.enabled && !uiConfirmed) {
          throw Object.assign(new Error('Enabling auto-redeem requires explicit secondary confirmation'), { statusCode: 400 });
        }
        if (wantEnabled) {
          incoming.confirmedAt = uiConfirmed ? Date.now() : (prevRule.confirmedAt || Date.now());
        } else {
          incoming.confirmedAt = 0;
        }
        safePatch.autoRedeem = incoming;
      }
      const next = await settingsStore.update(safePatch);
      if (isDataAffectingPatch(safePatch)) {
        registry.invalidateCache();
      }
      return next;
    },
    async resetSettings() {
      const next = await settingsStore.reset();
      registry.invalidateCache();
      return next;
    },
    async getQuota(opts = {}) {
      const res = await registry.getQuota(opts);
      return {
        ...res,
        settings: settingsStore.get(),
      };
    },
    async listAdapters() {
      return {
        ...(await registry.listAdapters()),
        defaultModel: getDefaultModel(),
        settings: settingsStore.get(),
      };
    },
    async testAdapter({ adapterId, provider = '', model = '' }) {
      if (!adapterId || typeof adapterId !== 'string') {
        throw Object.assign(new Error('adapterId is required'), { statusCode: 400 });
      }
      return registry.getQuota({ adapterId, provider, model, reason: 'manual' });
    },
    async redeemResetCard(params = {}) {
      return registry.redeemResetCard(params);
    },
    async getDockSummary(opts = {}) {
      return analytics.getDockSummary(opts);
    },
    async getAnalytics(opts = {}) {
      return analytics.getAnalytics(opts);
    },
    async getFxRate({ fresh = false } = {}) {
      return fxRateService.getUsdCny({ fresh });
    },
    async getOverview({ fresh = false } = {}) {
      const listed = await registry.listAdapters();
      const allConfigured = (listed.adapters || [])
        .filter((a) => a && a.enabled && a.hasCredential);
      const configured = allConfigured.slice(0, 12);
      const reason = fresh ? 'manual' : 'poll';
      const settled = await Promise.allSettled(
        configured.map((a) => registry.getQuota({ adapterId: a.id, reason })),
      );
      const items = settled.map((res, idx) => {
        const meta = configured[idx];
        if (res.status === 'fulfilled' && res.value?.snapshot) {
          return res.value.snapshot;
        }
        return {
          adapterId: meta.id,
          adapterName: meta.name || meta.id,
          shortName: meta.shortName || meta.name || meta.id,
          status: 'network_error',
          statusMessage: res.status === 'rejected' ? (res.reason?.message || 'Failed to load') : 'Unavailable',
          windows: [],
          fetchedAt: Date.now(),
        };
      });
      return {
        items,
        totalConfigured: allConfigured.length,
        truncated: allConfigured.length > configured.length,
        fetchedAt: Date.now(),
      };
    },
    async setCredential({ ref, value, remove = false }) {
      if (typeof ref !== 'string' || !CRED_REF_RE.test(ref.trim())) {
        throw Object.assign(new Error('Invalid credential ref name (expected UPPER_SNAKE_CASE, 3-96 chars)'), { statusCode: 400 });
      }
      const cleanRef = ref.trim();
      // Security boundary: plugin credential writes are strictly scoped to QUOTA_* refs,
      // preventing accidental modification of DSH's own model-provider credentials (managed in Settings → Models).
      if (!cleanRef.startsWith('QUOTA_')) {
        throw Object.assign(new Error('Credential ref must start with QUOTA_ (manage DSH provider keys in Settings → Models)'), { statusCode: 403 });
      }
      const creds = ctx.get?.('credentials');
      if (!creds) {
        throw Object.assign(new Error('DSH credentials service is unavailable in this profile'), { statusCode: 503 });
      }
      if (remove || value === '' || value === null || value === undefined) {
        await creds.unset(cleanRef);
      } else {
        const secret = String(value).trim();
        if (!secret) await creds.unset(cleanRef);
        else await creds.set(cleanRef, secret);
      }
      registry.invalidateCache();
      const info = await describeCredential(cleanRef);
      return { ref: cleanRef, configured: Boolean(info?.configured), preview: info?.preview || '' };
    },
  };

  // Clean up caches, event listeners, and SSE timers when plugin unloads
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      try { offStreamListener(); } catch {}
      try { offDisposeListener(); } catch {}
      for (const watcher of [...speedWatchers]) {
        if (watcher.timer !== null) clearInterval(watcher.timer);
        watcher.timer = null;
      }
      speedWatchers.clear();
      pendingCalibration.clear();
      registry.cache.clear();
      registry.inflight.clear();
      analytics.fileCache.clear();
      settingsStore.listeners.clear();
    }, 'dsh-quota-statusbar: cleanup');
  }

  // Expose programmatic extension surface `ctx.quotaStatusbar` for other DSH plugins
  try {
    if (typeof ctx.provide === 'function') {
      ctx.provide('quotaStatusbar');
      ctx.effect(() => {
        if (typeof ctx.set === 'function') ctx.set('quotaStatusbar', service);
        else ctx.quotaStatusbar = service;
        return () => {
          if (typeof ctx.set === 'function') {
            try { ctx.set('quotaStatusbar', undefined); } catch {}
          }
        };
      }, 'dsh-quota-statusbar: service');
    }
  } catch (err) {
    logger?.debug?.('dsh-quota-statusbar: optional service provide skipped: %s', err?.message || err);
  }

  // Register HTTP routes on the DSH webServer. Each route declares `auth: 'required'`, so the host
  // authenticates a request before the handler runs and passes the admitted Peer; a request that
  // arrives without one is admitted explicitly by the host or refused (see admitByHost).
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      auth: 'required',
      async handler(req, res, peer) {
        try {
          if (!peer) {
            const rejection = admitByHost(webCtx, req);
            if (rejection) {
              sendJson(res, rejection, { ok: false, error: 'unauthorized', statusMessage: 'DSH did not admit this request' });
              return;
            }
          }
          const parsed = new URL(req.url || '/', 'http://127.0.0.1');
          const subPath = parsed.pathname.startsWith(API_PREFIX)
            ? parsed.pathname.slice(API_PREFIX.length) || '/'
            : parsed.pathname;
          const method = String(req.method || 'GET').toUpperCase();
          checkSameOriginRequest(req, method);

          if (method === 'GET' && subPath === '/live-speed') {
            const sessionId = parsed.searchParams.get('sessionId') || '';
            if (parsed.searchParams.get('stream') !== '1') {
              resolveCalibration(sessionId);
              sendJson(res, 200, speedSnapshot(sessionId));
              return;
            }
            if (!sessionId) {
              sendJson(res, 400, { ok: false, error: 'sessionId is required' });
              return;
            }
            if (speedWatchers.size >= MAX_SPEED_WATCHERS) {
              sendJson(res, 429, { ok: false, error: 'Too many live-speed streams open' });
              return;
            }
            // Server-sent events: one push whenever the estimate changes, at most 4× per second.
            res.writeHead(200, {
              'content-type': 'text/event-stream; charset=utf-8',
              'cache-control': 'no-cache, no-transform',
              connection: 'keep-alive',
              'x-accel-buffering': 'no',
            });
            const watcher = { sessionId, last: '', timer: null };
            const cleanup = () => {
              if (watcher.timer !== null) clearInterval(watcher.timer);
              watcher.timer = null;
              speedWatchers.delete(watcher);
            };
            const push = (force) => {
              if (res.writableEnded || res.destroyed) { cleanup(); return; }
              const snap = speedSnapshot(sessionId);
              const key = JSON.stringify([snap.live, snap.tps === null ? null : Math.round(snap.tps), snap.phase, snap.stalled]);
              if (!force && key === watcher.last) return;
              watcher.last = key;
              try {
                res.write(`data: ${JSON.stringify(snap)}\n\n`);
              } catch {
                cleanup();
              }
            };
            push(true);
            watcher.timer = setInterval(() => {
              resolveCalibration(sessionId);
              push(false);
            }, 250);
            speedWatchers.add(watcher);
            req.once('close', cleanup);
            req.once('aborted', cleanup);
            res.once('close', cleanup);
            res.once('error', cleanup);
            return;
          }

          if (method === 'GET' && subPath === '/quota') {
            const provider = parsed.searchParams.get('provider') || '';
            const model = parsed.searchParams.get('model') || '';
            const adapterId = parsed.searchParams.get('adapter') || '';
            const reasonRaw = parsed.searchParams.get('reason') || 'poll';
            const reason = reasonRaw === 'manual' || reasonRaw === 'hover' ? reasonRaw : 'poll';
            const data = await service.getQuota({ provider, model, adapterId, reason });
            sendJson(res, 200, { ok: true, ...data });
            return;
          }

          if (method === 'GET' && subPath === '/dock-summary') {
            const sessionId = parsed.searchParams.get('sessionId') || '';
            const cwd = parsed.searchParams.get('cwd') || '';
            const fresh = parsed.searchParams.get('fresh') === '1';
            const data = await service.getDockSummary({ sessionId, cwd, fresh });
            sendJson(res, 200, { ok: true, ...data });
            return;
          }

          if (method === 'GET' && subPath === '/analytics') {
            const scope = parsed.searchParams.get('scope') || 'all';
            const range = parsed.searchParams.get('range') || 'month';
            const sessionId = parsed.searchParams.get('sessionId') || '';
            const cwd = parsed.searchParams.get('cwd') || '';
            const month = parsed.searchParams.get('month') || '';
            const modelsParam = parsed.searchParams.get('models') || '';
            const models = modelsParam ? modelsParam.split(',').map((s) => s.trim()).filter(Boolean) : [];
            const sinceMsRaw = Number(parsed.searchParams.get('sinceMs') || 0);
            const sinceMs = Number.isFinite(sinceMsRaw) && sinceMsRaw > 0 ? sinceMsRaw : 0;
            const data = await service.getAnalytics({ scope, range, sessionId, cwd, month, models, sinceMs });
            sendJson(res, 200, { ok: true, ...data });
            return;
          }

          if (method === 'GET' && subPath === '/adapters') {
            const data = await service.listAdapters();
            sendJson(res, 200, { ok: true, ...data });
            return;
          }

          if (method === 'GET' && subPath === '/overview') {
            const fresh = parsed.searchParams.get('fresh') === '1';
            const data = await service.getOverview({ fresh });
            sendJson(res, 200, { ok: true, ...data });
            return;
          }

          if (method === 'GET' && subPath === '/fx-rate') {
            const fresh = parsed.searchParams.get('fresh') === '1';
            try {
              const data = await service.getFxRate({ fresh });
              sendJson(res, 200, { ok: true, ...data });
            } catch (err) {
              sendJson(res, Number(err?.statusCode) || 502, { ok: false, error: err?.message || 'Failed to fetch FX rate' });
            }
            return;
          }

          if (method === 'POST' && subPath === '/adapters/test') {
            const body = await readJsonBody(req);
            const data = await service.testAdapter({
              adapterId: body.adapterId,
              provider: body.provider || '',
              model: body.model || '',
            });
            sendJson(res, 200, { ok: true, ...data });
            return;
          }

          if (method === 'POST' && subPath === '/adapters/reload') {
            const reloadRes = await service.reloadDropinAdapters();
            const list = await service.listAdapters();
            sendJson(res, 200, { ok: true, reload: reloadRes, ...list });
            return;
          }

          if (method === 'GET' && subPath === '/issue-reports') {
            sendJson(res, 200, { ok: true, ...service.listIssueReports() });
            return;
          }

          if (method === 'GET' && subPath === '/issue-report') {
            sendJson(res, 200, { ok: true, ...service.readIssueReport(parsed.searchParams.get('name') || '') });
            return;
          }

          if (method === 'POST' && subPath === '/issue-reports/clear') {
            sendJson(res, 200, { ok: true, ...service.clearIssueReports() });
            return;
          }

          if (method === 'GET' && subPath === '/settings') {
            sendJson(res, 200, { ok: true, settings: service.getSettings(), defaultModel: getDefaultModel(), extraKeys: [...ALLOWED_EXTRA_KEYS] });
            return;
          }

          if (method === 'POST' && subPath === '/reset-cards/redeem') {
            const body = await readJsonBody(req);
            const result = await service.redeemResetCard({
              adapterId: typeof body.adapterId === 'string' ? body.adapterId : '',
              provider: typeof body.provider === 'string' ? body.provider : '',
              model: typeof body.model === 'string' ? body.model : '',
              cardId: typeof body.cardId === 'string' ? body.cardId : '',
              resetType: typeof body.resetType === 'string' ? body.resetType : '',
              grantType: typeof body.grantType === 'string' ? body.grantType : '',
              requestId: typeof body.requestId === 'string' ? body.requestId : '',
              confirmed: body.confirmed === true,
            });
            sendJson(res, 200, { ok: true, ...result });
            return;
          }

          if (method === 'GET' && subPath === '/reset-cards/auto-history') {
            sendJson(res, 200, { ok: true, ...service.listAutoRedeemHistory() });
            return;
          }

          if (method === 'POST' && subPath === '/reset-cards/auto-history/clear') {
            sendJson(res, 200, { ok: true, ...(await service.clearAutoRedeemHistory()) });
            return;
          }

          if (method === 'POST' && subPath === '/settings') {
            const body = await readJsonBody(req);
            const patch = body && body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings)
              ? body.settings
              : body;
            const autoRedeemConfirmed = body?.autoRedeemConfirmed === true;
            const settings = await service.updateSettings(patch, { autoRedeemConfirmed });
            sendJson(res, 200, { ok: true, settings });
            return;
          }

          if (method === 'POST' && subPath === '/settings/reset') {
            const settings = await service.resetSettings();
            sendJson(res, 200, { ok: true, settings });
            return;
          }

          if (method === 'POST' && subPath === '/credentials') {
            const body = await readJsonBody(req);
            const result = await service.setCredential({
              ref: body.ref,
              value: body.value,
              remove: Boolean(body.remove),
            });
            sendJson(res, 200, { ok: true, ...result });
            return;
          }

          sendJson(res, 404, { ok: false, error: `Unknown endpoint: ${method} ${subPath}` });
        } catch (err) {
          const code = Number(err?.statusCode) || 500;
          sendJson(res, code, { ok: false, error: code >= 500 ? 'Internal server error' : (err?.message || 'Request failed') });
        }
      },
    }), 'dsh-quota-statusbar: http-api');
  });

  // Register unified Agent tool (One operation, two callers)
  ctx.inject(['tools'], (toolCtx) => {
    toolCtx.effect(() => toolCtx.tools.register({
      name: 'quota_statusbar',
      description: 'Inspect or refresh live AI plan quota / remaining allowance (ZCode/BigModel, DeepSeek, OpenRouter, SiliconFlow, OpenCode, StepFun, Ollama Cloud, Codex, Claude, MiniMax, Kimi, Copilot, Gemini, Grok, all 42 DSH providers & custom relays), query session speed/token/tool analytics, list registered adapters, read/update display settings, or list/read the redacted issue reports written when a quota fetch fails.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: {
            type: 'string',
            enum: ['get_quota', 'refresh', 'list_adapters', 'reload_adapters', 'get_settings', 'update_settings', 'get_analytics', 'list_issue_reports', 'read_issue_report'],
            description: 'Operation to run.',
          },
          provider: { type: 'string', description: 'Optional provider id for model-based routing (defaults to active default model).' },
          model: { type: 'string', description: 'Optional model id for model-based routing.' },
          adapterId: { type: 'string', description: 'Optional explicit adapter id (e.g. zcode-bigmodel, deepseek, openrouter, codex, claude, minimax, kimi, copilot).' },
          name: { type: 'string', description: 'Issue report file name for action=read_issue_report (defaults to the newest report).' },
          scope: { type: 'string', enum: ['recent', 'session', 'project', 'all'], description: 'Analytics scope for action=get_analytics.' },
          range: { type: 'string', enum: ['recent', 'today', '7d', 'month', 'all'], description: 'Analytics time range for action=get_analytics.' },
          patch: { type: 'object', description: 'Display settings fields to update when action=update_settings (security-sensitive endpoint/adapter/discovery fields are restricted to UI).' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok', 'summary'],
          properties: {
            ok: { type: 'boolean' },
            summary: { type: 'string' },
            data: { description: 'Structured JSON result.' },
          },
        },
        render(_args, value) {
          return [{ type: 'text', text: value.summary }];
        },
      },
      async execute(args, exec) {
        const action = args.action;
        if (action === 'get_quota' || action === 'refresh') {
          const res = await service.getQuota({
            provider: args.provider || '',
            model: args.model || '',
            adapterId: args.adapterId || '',
            reason: action === 'refresh' ? 'manual' : 'poll',
            signal: exec?.signal,
          });
          return { ok: true, summary: formatSnapshotText(res), data: toLosslessJson(res) };
        }
        if (action === 'list_adapters') {
          const data = await service.listAdapters();
          const lines = data.adapters.map((a) =>
            `- ${a.id} (${a.name}) [${a.tier}] enabled=${a.enabled} source=${a.detectedSource || 'unconfigured'}`
          );
          return {
            ok: true,
            summary: `Registered adapters (${data.adapters.length}):\n${lines.join('\n')}`,
            data: toLosslessJson(data),
          };
        }
        if (action === 'reload_adapters') {
          const reload = await service.reloadDropinAdapters();
          return {
            ok: true,
            summary: `Reloaded drop-in adapters from ${reload.dir}: loaded=${reload.loaded.length}, errors=${reload.errors.length}`,
            data: toLosslessJson(reload),
          };
        }
        if (action === 'get_settings') {
          const settings = service.getSettings();
          return { ok: true, summary: JSON.stringify(settings, null, 2), data: toLosslessJson(settings) };
        }
        if (action === 'update_settings') {
          const rawPatch = args.patch && typeof args.patch === 'object' && !Array.isArray(args.patch) ? args.patch : {};
          const rejected = Object.keys(rawPatch).filter((k) => !AGENT_WRITABLE_SETTINGS_KEYS.has(k));
          if (rejected.length > 0) {
            return {
              ok: false,
              summary: `Security policy: Agent tool may only update display settings; blocked keys: ${rejected.join(', ')}. Configure endpoints/discovery in Settings UI.`,
            };
          }
          const settings = await service.updateSettings(rawPatch);
          return { ok: true, summary: 'Updated dsh-quota-statusbar settings.', data: toLosslessJson(settings) };
        }
        if (action === 'list_issue_reports') {
          const data = await service.listIssueReports();
          const lines = data.reports.map((r) => `- ${r.fileName} → ${r.path}`);
          return {
            ok: true,
            summary: `Issue reports (${data.reports.length})${data.enabled ? '' : ' [reporting disabled]'} in ${data.dir}${lines.length ? `\n${lines.join('\n')}` : ''}`,
            data: toLosslessJson(data),
          };
        }
        if (action === 'read_issue_report') {
          const listing = await service.listIssueReports();
          const name = String(args.name || (listing.reports[0] && listing.reports[0].fileName) || '');
          if (!name) return { ok: false, summary: 'No issue report has been written yet.' };
          const data = await service.readIssueReport(name);
          return { ok: true, summary: data.content, data: toLosslessJson(data) };
        }
        if (action === 'get_analytics') {
          const sessionId = exec?.agent?.session?.id ? String(exec.agent.session.id) : '';
          const cwd = exec?.agent?.session?.cwd ? String(exec.agent.session.cwd) : '';
          const data = await service.getAnalytics({
            scope: args.scope || 'all',
            range: args.range || 'month',
            sessionId,
            cwd,
          });
          const s = data.summary;
          const summary = `Analytics (${data.scope}/${data.range}): avg ${s.avgTps ?? '—'} tok/s, tokens=${s.totalTokens}, cacheHit=${s.cacheHitPercent ?? '—'}%, turns=${s.turns}, requests=${s.requests}, tools=${s.toolCalls} (errors=${s.toolErrors})`;
          return { ok: true, summary, data: toLosslessJson(data) };
        }
        return { ok: false, summary: `Unknown action: ${String(action)}` };
      },
    }), 'dsh-quota-statusbar: agent-tool');
  });
}
