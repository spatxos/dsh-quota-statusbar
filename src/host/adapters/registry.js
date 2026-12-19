/**
 * Central extensible QuotaRegistryService.
 *
 * Responsibilities:
 *  - Holds built-in adapters (ZCode/BigModel + 11 extensible providers),
 *    user-defined declarative HTTP adapters, external drop-in adapters loaded
 *    from `~/.dsh/quota-adapters/*.mjs`, and runtime-registered Cordis adapters.
 *  - Routes `(provider, model)` to the best matching adapter automatically.
 *  - Caches QuotaSnapshots per adapter with TTL, deduplicates concurrent in-flight
 *    requests, enforces 60s hover-refresh throttling, and applies safe backoff.
 *  - Never exposes raw secrets in responses, diagnostics, or logs.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { zcodeBigModelAdapter } from './zcode-bigmodel.js';
import { EXTRA_BUILTIN_ADAPTERS } from './builtin-providers.js';
import { compileCustomHttpAdapter } from './custom-http.js';
import {
  DSH_THIRD_PARTY_CATALOG,
  canonicalDshProviderId,
  compileDshProviderAdapter,
  extractHostname,
  isCustomRelayProfile,
  officialAdapterIdForHost,
} from './dsh-dynamic.js';
import { ISSUE_REPORT_STATUSES } from '../issue-report.js';
import { evaluateAutoRedeemRule, isUncertainRedeemFailure, makeAutoRequestId } from '../auto-redeem.js';
import {
  buildStatusSnapshot,
  createTraceScope,
  makeProxyAwareFetch,
  matchAnyPattern,
  parseProxyBypass,
  quotaTraceStorage,
  registerTraceSecret,
} from './types.js';
import { resolveDropinAdaptersDir } from '../settings.js';

export const HOVER_THROTTLE_MS = 60_000;
const ERROR_BACKOFF_MS = [30_000, 120_000, 300_000];

/**
 * Adapters whose quota is shared by model groups may reorder their windows for
 * the selected model. Pure, and applied to cached and fresh snapshots alike.
 */
function presentSnapshot(snapshot, adapter, modelId) {
  if (!snapshot || typeof adapter.orderWindows !== "function" || !Array.isArray(snapshot.windows) || snapshot.windows.length < 2) return snapshot;
  try {
    const ordered = adapter.orderWindows(snapshot.windows, modelId);
    return Array.isArray(ordered) ? { ...snapshot, windows: ordered } : snapshot;
  } catch {
    return snapshot;
  }
}

export class QuotaRegistryService {
  constructor({
    settingsStore,
    zcodeReader,
    resolveCredential,
    describeCredential,
    getDeepSeekAccountBalance,
    getDshProviderProfile,
    listDshConfiguredProviders,
    getProviderTelemetry,
    getDefaultModel,
    listLlmProviders,
    dropinDir,
    issueReporter,
    autoRedeemHistory,
    fetchImpl = globalThis.fetch,
    env = process.env,
    now = () => Date.now(),
    logger,
  }) {
    this.settingsStore = settingsStore;
    this.zcodeReader = zcodeReader;
    this.resolveCredential = resolveCredential;
    this.describeCredential = describeCredential;
    this.getDeepSeekAccountBalance = getDeepSeekAccountBalance;
    this.getDshProviderProfile = getDshProviderProfile;
    this.listDshConfiguredProviders = listDshConfiguredProviders;
    this.getProviderTelemetry = getProviderTelemetry;
    this.getDefaultModel = getDefaultModel;
    this.listLlmProviders = listLlmProviders;
    this.dropinDir = dropinDir || resolveDropinAdaptersDir(env);
    this.issueReporter = issueReporter || null;
    this.autoRedeemHistory = autoRedeemHistory || null;
    this.autoRedeemInflight = new Set();
    this.fetchImpl = fetchImpl;
    this.env = env;
    this.now = now;
    this.logger = logger;

    this.builtinAdapters = [zcodeBigModelAdapter, ...EXTRA_BUILTIN_ADAPTERS];
    this.programmaticAdapters = new Map();
    this.dropinAdapters = new Map();
    this.dropinErrors = [];

    /** Map<cacheKey, { snapshot, fetchedAt, expiresAt, lastHoverAt, errorCount, fingerprint }> */
    this.cache = new Map();
    /** Map<cacheKey, Promise<snapshot>> */
    this.inflight = new Map();
  }

  /** Build the runtime context passed to adapter resolveSource / fetch methods. */
  makeRuntime() {
    const settings = this.settingsStore.get();
    const proxyUrl = settings.proxyUrl
      || this.env?.HTTPS_PROXY
      || this.env?.https_proxy
      || this.env?.HTTP_PROXY
      || this.env?.http_proxy
      || '';
    // Standard NO_PROXY entries are honoured on top of the user's bypass list.
    const proxyBypass = parseProxyBypass([settings.proxyBypass, this.env?.NO_PROXY, this.env?.no_proxy]);
    return {
      settings,
      zcodeReader: this.zcodeReader,
      resolveCredential: this.resolveCredential,
      getDeepSeekAccountBalance: this.getDeepSeekAccountBalance,
      getDshProviderProfile: this.getDshProviderProfile,
      getProviderTelemetry: this.getProviderTelemetry,
      fetchImpl: makeProxyAwareFetch(this.fetchImpl, proxyUrl, proxyBypass),
      env: this.env,
      now: this.now,
    };
  }

