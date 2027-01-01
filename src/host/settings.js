/**
 * Persistent live settings store for dsh-quota-statusbar.
 *
 * Stored under `$DSH_HOME/storages/dsh-quota-statusbar/settings.json` using
 * atomic temp-file writes so live updates never require a plugin restart and
 * never touch the user's `cordis.patch.yml`. Secrets (API keys / tokens) are
 * NEVER stored here — they live exclusively in DSH `ctx.credentials`.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_PROXY_BYPASS, parseProxyBypass } from './adapters/types.js';

export const PLUGIN_ID = 'dsh-quota-statusbar';

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  /** Where the quota chip appears: 'composer' | 'dock' | 'both' | 'hidden' */
  chipPlacement: 'composer',
  /** Quota reading mode: 'used' | 'remaining' | 'both' */
  quotaDisplayMode: 'used',
  /** Speed reading mode on the bottom dock: 'latest' (most recent step) | 'average' (session average) */
  speedDisplayMode: 'latest',
  /** Show the configurable statistics/status bar below the composer */
  statusbarEnabled: true,
  /** Show compact rate, token & estimated-cost summary line below each completed assistant turn */
  turnRateLineEnabled: true,
  /** Show the per-turn summary as a compact action button instead of the full footer line */
  turnRateCompact: false,
  /** Replace DSH's shipped activity/usage pills in conversation.composer.dock */
  replaceNativeStats: true,
  /** Also hide co-installed dsh-statusbar-config (`stats`) to avoid duplicate rows (disable to keep it visible) */
  hideExternalStatsConfig: true,
  /** Compact clickable items shown in the bottom dock when template is empty (preserves all dsh-statusbar-config + ZCode metrics) */
  dockItems: Object.freeze({
    speed: true,
    ttft: true,
    session: true,
    cache: true,
    counts: true,
    durations: true,
    today: true,
    total: false,
    tools: true,
  }),
  /**
   * Template string with `${variable}` placeholders. Empty = rich default row.
   * Supported variables:
   *   ${ttft} ${tps} ${cache} ${input} ${output} ${turns} ${steps} ${llm} ${tool}
   *   ${model} ${provider} ${plan} ${quota} ${quota5h} ${quota7d} ${remain5h} ${remain7d} ${balance}
   */
  template: '',
  /** Automatically switch the active quota source to match the session's selected model */
  autoFollowModel: true,
  /** Optional adapter id when autoFollowModel is false (or pinned by user) */
  pinnedAdapterId: '',
  /** Optional HTTP proxy URL for outbound quota requests (e.g. http://127.0.0.1:10808; empty = direct or HTTPS_PROXY env) */
  proxyUrl: '',
  /** Host suffixes that bypass `proxyUrl` (comma separated). Empty = send everything through the proxy. */
  proxyBypass: DEFAULT_PROXY_BYPASS,
  /** Write a redacted, copy-paste-ready issue report when a quota fetch fails. */
  issueReportEnabled: true,
  /** Background cache TTL in seconds (60..3600) */
  refreshIntervalSec: 300,
  /** Optional: allow hovering the quota chip to trigger a throttled refresh (off by default to avoid hover flicker) */
  hoverRefreshEnabled: false,
  /** Allow ZCode local credentials fallback (~/.zcode/v2/credentials.json) */
  zcodeCredentialsFallback: true,
  /** Allow cross-app discovery of local CLI auth files (~/.codex, ~/.claude, ~/.gemini, ~/.copilot, ~/.workbuddy) */
  localCliAutoDiscovery: true,
  /**
   * Rule-driven automatic reset-card redemption (UI-only; requires secondary confirmation).
   * Threshold is remaining quota percent, supporting precision down to 0.1%.
   */
  autoRedeem: Object.freeze({
    enabled: false,
    thresholdRemainingPct: 5.0,
    minMinutesBeforeReset: 15,
    windowScope: 'fiveHour',
    cooldownSec: 300,
    maxPerDay: 3,
    adapterIds: Object.freeze([]),
    confirmedAt: 0,
  }),
  /**
   * Local cost estimation & budget display preferences:
   * currency ('CNY' | 'USD'), USD->CNY exchange rate, discount multiplier (e.g. 0.3 for relay discounts),
   * and optional daily / monthly budget caps in the selected currency (0 = disabled).
   */
  pricing: Object.freeze({
    currency: 'CNY',
    usdToCnyRate: 7.25,
    discountMultiplier: 1.0,
    dailyBudget: 0,
    monthlyBudget: 0,
  }),
  /**
   * Quota low-remaining / low-balance warning & window-reset recovery notices.
   */
  alerts: Object.freeze({
    enabled: true,
    lowRemainingPct: 15,
    lowBalanceAmount: 0,
    resetReadyNotice: true,
  }),
  /** Disabled adapter ids */
  disabledAdapters: [],
  /**
   * Per-adapter non-secret overrides keyed by adapter id:
   * { [adapterId]: { baseUrl?: string, credentialRef?: string, modelPatterns?: string[], extra?: Record<string, string> } }
   */
  providerOverrides: {},
  /**
   * User-defined declarative HTTP JSON adapters (zero-code extensibility):
   * Array<{ id, name, kind, matchPattern, url, method, authHeader, authPrefix, credentialRef, paths, note }>
   */
  customAdapters: [],
});