  /**
   * Programmatic extension API for other DSH plugins (`ctx.quotaStatusbar.registerAdapter(adapter)`).
   * Returns a disposer function.
   */
  registerAdapter(adapter) {
    if (!adapter || typeof adapter !== 'object' || typeof adapter.id !== 'string' || !adapter.id.trim()) {
      throw new TypeError('quotaStatusbar.registerAdapter requires an adapter object with a non-empty string id');
    }
    if (typeof adapter.fetch !== 'function') {
      throw new TypeError(`quotaStatusbar adapter "${adapter.id}" must implement fetch(runtime, source, opts)`);
    }
    const id = adapter.id.trim();
    const normalized = {
      shortName: adapter.name || id,
      category: 'plan',
      tier: 'plugin',
      isExternal: true,
      match: () => 0,
      resolveSource: async () => ({ source: 'plugin-adapter', fingerprint: `plugin:${id}` }),
      ...adapter,
      id,
    };
    this.programmaticAdapters.set(id, normalized);
    this.invalidateCache(id);
    return () => {
      if (this.programmaticAdapters.get(id) === normalized) {
        this.programmaticAdapters.delete(id);
        this.invalidateCache(id);
      }
    };
  }

  /**
   * Load or reload drop-in `.mjs` adapter files from `~/.dsh/quota-adapters/`.
   * Each file default-exports a QuotaAdapter object (or an array of adapters).
   */
  async reloadDropinAdapters() {
    this.dropinAdapters.clear();
    this.dropinErrors = [];
    if (!fsSync.existsSync(this.dropinDir)) {
      return { loaded: [], errors: [], dir: this.dropinDir };
    }
    let files = [];
    try {
      files = (await fs.readdir(this.dropinDir))
        .filter((f) => f.endsWith('.mjs') || f.endsWith('.js'))
        .sort();
    } catch (err) {
      this.dropinErrors.push({ file: this.dropinDir, error: err?.message || String(err) });
      return { loaded: [], errors: this.dropinErrors, dir: this.dropinDir };
    }

    const loaded = [];
    const stamp = Date.now();
    for (const file of files) {
      const full = path.join(this.dropinDir, file);
      try {
        const mod = await import(`${pathToFileURL(full).href}?t=${stamp}`);
        const exported = mod.default ?? mod.adapter ?? mod.adapters;
        const list = Array.isArray(exported) ? exported : (exported ? [exported] : []);
        for (const item of list) {
          if (!item || typeof item.id !== 'string' || typeof item.fetch !== 'function') continue;
          const id = item.id.trim();
          this.dropinAdapters.set(id, {
            shortName: item.name || id,
            category: 'plan',
            tier: 'dropin',
            isDropin: true,
            dropinFile: file,
            match: () => 0,
            resolveSource: async () => ({ source: `dropin (${file})`, fingerprint: `dropin:${id}:${file}` }),
            ...item,
            id,
          });
          loaded.push(id);
        }
      } catch (err) {
        this.dropinErrors.push({ file, error: err?.message || String(err) });
        this.logger?.warn?.('dsh-quota-statusbar: failed to load drop-in adapter %s: %s', file, err?.message || err);
      }
    }
    this.cache.clear();
    return { loaded, errors: this.dropinErrors, dir: this.dropinDir };
  }

  /** Return all currently active adapter instances in precedence order. */
  getAllAdapters() {
    const map = new Map();
    for (const a of this.builtinAdapters) map.set(a.id, a);
    const settings = this.settingsStore.get();
    for (const def of settings.customAdapters || []) {
      const compiled = compileCustomHttpAdapter(def);
      map.set(compiled.id, compiled);
    }
    // Synthesize dynamic adapters ONLY for DSH-configured Custom Model APIs, custom relays,
    // or Third-Party Providers not already owned by a dedicated built-in quota adapter
    // (eliminates duplicate entries like dsh:zai-coding-cn alongside zcode-bigmodel!)
    const dshConfigured = this.listDshConfiguredProviders ? this.listDshConfiguredProviders() : [];
    for (const prof of dshConfigured) {
      if (!prof || !prof.provider) continue;
      const canonicalProf = canonicalDshProviderId(prof.provider);
      const customRelay = isCustomRelayProfile(prof);
      const hostOfficial = officialAdapterIdForHost(extractHostname(prof.baseURL));
      const ownedByBuiltin = !customRelay
        && (Boolean(hostOfficial) || this.builtinAdapters.some((b) => {
          try { return Number(b.match?.({ providerId: canonicalProf, modelId: '' })) >= 80; } catch { return false; }
        }));
      if (ownedByBuiltin) continue;
      const dyn = compileDshProviderAdapter(prof);
      if (!map.has(dyn.id)) map.set(dyn.id, dyn);
    }
    // Drop-in adapters can override a built-in stub by matching its id (e.g. grok.mjs -> id: 'grok')
    for (const [id, a] of this.dropinAdapters) map.set(id, a);
    for (const [id, a] of this.programmaticAdapters) map.set(id, a);
    return [...map.values()];
  }

  getAdapterById(id) {
    if (!id) return null;
    return this.getAllAdapters().find((a) => a.id === id) || null;
  }

  invalidateCache(adapterId) {
    if (!adapterId) {
      this.cache.clear();
      return;
    }
    for (const key of this.cache.keys()) {
      if (key === adapterId || key.startsWith(`${adapterId}::`)) {
        this.cache.delete(key);
      }
    }
  }

  /**
   * Resolve the best matching adapter for the current session's (provider, model).
   */
  resolveAdapter({ provider = '', model = '', adapterId = '' } = {}) {
    const settings = this.settingsStore.get();
    const disabled = new Set(settings.disabledAdapters || []);
    const all = this.getAllAdapters();

    // 1. Explicit preview/request adapter id
    if (adapterId) {
      const explicit = all.find((a) => a.id === adapterId);
      if (explicit) return { adapter: explicit, matchScore: 100, matchReason: 'explicit' };
    }

    // 2. Pinned adapter when autoFollowModel is disabled
    if (!settings.autoFollowModel && settings.pinnedAdapterId) {
      const pinned = all.find((a) => a.id === settings.pinnedAdapterId && !disabled.has(a.id));
      if (pinned) return { adapter: pinned, matchScore: 100, matchReason: 'pinned' };
    }

    const enabled = all.filter((a) => !disabled.has(a.id));
    const rawProviderId = String(provider || '').trim();
    const providerId = canonicalDshProviderId(rawProviderId);
    const modelId = String(model || '').trim();

    // 3. User custom modelPatterns override (highest routing priority)
    for (const adapter of enabled) {
      const patterns = settings.providerOverrides?.[adapter.id]?.modelPatterns;
      if (Array.isArray(patterns) && patterns.length > 0) {
        if (matchAnyPattern(rawProviderId, patterns) || matchAnyPattern(providerId, patterns) || matchAnyPattern(modelId, patterns)) {
          return { adapter, matchScore: 110, matchReason: 'user-pattern' };
        }
      }
    }

    // 4. User-declared explicit customAdapters / drop-ins / plugin adapters (choose highest score)
    let bestCustom = null;
    let bestCustomScore = 0;
    for (const adapter of enabled) {
      if (!adapter.isCustom && !adapter.isDropin && !adapter.isExternal) continue;
      let score = 0;
      try {
        score = Math.max(
          Number(adapter.match?.({ providerId: rawProviderId, modelId })) || 0,
          Number(adapter.match?.({ providerId, modelId })) || 0,
        );
      } catch {}
      if (score > bestCustomScore) {
        bestCustomScore = score;
        bestCustom = adapter;
      }
    }
    if (bestCustom && bestCustomScore > 0) {
      return { adapter: bestCustom, matchScore: bestCustomScore, matchReason: 'custom-adapter' };
    }

    // 5. Inspect live DSH provider profile (from DSH "Settings → Models → Add model provider")
    const dshProfile = rawProviderId && this.getDshProviderProfile ? this.getDshProviderProfile(rawProviderId) : null;
    if (dshProfile) {
      // 5a. If custom baseURL points to a known official balance/quota host (e.g. openrouter.ai / siliconflow),
      //     route straight to that official adapter!
      const hostOfficialId = officialAdapterIdForHost(extractHostname(dshProfile.baseURL));
      if (hostOfficialId) {
        const hit = enabled.find((a) => a.id === hostOfficialId);
        if (hit) return { adapter: hit, matchScore: 102, matchReason: 'dsh-host-match' };
      }

      // 5b. If this is a hand-declared Custom Model API (openai-completions / openai-responses /
      //     anthropic-messages / google-generative-ai) OR a Third-Party Provider with a custom relay baseURL,
      //     route directly to its DSH dynamic adapter (never leaking relay keys to official vendor domains!)
      if (isCustomRelayProfile(dshProfile)) {
        const dynId = `dsh:${dshProfile.provider}`;
        const hit = enabled.find((a) => a.id === dynId) || compileDshProviderAdapter(dshProfile);
        if (!disabled.has(hit.id)) {
          return { adapter: hit, matchScore: 105, matchReason: 'dsh-custom-api' };
        }
      }
    }

    // 6a. Dedicated built-in quota/balance adapter match by PROVIDER ID FIRST
    //     (prevents modelId heuristics like "z-ai/glm-5.3" on "nvidia" or "deepseek-r1" on "groq"
    //     from hijacking routing away from the active aggregator/cloud provider!)
    const findBestBuiltin = (pArg, mArg) => {
      let best = null;
      let bestScore = 0;
      for (const adapter of enabled) {
        if (adapter.isDshDynamic) continue;
        let score = 0;
        try {
          score = Number(adapter.match?.({ providerId: pArg, modelId: mArg })) || 0;
        } catch {
          score = 0;
        }
        if (score > bestScore) {
          bestScore = score;
          best = adapter;
        }
      }
      return best && bestScore > 0 ? { adapter: best, score: bestScore } : null;
    };

    if (providerId) {
      const providerHit = findBestBuiltin(providerId, '');
      if (providerHit && providerHit.score >= 80) {
        return { adapter: providerHit.adapter, matchScore: providerHit.score, matchReason: 'provider-match' };
      }
    }

    // 6b. Known DSH Third-Party Provider (e.g. nvidia, groq, together, fireworks, amazon-bedrock,
    //     google-vertex, azure, mistral, cerebras, openai, qwen-token-plan*, xiaomi*, etc.)
    //     MUST route to its own DSH adapter even when running cross-vendor model IDs!
    if (dshProfile) {
      const dynId = `dsh:${dshProfile.provider}`;
      const hit = enabled.find((a) => a.id === dynId) || compileDshProviderAdapter(dshProfile);
      if (!disabled.has(hit.id)) {
        return { adapter: hit, matchScore: 88, matchReason: 'dsh-third-party' };
      }
    }
    const canonical = canonicalDshProviderId(providerId);
    if (canonical && DSH_THIRD_PARTY_CATALOG[canonical]) {
      const cat = DSH_THIRD_PARTY_CATALOG[canonical];
      const synthetic = compileDshProviderAdapter({
        provider: canonical,
        displayName: cat.name,
        nativeAuth: { env: cat.env },
      });
      if (!disabled.has(synthetic.id)) {
        return { adapter: synthetic, matchScore: 85, matchReason: 'dsh-catalog-provider' };
      }
    }

    // 6c. Unknown/generic providerId (or empty providerId): fall back to model-name matching
    const modelHit = findBestBuiltin(providerId, modelId);
    if (modelHit) {
      return { adapter: modelHit.adapter, matchScore: modelHit.score, matchReason: 'model-match' };
    }

    return { adapter: null, matchScore: 0, matchReason: 'unmatched' };
  }