const VALID_PLACEMENTS = new Set(['composer', 'dock', 'both', 'hidden']);
const VALID_DISPLAY_MODES = new Set(['used', 'remaining', 'both']);
const VALID_SPEED_MODES = new Set(['latest', 'average']);
const VALID_CUSTOM_KINDS = new Set(['plan', 'balance']);
const VALID_CUSTOM_PROTOCOLS = new Set(['auto', 'newapi', 'sub2api', 'cpa', 'json']);
const VALID_METHODS = new Set(['GET', 'POST']);
const VALID_AUTO_SCOPES = new Set(['fiveHour', 'weekly', 'both']);
const VALID_CURRENCIES = new Set(['CNY', 'USD']);
/** Keys an adapter's `extra` settings may carry (sent to the UI so it validates the same list). */
export const ALLOWED_EXTRA_KEYS = new Set(['accountId', 'projectId', 'teamId', 'orgId', 'userId', 'displayName', 'githubUser']);
const FORBIDDEN_AUTH_HEADERS = new Set(['host', 'cookie', 'content-length', 'transfer-encoding', 'connection', 'origin', 'referer']);
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function parseNormalizedIpv4(host) {
  const h = host.toLowerCase();
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) {
    const octets = h.split('.').map(Number);
    if (octets.every((n) => n >= 0 && n <= 255)) return octets;
  }
  if (/^0x[0-9a-f]+$/.test(h) || /^\d+$/.test(h)) {
    const num = Number(h);
    if (Number.isInteger(num) && num >= 0 && num <= 0xffffffff) {
      return [(num >>> 24) & 255, (num >>> 16) & 255, (num >>> 8) & 255, num & 255];
    }
  }
  // Octal / mixed dotted IPv4 forms (e.g. 0251.0376.0251.0376)
  if (/^(?:0x[0-9a-f]+|0[0-7]*|\d+)(?:\.(?:0x[0-9a-f]+|0[0-7]*|\d+)){3}$/.test(h)) {
    const parts = h.split('.').map((p) => (/^0x/.test(p) ? parseInt(p, 16) : (/^0\d+$/.test(p) ? parseInt(p, 8) : Number(p))));
    if (parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) return parts;
  }
  const mapped = /^\[?::ffff:([0-9a-f:.]+)\]?$/.exec(h);
  if (mapped) {
    const inner = mapped[1];
    if (inner.includes('.')) return parseNormalizedIpv4(inner);
    const hexParts = inner.split(':');
    if (hexParts.length === 2 && hexParts.every((p) => /^[0-9a-f]{1,4}$/.test(p))) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      return [(hi >>> 8) & 255, hi & 255, (lo >>> 8) & 255, lo & 255];
    }
  }
  return null;
}

/** Reject non-http(s), embedded user:pass credentials, and cloud metadata / link-local hosts. */
export function isSafeHttpUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  let u;
  try { u = new URL(raw.trim()); } catch { return false; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (!host || host === '0.0.0.0' || host === '::' || host === '[::]') return false;
  if (host === 'metadata.google.internal' || host === 'metadata.goog') return false;
  if (/^\[?fe[89ab][0-9a-f]:/i.test(host) || /^\[?f[cd][0-9a-f]{2}:/i.test(host)) {
    return false;
  }
  const ipv4 = parseNormalizedIpv4(host);
  if (ipv4) {
    const [a, b] = ipv4;
    // Block 0.0.0.0/8 ("this network") and 169.254.0.0/16 (link-local / cloud metadata)
    if (a === 0 || (a === 169 && b === 254)) return false;
  }
  return true;
}

function sanitizeAuthHeader(raw) {
  const s = sanitizeString(raw, 'Authorization', 80).trim();
  if (!s || !/^[A-Za-z0-9-]+$/.test(s)) return 'Authorization';
  if (FORBIDDEN_AUTH_HEADERS.has(s.toLowerCase())) return 'Authorization';
  return s;
}

export function resolveDshHome(env = process.env) {
  return env.DSH_HOME && env.DSH_HOME.trim()
    ? path.resolve(env.DSH_HOME.trim())
    : path.join(os.homedir(), '.dsh');
}

export function resolveStorageDir(env = process.env) {
  return path.join(resolveDshHome(env), 'storages', PLUGIN_ID);
}

export function resolveDropinAdaptersDir(env = process.env) {
  return path.join(resolveDshHome(env), 'quota-adapters');
}

function sanitizeString(v, fallback = '', maxLen = 512) {
  if (typeof v !== 'string') return fallback;
  return v.slice(0, maxLen);
}

function sanitizeCustomAdapter(item) {
  if (!item || typeof item !== 'object') return null;
  const id = sanitizeString(item.id, '', 64).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
  if (!id) return null;
  const name = sanitizeString(item.name, id, 80).trim() || id;
  const url = sanitizeString(item.url, '', 512).trim();
  if (!isSafeHttpUrl(url)) return null;
  const kind = VALID_CUSTOM_KINDS.has(item.kind) ? item.kind : 'plan';
  const method = VALID_METHODS.has(String(item.method || 'GET').toUpperCase())
    ? String(item.method || 'GET').toUpperCase()
    : 'GET';
  const rawPaths = item.paths && typeof item.paths === 'object' ? item.paths : {};
  const paths = {};
  for (const k of [
    'fiveHourUsed', 'fiveHourRemain', 'fiveHourReset',
    'weeklyUsed', 'weeklyRemain', 'weeklyReset',
    'balance', 'currency', 'planName', 'planTier', 'planValidEnd', 'resetCardsAvailable',
  ]) {
    if (typeof rawPaths[k] === 'string' && rawPaths[k].trim()) {
      paths[k] = rawPaths[k].trim().slice(0, 160);
    }
  }
  const hasExplicitPaths = Object.keys(paths).length > 0;
  const protocol = VALID_CUSTOM_PROTOCOLS.has(item.protocol)
    ? item.protocol
    : (hasExplicitPaths ? 'json' : 'auto');
  const rawRef = sanitizeString(
    item.credentialRef,
    `QUOTA_CUSTOM_${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_KEY`,
    100,
  ).trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  // Security boundary: custom HTTP adapters may only read QUOTA_* plugin-scoped credentials,
  // preventing arbitrary exfiltration of unrelated DSH provider credentials.
  const credentialRef = rawRef.startsWith('QUOTA_') ? rawRef : `QUOTA_CUSTOM_${rawRef || id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
  const quotaPerUnitRaw = Number(item.quotaPerUnit);
  const quotaPerUnit = Number.isFinite(quotaPerUnitRaw) && quotaPerUnitRaw > 0 ? quotaPerUnitRaw : 0;
  return {
    id,
    name,
    protocol,
    kind,
    matchPattern: sanitizeString(item.matchPattern, '', 200).trim(),
    url,
    method,
    authHeader: sanitizeAuthHeader(item.authHeader),
    authPrefix: sanitizeString(item.authPrefix, 'Bearer ', 40).replace(/[\r\n]/g, ''),
    credentialRef,
    quotaPerUnit,
    paths,
    note: sanitizeString(item.note, '', 200).trim(),
  };
}

function sanitizeProviderOverrides(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, val] of Object.entries(raw)) {
    const id = sanitizeString(key, '', 64).trim();
    if (!id || FORBIDDEN_OBJECT_KEYS.has(id) || !val || typeof val !== 'object' || Array.isArray(val)) continue;
    const entry = {};
    if (typeof val.baseUrl === 'string' && val.baseUrl.trim()) {
      const candidate = val.baseUrl.trim().slice(0, 300);
      if (isSafeHttpUrl(candidate)) entry.baseUrl = candidate;
    }
    if (typeof val.credentialRef === 'string' && val.credentialRef.trim()) {
      const ref = val.credentialRef.trim().slice(0, 120).toUpperCase().replace(/[^A-Z0-9_]/g, '_');
      // Security boundary: providerOverrides may only bind QUOTA_* plugin-scoped credential refs
      if (ref.startsWith('QUOTA_') && ref.length >= 7) {
        entry.credentialRef = ref;
      }
    }
    if (Array.isArray(val.modelPatterns)) {
      entry.modelPatterns = val.modelPatterns
        .filter((s) => typeof s === 'string' && s.trim())
        .map((s) => s.trim().slice(0, 120))
        .slice(0, 20);
    }
    if (val.extra && typeof val.extra === 'object' && !Array.isArray(val.extra)) {
      const extra = {};
      for (const [ek, ev] of Object.entries(val.extra)) {
        if (!FORBIDDEN_OBJECT_KEYS.has(ek) && ALLOWED_EXTRA_KEYS.has(ek) && typeof ev === 'string' && ev.trim()) {
          extra[ek] = ev.trim().slice(0, 160);
        }
      }
      if (Object.keys(extra).length > 0) entry.extra = extra;
    }
    if (Object.keys(entry).length > 0) out[id] = entry;
  }
  return out;
}

export function normalizeAutoRedeem(raw, base = DEFAULT_SETTINGS.autoRedeem) {
  const b = { ...DEFAULT_SETTINGS.autoRedeem, ...(base && typeof base === 'object' ? base : {}) };
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const thrRaw = Number(s.thresholdRemainingPct ?? b.thresholdRemainingPct);
  const thresholdRemainingPct = Number.isFinite(thrRaw)
    ? Math.max(0.1, Math.min(99.9, Math.round(thrRaw * 10) / 10))
    : DEFAULT_SETTINGS.autoRedeem.thresholdRemainingPct;
  const minResetRaw = Number(s.minMinutesBeforeReset ?? b.minMinutesBeforeReset);
  const minMinutesBeforeReset = Number.isFinite(minResetRaw)
    ? Math.max(0, Math.min(1440, Math.round(minResetRaw)))
    : DEFAULT_SETTINGS.autoRedeem.minMinutesBeforeReset;
  const cdRaw = Number(s.cooldownSec ?? b.cooldownSec);
  const cooldownSec = Number.isFinite(cdRaw)
    ? Math.max(60, Math.min(86400, Math.round(cdRaw)))
    : DEFAULT_SETTINGS.autoRedeem.cooldownSec;
  const maxRaw = Number(s.maxPerDay ?? b.maxPerDay);
  const maxPerDay = Number.isFinite(maxRaw)
    ? Math.max(1, Math.min(20, Math.round(maxRaw)))
    : DEFAULT_SETTINGS.autoRedeem.maxPerDay;
  const windowScope = VALID_AUTO_SCOPES.has(s.windowScope)
    ? s.windowScope
    : (VALID_AUTO_SCOPES.has(b.windowScope) ? b.windowScope : 'fiveHour');
  const rawAdapters = Array.isArray(s.adapterIds) ? s.adapterIds : b.adapterIds;
  const adapterIds = [...new Set(
    (Array.isArray(rawAdapters) ? rawAdapters : [])
      .filter((x) => typeof x === 'string' && x.trim())
      .map((x) => x.trim().slice(0, 64))
  )].slice(0, 20);
  const enabled = typeof s.enabled === 'boolean' ? s.enabled : Boolean(b.enabled);
  const confirmedRaw = Number(s.confirmedAt ?? b.confirmedAt);
  const confirmedAt = enabled && Number.isFinite(confirmedRaw) && confirmedRaw > 0 ? Math.round(confirmedRaw) : 0;
  return {
    enabled,
    thresholdRemainingPct,
    minMinutesBeforeReset,
    windowScope,
    cooldownSec,
    maxPerDay,
    adapterIds,
    confirmedAt,
  };
}

export function normalizeSettings(input, base = DEFAULT_SETTINGS) {
  const src = input && typeof input === 'object' ? input : {};
  const b = { ...DEFAULT_SETTINGS, ...(base && typeof base === 'object' ? base : {}) };
  const refreshRaw = Number(src.refreshIntervalSec ?? b.refreshIntervalSec);
  const refreshIntervalSec = Number.isFinite(refreshRaw)
    ? Math.max(60, Math.min(3600, Math.round(refreshRaw)))
    : DEFAULT_SETTINGS.refreshIntervalSec;

  const disabledRaw = Array.isArray(src.disabledAdapters) ? src.disabledAdapters : b.disabledAdapters;
  const disabledAdapters = [...new Set(
    (Array.isArray(disabledRaw) ? disabledRaw : [])
      .filter((s) => typeof s === 'string' && s.trim())
      .map((s) => s.trim().slice(0, 64))
  )];

  const customRaw = Array.isArray(src.customAdapters) ? src.customAdapters : b.customAdapters;
  const seenCustom = new Set();
  const customAdapters = [];
  for (const item of Array.isArray(customRaw) ? customRaw : []) {
    const clean = sanitizeCustomAdapter(item);
    if (clean && !seenCustom.has(clean.id)) {
      seenCustom.add(clean.id);
      customAdapters.push(clean);
    }
  }

  const rawDockItems = src.dockItems && typeof src.dockItems === 'object' ? src.dockItems : {};
  const baseDockItems = b.dockItems && typeof b.dockItems === 'object' ? b.dockItems : DEFAULT_SETTINGS.dockItems;
  const dockItems = {
    speed: typeof rawDockItems.speed === 'boolean' ? rawDockItems.speed : Boolean(baseDockItems.speed),
    ttft: typeof rawDockItems.ttft === 'boolean' ? rawDockItems.ttft : Boolean(baseDockItems.ttft),
    session: typeof rawDockItems.session === 'boolean' ? rawDockItems.session : Boolean(baseDockItems.session),
    cache: typeof rawDockItems.cache === 'boolean' ? rawDockItems.cache : Boolean(baseDockItems.cache),
    counts: typeof rawDockItems.counts === 'boolean' ? rawDockItems.counts : Boolean(baseDockItems.counts),
    durations: typeof rawDockItems.durations === 'boolean' ? rawDockItems.durations : Boolean(baseDockItems.durations),
    today: typeof rawDockItems.today === 'boolean' ? rawDockItems.today : Boolean(baseDockItems.today),
    total: typeof rawDockItems.total === 'boolean' ? rawDockItems.total : Boolean(baseDockItems.total),
    tools: typeof rawDockItems.tools === 'boolean' ? rawDockItems.tools : Boolean(baseDockItems.tools),
  };

  const rawProxy = typeof src.proxyUrl === 'string' ? src.proxyUrl.trim() : String(b.proxyUrl || '').trim();
  const proxyUrl = rawProxy && isSafeHttpUrl(rawProxy) ? rawProxy.slice(0, 200) : '';
  const proxyBypass = parseProxyBypass(src.proxyBypass ?? b.proxyBypass).join(',').slice(0, 600);

  const rawPricing = src.pricing && typeof src.pricing === 'object' ? src.pricing : {};
  const basePricing = b.pricing && typeof b.pricing === 'object' ? b.pricing : DEFAULT_SETTINGS.pricing;
  const rawRate = Number(rawPricing.usdToCnyRate ?? basePricing.usdToCnyRate);
  const rawMult = Number(rawPricing.discountMultiplier ?? basePricing.discountMultiplier);
  const rawDaily = Number(rawPricing.dailyBudget ?? basePricing.dailyBudget);
  const rawMonthly = Number(rawPricing.monthlyBudget ?? basePricing.monthlyBudget);
  const pricing = {
    currency: VALID_CURRENCIES.has(rawPricing.currency) ? rawPricing.currency : (VALID_CURRENCIES.has(basePricing.currency) ? basePricing.currency : 'CNY'),
    usdToCnyRate: Number.isFinite(rawRate) && rawRate > 0 ? Math.round(Math.min(100, Math.max(0.1, rawRate)) * 10000) / 10000 : 7.25,
    discountMultiplier: Number.isFinite(rawMult) && rawMult > 0 ? Math.round(Math.min(10, Math.max(0.01, rawMult)) * 1000) / 1000 : 1.0,
    dailyBudget: Number.isFinite(rawDaily) && rawDaily > 0 ? Math.round(Math.min(1_000_000, rawDaily) * 100) / 100 : 0,
    monthlyBudget: Number.isFinite(rawMonthly) && rawMonthly > 0 ? Math.round(Math.min(10_000_000, rawMonthly) * 100) / 100 : 0,
  };

  const rawAlerts = src.alerts && typeof src.alerts === 'object' ? src.alerts : {};
  const baseAlerts = b.alerts && typeof b.alerts === 'object' ? b.alerts : DEFAULT_SETTINGS.alerts;
  const rawLowPct = Number(rawAlerts.lowRemainingPct ?? baseAlerts.lowRemainingPct);
  const rawLowBal = Number(rawAlerts.lowBalanceAmount ?? baseAlerts.lowBalanceAmount);
  const alerts = {
    enabled: typeof rawAlerts.enabled === 'boolean' ? rawAlerts.enabled : Boolean(baseAlerts.enabled),
    lowRemainingPct: Number.isFinite(rawLowPct) ? Math.round(Math.min(99, Math.max(0, rawLowPct))) : 15,
    lowBalanceAmount: Number.isFinite(rawLowBal) && rawLowBal > 0 ? Math.round(Math.min(1_000_000, rawLowBal) * 100) / 100 : 0,
    resetReadyNotice: typeof rawAlerts.resetReadyNotice === 'boolean' ? rawAlerts.resetReadyNotice : Boolean(baseAlerts.resetReadyNotice),
  };

  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : Boolean(b.enabled),
    chipPlacement: VALID_PLACEMENTS.has(src.chipPlacement) ? src.chipPlacement : b.chipPlacement,
    quotaDisplayMode: VALID_DISPLAY_MODES.has(src.quotaDisplayMode) ? src.quotaDisplayMode : b.quotaDisplayMode,
    speedDisplayMode: VALID_SPEED_MODES.has(src.speedDisplayMode) ? src.speedDisplayMode : b.speedDisplayMode,
    statusbarEnabled: typeof src.statusbarEnabled === 'boolean' ? src.statusbarEnabled : Boolean(b.statusbarEnabled),
    turnRateLineEnabled: typeof src.turnRateLineEnabled === 'boolean' ? src.turnRateLineEnabled : Boolean(b.turnRateLineEnabled),
    turnRateCompact: typeof src.turnRateCompact === 'boolean' ? src.turnRateCompact : Boolean(b.turnRateCompact),
    replaceNativeStats: typeof src.replaceNativeStats === 'boolean' ? src.replaceNativeStats : Boolean(b.replaceNativeStats),
    hideExternalStatsConfig: typeof src.hideExternalStatsConfig === 'boolean' ? src.hideExternalStatsConfig : Boolean(b.hideExternalStatsConfig),
    dockItems,
    template: typeof src.template === 'string' ? src.template.slice(0, 600) : String(b.template || ''),
    autoFollowModel: typeof src.autoFollowModel === 'boolean' ? src.autoFollowModel : Boolean(b.autoFollowModel),
    pinnedAdapterId: sanitizeString(src.pinnedAdapterId ?? b.pinnedAdapterId, '', 64).trim(),
    proxyUrl,
    proxyBypass,
    issueReportEnabled: typeof src.issueReportEnabled === 'boolean' ? src.issueReportEnabled : Boolean(b.issueReportEnabled),
    refreshIntervalSec,
    hoverRefreshEnabled: typeof src.hoverRefreshEnabled === 'boolean' ? src.hoverRefreshEnabled : Boolean(b.hoverRefreshEnabled),
    zcodeCredentialsFallback: typeof src.zcodeCredentialsFallback === 'boolean' ? src.zcodeCredentialsFallback : Boolean(b.zcodeCredentialsFallback),
    localCliAutoDiscovery: typeof src.localCliAutoDiscovery === 'boolean' ? src.localCliAutoDiscovery : Boolean(b.localCliAutoDiscovery),
    autoRedeem: normalizeAutoRedeem(src.autoRedeem, b.autoRedeem),
    pricing,
    alerts,
    disabledAdapters,
    providerOverrides: sanitizeProviderOverrides(src.providerOverrides ?? b.providerOverrides),
    customAdapters,
  };
}

export class SettingsStore {
  constructor({ filePath, initialConfig = {}, logger } = {}) {
    this.filePath = filePath || path.join(resolveStorageDir(), 'settings.json');
    this.baseConfig = normalizeSettings(initialConfig, DEFAULT_SETTINGS);
    this.logger = logger;
    this.current = this.loadSync();
    this.writeChain = Promise.resolve();
    this.listeners = new Set();
  }

  loadSync() {
    try {
      if (!fsSync.existsSync(this.filePath)) {
        return { ...this.baseConfig };
      }
      const raw = fsSync.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      return normalizeSettings(parsed, this.baseConfig);
    } catch (err) {
      this.logger?.warn?.('dsh-quota-statusbar: failed reading settings.json, using defaults: %s', err?.message || err);
      return { ...this.baseConfig };
    }
  }

  get() {
    return this.current;
  }

  /** Directory holding this plugin's data files (settings.json lives here). */
  get dataDir() {
    return path.dirname(this.filePath);
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify() {
    for (const fn of this.listeners) {
      try { fn(this.current); } catch {}
    }
  }

  async update(patch) {
    const safePatch = patch && typeof patch === 'object' && !Array.isArray(patch) ? { ...patch } : {};
    // Deep-merge known nested objects against current settings so partial patches
    // (e.g. `{ pricing: { currency: 'USD' } }`) preserve other custom fields.
    for (const key of ['dockItems', 'autoRedeem', 'pricing', 'alerts']) {
      if (safePatch[key] && typeof safePatch[key] === 'object' && !Array.isArray(safePatch[key])) {
        const curNested = this.current[key] && typeof this.current[key] === 'object' ? this.current[key] : {};
        safePatch[key] = { ...curNested, ...safePatch[key] };
      }
    }
    const merged = normalizeSettings({ ...this.current, ...safePatch }, this.baseConfig);
    await this.persist(merged);
    this.current = merged;
    this.notify();
    return this.current;
  }

  async reset() {
    const fresh = normalizeSettings(DEFAULT_SETTINGS, DEFAULT_SETTINGS);
    await this.persist(fresh);
    this.current = fresh;
    this.notify();
    return this.current;
  }

  async persist(snapshot) {
    const task = this.writeChain.then(async () => {
      const dir = path.dirname(this.filePath);
      await fs.mkdir(dir, { recursive: true });
      const tmp = `${this.filePath}.tmp.${process.pid}.${Date.now()}`;
      try {
        await fs.writeFile(tmp, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
        await fs.rename(tmp, this.filePath);
      } catch (err) {
        try { await fs.unlink(tmp); } catch {}
        throw err;
      }
    });
    this.writeChain = task.catch(() => {});
    return task;
  }
}