  /**
   * Fetch (or serve cached) QuotaSnapshot for the requested (provider, model, adapterId).
   * @param {{ provider?: string, model?: string, adapterId?: string, reason?: 'poll' | 'hover' | 'manual', signal?: AbortSignal }} opts
   */
  async getQuota({ provider = '', model = '', adapterId = '', reason = 'poll', signal } = {}) {
    const defaultSel = this.getDefaultModel ? this.getDefaultModel() : null;
    // CRITICAL: When an explicit adapterId is requested (e.g. Settings "Test" or manual popover peek)
    // without an explicit provider, NEVER inherit defaultSel.provider (e.g. zai-coding-cn), or the tested
    // adapter's matchCtx would carry an unrelated provider's profile!
    const effProvider = String(provider || (!adapterId ? defaultSel?.provider : '') || '').trim();
    const effModel = String(model || (!adapterId ? defaultSel?.model : '') || '').trim();
    const settings = this.settingsStore.get();
    const now = this.now();

    const routed = this.resolveAdapter({ provider: effProvider, model: effModel, adapterId });
    if (!routed.adapter) {
      return {
        snapshot: {
          adapterId: 'unmatched',
          adapterName: effProvider || effModel || 'Unknown',
          tier: 'extensible',
          kind: 'plan',
          status: 'unconfigured',
          statusMessage: `未匹配到对应额度适配器（${effProvider || '—'} / ${effModel || '—'}），可在「插件设置 → 拓展适配器」添加自定义匹配规则`,
          statusMessageEn: `No quota adapter matched (${effProvider || '—'} / ${effModel || '—'}). Add a rule in Settings → Extensions.`,
          source: 'none',
          plan: null,
          windows: [],
          balance: null,
          tools: null,
          coverage: '',
          coverageEn: '',
          note: '',
          noteEn: '',
          fetchedAt: now,
          activeProvider: effProvider,
          activeModel: effModel,
        },
        matchedAdapterId: null,
        matchReason: routed.matchReason,
        resolvedModel: { provider: effProvider, model: effModel },
        defaultModel: defaultSel,
      };
    }

    const adapter = routed.adapter;
    const canonicalProv = canonicalDshProviderId(effProvider).toLowerCase();
    // CPA & DSH custom relays can route multiple upstream model families behind one providerId;
    // include the model hint in cacheKey so switching models never serves another upstream's cached quota.
    const modelScoped = adapter.protocol === 'cpa' || adapter.isDshDynamic || adapter.modelScoped === true;
    const cacheKey = modelScoped && effModel
      ? `${adapter.id}::${canonicalProv}::${effModel.toLowerCase()}`
      : `${adapter.id}::${canonicalProv}`;
    const entry = this.cache.get(cacheKey);
    const isManual = reason === 'manual';
    const isHover = reason === 'hover';
    const present = (snap) => presentSnapshot(snap, adapter, effModel);

    // Serve fresh cache on normal poll
    if (!isManual && !isHover && entry && now < entry.expiresAt) {
      return {
        snapshot: { ...present(entry.snapshot), activeProvider: effProvider, activeModel: effModel, cached: true },
        matchedAdapterId: adapter.id,
        matchReason: routed.matchReason,
        resolvedModel: { provider: effProvider, model: effModel },
        defaultModel: defaultSel,
      };
    }

    // Hover refresh: throttle to once per 60 seconds (matching ZCode UX contract)
    if (isHover && entry) {
      const hoverGapOk = settings.hoverRefreshEnabled
        && (!entry.lastHoverAt || now - entry.lastHoverAt >= HOVER_THROTTLE_MS)
        && (now - entry.fetchedAt >= HOVER_THROTTLE_MS);
      if (!hoverGapOk) {
        return {
          snapshot: { ...present(entry.snapshot), activeProvider: effProvider, activeModel: effModel, cached: true },
          matchedAdapterId: adapter.id,
          matchReason: routed.matchReason,
          resolvedModel: { provider: effProvider, model: effModel },
          defaultModel: defaultSel,
        };
      }
    }

    // Deduplicate concurrent fetches for the same key (unless manual bypasses stale inflight? reuse inflight!)
    if (this.inflight.has(cacheKey)) {
      const snap = await this.inflight.get(cacheKey);
      return {
        snapshot: { ...present(snap), activeProvider: effProvider, activeModel: effModel },
        matchedAdapterId: adapter.id,
        matchReason: routed.matchReason,
        resolvedModel: { provider: effProvider, model: effModel },
        defaultModel: defaultSel,
      };
    }

    const task = this._executeFetch(adapter, {
      cacheKey,
      matchCtx: { providerId: canonicalDshProviderId(effProvider), rawProviderId: effProvider, modelId: effModel },
      force: isManual,
      isHover,
      // Detach shared inflight fetch from a single caller's AbortSignal so one aborted tool call
      // cannot poison or cancel a concurrent UI poll sharing the same cacheKey.
      signal: undefined,
    });
    this.inflight.set(cacheKey, task);
    try {
      const snap = await task;
      return {
        snapshot: { ...present(snap), activeProvider: effProvider, activeModel: effModel },
        matchedAdapterId: adapter.id,
        matchReason: routed.matchReason,
        resolvedModel: { provider: effProvider, model: effModel },
        defaultModel: defaultSel,
      };
    } finally {
      if (this.inflight.get(cacheKey) === task) {
        this.inflight.delete(cacheKey);
      }
    }
  }

  async _executeFetch(adapter, { cacheKey, matchCtx, force, isHover, signal, skipAutoRedeem = false }) {
    const runtime = this.makeRuntime();
    const now = this.now();
    const ttlMs = (runtime.settings.refreshIntervalSec || 300) * 1000;
    const prev = this.cache.get(cacheKey);
    // Diagnostic scope for this single fetch; only read if the fetch fails.
    const trace = createTraceScope();
    const reason = force ? 'manual' : (isHover ? 'hover' : 'poll');

    let source = null;
    try {
      source = await quotaTraceStorage.run(trace, () => adapter.resolveSource(runtime, { matchCtx, force }));
    } catch (err) {
      source = null;
      this.logger?.warn?.('dsh-quota-statusbar: resolveSource failed for %s: %s', adapter.id, err?.message || err);
    }
    if (source && typeof source.token === 'string') registerTraceSecret(source.token);
    // Extra sign-in material an adapter carries for privileged calls (reset-card redemption).
    if (source && source.redeemToken && typeof source.redeemToken === 'object') {
      for (const value of [source.redeemToken.jwt, source.redeemToken.accessToken]) {
        if (typeof value === 'string' && value) registerTraceSecret(value);
      }
    }

    if (!source) {
      const refText = adapter.credentialRef ? `（凭据名 ${adapter.credentialRef}）` : '';
      const envs = (adapter.defaultEnvRefs || []).filter(Boolean).slice(0, 3);
      const envText = envs.length ? `，或设置环境变量 ${envs.map((name) => `$${name}`).join(' / ')}` : '';
      const setupZh = adapter.setupHintZh ? ` ${adapter.setupHintZh}` : '';
      const setupEn = adapter.setupHintEn ? ` ${adapter.setupHintEn}` : '';
      const refTextEn = adapter.credentialRef ? ` (credential ${adapter.credentialRef})` : '';
      const envTextEn = envs.length ? `, or set ${envs.map((name) => `$${name}`).join(' / ')}` : '';
      const snap = buildStatusSnapshot(adapter, {
        status: 'unconfigured',
        kind: adapter.category || 'plan',
        statusMessage: `未配置 ${adapter.name} 凭据${refText}${envText}。请在「设置 → 插件 → 用量额度与综合状态栏 → 模型与供应商 → ${adapter.name} → 配置」填写密钥。${setupZh}`,
        statusMessageEn: `No ${adapter.name} credential configured${refTextEn}${envTextEn}. Add a key in Settings → Plugins → Quota & status bar → Providers & routing → ${adapter.name} → Configure.${setupEn}`,
        source: 'none',
        fetchedAt: now,
      });
      this.cache.set(cacheKey, {
        snapshot: snap,
        fetchedAt: now,
        expiresAt: now + 60_000,
        lastHoverAt: isHover ? now : (prev?.lastHoverAt || 0),
        errorCount: 0,
        fingerprint: '',
      });
      return snap;
    }

    try {
      const snap = await quotaTraceStorage.run(trace, () => adapter.fetch(runtime, source, { signal, matchCtx }));
      // Adapters may return an error snapshot instead of throwing.
      this.attachIssueReport(snap, { adapter, matchCtx, source, trace, reason, settings: runtime.settings });
      const fetchedAt = snap.fetchedAt || now;
      const isHealthy = snap.status === 'ok' || snap.status === 'telemetry';
      const cacheTtl = isHealthy
        ? ttlMs
        : (ISSUE_REPORT_STATUSES.has(snap.status) ? ERROR_BACKOFF_MS[0] : Math.min(ttlMs, 60_000));
      this.cache.set(cacheKey, {
        snapshot: snap,
        fetchedAt,
        expiresAt: fetchedAt + cacheTtl,
        lastHoverAt: isHover ? now : (prev?.lastHoverAt || 0),
        errorCount: isHealthy ? 0 : (prev?.errorCount || 0) + 1,
        fingerprint: source.fingerprint || '',
      });

      if (!skipAutoRedeem && snap.status === 'ok' && !snap.stale) {
        const refreshed = await this._maybeAutoRedeem({ adapter, cacheKey, matchCtx, source, snap, runtime, signal });
        if (refreshed) return refreshed;
      }

      return snap;
    } catch (err) {
      const code = err?.quotaCode || 'network_error';
      // Never cache or apply backoff on caller-initiated aborts
      if (code === 'caller_aborted' || signal?.aborted) {
        return buildStatusSnapshot(adapter, {
          status: 'network_error',
          kind: adapter.category || 'plan',
          statusMessage: `${adapter.name} 请求已取消`,
          statusMessageEn: `${adapter.name} request cancelled`,
          source: source.source || 'unknown',
          fetchedAt: now,
        });
      }
      const msg = err?.message ? String(err.message).slice(0, 160) : code;
      const errCount = (prev?.errorCount || 0) + 1;
      const backoff = code === 'rate_limited' && err?.retryAfterSec
        ? Math.min(600_000, Math.max(30_000, err.retryAfterSec * 1000))
        : ERROR_BACKOFF_MS[Math.min(errCount - 1, ERROR_BACKOFF_MS.length - 1)];

      // If we had a good cached snapshot previously and this was a transient network error,
      // preserve the last good readings while surfacing a stale warning!
      const prevOk = prev && prev.snapshot && prev.snapshot.status === 'ok';
      const snap = prevOk && (code === 'network_error' || code === 'rate_limited')
        ? {
            ...prev.snapshot,
            stale: true,
            lastError: `${code}: ${msg}`,
          }
        : buildStatusSnapshot(adapter, {
            status: code,
            kind: adapter.category || 'plan',
            statusMessage: code === 'auth_failed'
              ? `${adapter.name} 凭据鉴权失败 (${msg})，请检查或更新密钥`
              : `${adapter.name} 查询失败 (${msg})`,
            statusMessageEn: code === 'auth_failed'
              ? `${adapter.name} authentication failed (${msg}); verify your credentials`
              : `${adapter.name} fetch failed (${msg})`,
            source: source.source || 'unknown',
            fetchedAt: now,
          });

      // A stale-but-OK snapshot (transient network blip on top of a good reading) is not an error to report.
      if (snap && ISSUE_REPORT_STATUSES.has(snap.status)) {
        this.attachIssueReport(snap, { adapter, matchCtx, source, trace, reason, settings: runtime.settings, err });
      }

      this.cache.set(cacheKey, {
        snapshot: snap,
        fetchedAt: prevOk ? prev.fetchedAt : now,
        expiresAt: now + backoff,
        lastHoverAt: isHover ? now : (prev?.lastHoverAt || 0),
        errorCount: errCount,
        fingerprint: source.fingerprint || '',
      });
      return snap;
    }
  }

  async _maybeAutoRedeem({ adapter, cacheKey, matchCtx, source, snap, runtime, signal }) {
    const rule = runtime.settings?.autoRedeem;
    if (!rule || rule.enabled !== true || !this.autoRedeemHistory) return null;
    const nowMs = this.now();
    const decision = evaluateAutoRedeemRule({
      rule,
      adapterId: adapter.id,
      adapterSupportsRedeem: typeof adapter.redeemResetCard === 'function',
      snapshot: snap,
      nowMs,
      history: this.autoRedeemHistory.list(),
      attemptedWindowKeys: this.autoRedeemHistory.attemptedWindowKeys,
      lastKnownAttemptByWindow: this.autoRedeemHistory.failedWindowAt,
    });
    if (!decision.shouldRedeem) return null;
    if (this.autoRedeemInflight.has(decision.windowKey)) return null;

    const { window: win, card, windowKey } = decision;
    const cardId = String(card.recordId || card.id || '').trim();
    const resetType = String(card.resetType || (win.id === 'weekly' ? 'WEEK' : 'FIVE_HOUR')).trim();
    const grantType = String(card.grantType || '').trim();
    // After a failure that may already have consumed the card (timeout, reset, abort), retry with the
    // previous idempotency key so the provider recognises the repeat instead of redeeming twice.
    const lastAttempt = this.autoRedeemHistory.lastAttemptFor(windowKey);
    const requestId = lastAttempt && lastAttempt.uncertain === true && lastAttempt.requestId
      ? String(lastAttempt.requestId)
      : makeAutoRequestId(adapter.id, win.id, cardId, nowMs);

    this.autoRedeemInflight.add(windowKey);
    try {
      const res = await adapter.redeemResetCard(runtime, source, {
        cardId,
        resetType,
        grantType,
        requestId,
        signal,
      });
      const ok = Boolean(res && res.ok !== false);
      const entry = await this.autoRedeemHistory.record({
        ts: this.now(),
        adapterId: adapter.id,
        adapterName: adapter.name || adapter.id,
        windowId: win.id,
        windowLabel: win.label || win.id,
        windowKey,
        remainingPercent: win.remainingPercent,
        usedPercent: win.usedPercent,
        thresholdRemainingPct: rule.thresholdRemainingPct,
        cardId,
        resetType,
        requestId,
        ok,
        uncertain: false,
        message: ok
          ? (res?.message || `已自动核销 ${win.label || win.id} 重置卡（触发剩余 ${win.remainingPercent}% ≤ ${rule.thresholdRemainingPct}%）`)
          : (res?.message || '自动核销被上游拒绝'),
      });
      if (ok) {
        this.invalidateCache(adapter.id);
        try {
          const freshSnap = await this._executeFetch(adapter, {
            cacheKey,
            matchCtx,
            force: true,
            isHover: false,
            signal,
            skipAutoRedeem: true,
          });
          return { ...freshSnap, autoRedeemEvent: entry };
        } catch {
          return { ...snap, autoRedeemEvent: entry };
        }
      }
      return { ...snap, autoRedeemEvent: entry };
    } catch (err) {
      const msg = String(err?.message || err || 'auto redeem failed').slice(0, 160);
      const entry = await this.autoRedeemHistory.record({
        ts: this.now(),
        adapterId: adapter.id,
        adapterName: adapter.name || adapter.id,
        windowId: win.id,
        windowLabel: win.label || win.id,
        windowKey,
        remainingPercent: win.remainingPercent,
        usedPercent: win.usedPercent,
        thresholdRemainingPct: rule.thresholdRemainingPct,
        cardId,
        resetType,
        requestId,
        ok: false,
        uncertain: isUncertainRedeemFailure(err),
        message: msg,
      });
      return { ...snap, autoRedeemEvent: entry };
    } finally {
      this.autoRedeemInflight.delete(windowKey);
    }
  }

  /**
   * When a quota fetch fails, write a redacted, copy-paste-ready issue report and
   * tag the error snapshot with its location. Never throws and never stores secrets.
   */
  attachIssueReport(snapshot, { adapter, matchCtx, source, trace, reason, settings, err }) {
    try {
      if (!this.issueReporter || !snapshot || !ISSUE_REPORT_STATUSES.has(snapshot.status)) return;
      if (settings && settings.issueReportEnabled === false) return;
      const report = this.issueReporter.record({
        status: snapshot.status,
        statusMessage: String(snapshot.statusMessage || err?.message || '').slice(0, 300),
        adapter: {
          id: adapter.id,
          name: adapter.name,
          kind: adapter.isDropin ? 'dropin' : (adapter.isDshDynamic ? 'dynamic' : (adapter.isCustom ? 'custom' : 'builtin')),
          protocol: adapter.protocol || '',
          dropinFile: adapter.dropinFile || '',
        },
        provider: matchCtx?.rawProviderId || matchCtx?.providerId || '',
        model: matchCtx?.modelId || '',
        credentialSource: source?.source || 'none',
        reason,
        error: err
          ? { code: err?.quotaCode || '', message: String(err?.message || '').slice(0, 200), httpStatus: err?.httpStatus ?? null }
          : null,
        trace: trace?.entries || [],
        secrets: trace?.secrets || [],
        settings,
      });
      if (report && report.path) snapshot.issueReport = report;
    } catch (error) {
      this.logger?.warn?.('dsh-quota-statusbar: failed to write issue report: %s', error?.message || error);
    }
  }

  /**
   * Explicitly redeem one reset card on behalf of the user (UI two-click confirmation only).
   * Never exposed to the Agent tool.
   */
  async redeemResetCard({
    adapterId = '',
    provider = '',
    model = '',
    cardId = '',
    resetType = '',
    grantType = '',
    requestId = '',
    confirmed = false,
    signal,
  } = {}) {
    if (confirmed !== true) {
      throw Object.assign(new Error('Reset-card redemption requires explicit user confirmation'), { statusCode: 400 });
    }
    const cleanReqId = String(requestId || '').trim();
    if (cleanReqId.length < 8 || cleanReqId.length > 128) {
      throw Object.assign(new Error('A valid idempotency requestId (8-128 chars) is required'), { statusCode: 400 });
    }
    const defaultSel = this.getDefaultModel ? this.getDefaultModel() : null;
    const effProvider = String(provider || (!adapterId ? defaultSel?.provider : '') || '').trim();
    const effModel = String(model || (!adapterId ? defaultSel?.model : '') || '').trim();
    const routed = this.resolveAdapter({ provider: effProvider, model: effModel, adapterId });
    const adapter = routed.adapter;
    if (!adapter || typeof adapter.redeemResetCard !== 'function') {
      throw Object.assign(new Error('This provider adapter does not support in-plugin reset-card redemption'), { statusCode: 400 });
    }
    const runtime = this.makeRuntime();
    const matchCtx = { providerId: canonicalDshProviderId(effProvider), rawProviderId: effProvider, modelId: effModel };
    const source = await adapter.resolveSource(runtime, { matchCtx, force: true });
    if (!source) {
      throw Object.assign(new Error('No valid credentials available for this account'), { statusCode: 401 });
    }
    const result = await adapter.redeemResetCard(runtime, source, {
      cardId: String(cardId || '').trim(),
      resetType: String(resetType || '').trim(),
      grantType: String(grantType || '').trim(),
      requestId: cleanReqId,
      signal,
    });
    this.invalidateCache(adapter.id);
    return result;
  }

  /**
   * List all registered adapters with non-secret credential & discovery metadata.
   */
  async listAdapters() {
    const runtime = this.makeRuntime();
    const settings = runtime.settings;
    const disabled = new Set(settings.disabledAdapters || []);
    const all = this.getAllAdapters();
    const out = await Promise.all(all.map(async (adapter) => {
      let sourceInfo = null;
      try {
        const detector = typeof adapter.detectSource === 'function' ? adapter.detectSource : adapter.resolveSource;
        sourceInfo = await detector.call(adapter, runtime, { matchCtx: {}, force: false });
      } catch {}

      let credPreview = null;
      if (adapter.credentialRef && this.describeCredential) {
        try {
          const info = await this.describeCredential(adapter.credentialRef);
          if (info && info.configured) {
            credPreview = {
              configured: true,
              source: info.source || 'stored',
              preview: info.preview || '••••',
            };
          }
        } catch {}
      }

      // Find any cached snapshot for this adapter
      let latestSnapshot = null;
      for (const [k, v] of this.cache.entries()) {
        if (k === adapter.id || k.startsWith(`${adapter.id}::`)) {
          if (!latestSnapshot || v.fetchedAt > latestSnapshot.fetchedAt) {
            latestSnapshot = v.snapshot;
          }
        }
      }

      return {
        id: adapter.id,
        name: adapter.name,
        shortName: adapter.shortName || adapter.name,
        category: adapter.category || 'plan',
        tier: adapter.tier || 'extensible',
        description: adapter.description || '',
        descriptionEn: adapter.descriptionEn || adapter.description || '',
        enabled: !disabled.has(adapter.id),
        isCustom: Boolean(adapter.isCustom),
        isDropin: Boolean(adapter.isDropin),
        isDshDynamic: Boolean(adapter.isDshDynamic),
        apiProtocol: adapter.apiProtocol || null,
        protocolLabel: adapter.protocolLabel || null,
        baseUrl: adapter.baseUrl || null,
        dropinFile: adapter.dropinFile || null,
        credentialRef: adapter.credentialRef || '',
        defaultEnvRefs: adapter.defaultEnvRefs || [],
        setupHintZh: adapter.setupHintZh || '',
        setupHintEn: adapter.setupHintEn || '',
        detectedSource: sourceInfo ? sourceInfo.source : null,
        hasCredential: Boolean(sourceInfo),
        supportsAutoRedeem: typeof adapter.redeemResetCard === 'function',
        storedCredential: credPreview,
        override: settings.providerOverrides?.[adapter.id] || null,
        latestStatus: latestSnapshot ? latestSnapshot.status : null,
        latestFetchedAt: latestSnapshot ? latestSnapshot.fetchedAt : null,
      };
    }));

    return {
      adapters: out,
      dropinDir: this.dropinDir,
      dropinErrors: this.dropinErrors,
      dshProviders: this.listLlmProviders ? this.listLlmProviders() : [],
      dshConfiguredProviders: this.listDshConfiguredProviders ? this.listDshConfiguredProviders() : [],
      supportedProtocols: [
        { id: 'openai-completions', label: 'OpenAI Chat Completions' },
        { id: 'openai-responses', label: 'OpenAI Responses' },
        { id: 'anthropic-messages', label: 'Anthropic Messages' },
        { id: 'google-generative-ai', label: 'Google Gemini' },
      ],
      thirdPartyCatalogCount: Object.keys(DSH_THIRD_PARTY_CATALOG).length,
    };
  }
}
