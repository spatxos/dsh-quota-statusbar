import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SettingsStore } from '../src/host/settings.js';
import { QuotaRegistryService } from '../src/host/adapters/registry.js';
import {
  enrichCodexResetCards,
  parseClaudeResetCards,
} from '../src/host/adapters/builtin-providers.js';
import { ohMyPiAdapter, parseOmpWindows, readWorkBuddyUsage, workbuddyAdapter } from '../src/host/adapters/local-tools.js';
import { SessionAnalyticsService } from '../src/host/analytics.js';
import { estimateUsageCostCny, lookupModelPricing } from '../src/host/pricing.js';
import { normalizeBigModelResetCards } from '../src/host/adapters/zcode-bigmodel.js';
import { DEFAULT_PROXY_BYPASS, isProxyBypassedHost, makeProxyAwareFetch, parseProxyBypass } from '../src/host/adapters/types.js';
import {
  createTraceScope,
  fetchJson,
  quotaTraceStorage,
  resolveFirstCredential,
  sanitizeHeadersForTrace,
  sanitizeUrlForTrace,
} from '../src/host/adapters/types.js';
import { IssueReporter, buildIssueReport, formatPreview } from '../src/host/issue-report.js';
import {
  extractGroups as extractAntigravityGroups,
  extractProject as extractAntigravityProject,
  parseTokenPayload as parseAntigravityTokenPayload,
  resetTokenCache as resetAntigravityTokenCache,
} from '../src/host/adapters/antigravity.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function jsonRes(obj, status = 200, headers = {}) {
  const hdr = new Map(Object.entries(headers));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => hdr.get(k) ?? hdr.get(k.toLowerCase()) ?? null },
    text: async () => (typeof obj === 'string' ? obj : JSON.stringify(obj)),
  };
}

async function makeTempDir(prefix) {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}

test('Gemini & Claude & Grok API keys NEVER trigger OAuth network calls (even with non-AIza / custom tokens)', async () => {
  const dir = await makeTempDir('dqs-mat-nokeyleak-');
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    await store.update({ localCliAutoDiscovery: false });
    const networkCalls = [];
    const trackingFetch = async (url) => {
      networkCalls.push(url);
      throw new Error(`Unexpected outbound fetch to ${url}`);
    };

    const reg = new QuotaRegistryService({
      settingsStore: store,
      fetchImpl: trackingFetch,
      getProviderTelemetry: async () => ({ todayTokens: 12000, todayRequests: 3, totalTokens: 12000, totalRequests: 3, avgTps: 88.5, avgTtftMs: 900, cacheHitPercent: 75 }),
      env: {
        // Deliberately non-AIza token to prove Gemini never misclassifies GOOGLE_API_KEY as OAuth!
        GOOGLE_API_KEY: 'custom-proxy-or-vertex-style-key-without-AIza-prefix',
        ANTHROPIC_API_KEY: 'custom-non-sk-ant-api-token',
        XAI_API_KEY: 'xai-test-key',
      },
    });

    const gem = await reg.getQuota({ provider: 'google', model: 'gemini-2.5-pro', reason: 'manual' });
    assert.equal(gem.snapshot.status, 'telemetry');
    assert.equal(gem.snapshot.telemetry.protocolLabel, 'Google Gemini');

    const claude = await reg.getQuota({ provider: 'anthropic', model: 'claude-sonnet-4', reason: 'manual' });
    assert.equal(claude.snapshot.status, 'telemetry');
    assert.equal(claude.snapshot.telemetry.protocolLabel, 'Anthropic Messages');

    const grok = await reg.getQuota({ provider: 'xai', model: 'grok-4', reason: 'manual' });
    assert.equal(grok.snapshot.status, 'telemetry');

    assert.equal(networkCalls.length, 0, `Expected 0 network calls for API-key-only providers, got: ${networkCalls.join(', ')}`);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('All OAuth & Plan/Balance built-in adapters parse real shapes and handle 401/429/500/parse errors cleanly', async () => {
  const dir = await makeTempDir('dqs-mat-all17-');
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    await store.update({ localCliAutoDiscovery: false, zcodeCredentialsFallback: false });

    const mockCalls = [];
    const mockFetch = async (url, init = {}) => {
      mockCalls.push({ url: String(url), init });
      if (url === 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota') {
        return jsonRes({ buckets: [{ modelId: 'gemini-2.5-pro', remainingFraction: 0.72, resetTime: '2026-12-13T08:00:00Z' }] });
      }
      // Claude answers /usage with query flags: cedar_ember=1 adds limit-reset grants, at_wall=1 the weekly session reset
      if (String(url).startsWith('https://api.anthropic.com/api/oauth/usage')) {
        if (String(url).includes('at_wall=1')) {
          return jsonRes({ juniper_tide: { eligible: true, in_experiment: true, arm: 'reset', available: true, next_available_at: null, weekly_resets_at: '2026-12-14T00:00:00Z', resets_per_week: 1 } });
        }
        return jsonRes({
          five_hour: { utilization: 28.5, resets_at: '2026-12-13T05:00:00Z' },
          seven_day: { utilization: 61.2, resets_at: '2026-12-18T00:00:00Z' },
          seven_day_oauth_apps: { utilization: 4, resets_at: '2026-12-18T00:00:00Z' },
          cedar_ember: {
            eligible: true, ineligible_reason: null, at_limit: false, next_grant_id: 'grant-live', cooldown_until: null,
            grants: [
              { id: 'grant-live', resets_total: 1, resets_left: 1, starts_at: new Date(Date.now() - 86_400_000).toISOString(), ends_at: new Date(Date.now() + 7 * 86_400_000).toISOString(), clears: ['five_hour', 'seven_day'], paused: false, usable_now: true, use_requires_limit: false },
              { id: 'grant-expired', resets_total: 1, resets_left: 1, starts_at: new Date(Date.now() - 40 * 86_400_000).toISOString(), ends_at: new Date(Date.now() - 30 * 86_400_000).toISOString(), clears: ['five_hour'], paused: false },
              { id: 'grant-paused', resets_total: 1, resets_left: 1, starts_at: new Date(Date.now() - 86_400_000).toISOString(), ends_at: new Date(Date.now() + 7 * 86_400_000).toISOString(), clears: ['weekly'], paused: true },
            ],
          },
        });
      }
      if (url === 'https://chatgpt.com/backend-api/wham/usage') {
        return jsonRes({
          plan_type: 'pro',
          rate_limit: {
            primary_window: { used_percent: 15, limit_window_seconds: 18000, reset_after_seconds: 3600 },
            secondary_window: { used_percent: 42, reset_after_seconds: 86400 },
          },
        });
      }
      if (url === 'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains') {
        return jsonRes({
          base_resp: { status_code: 0 },
          model_remains: [{ model_name: 'general', current_interval_remaining_percent: 65, current_weekly_status: 1, current_weekly_remaining_percent: 80, end_time: 1797100000 }],
        });
      }
      if (url === 'https://api.kimi.com/coding/v1/usages') {
        return jsonRes({
          usages: {
            limit_5h: { used_ratio: 0.35, reset_time: '2026-12-13T05:00:00Z' },
            limit_7d: { used_ratio: 0.55, reset_time: '2026-12-18T00:00:00Z' },
          },
        });
      }
      if (url === 'https://api.github.com/copilot_internal/user') {
        return jsonRes({
          copilot_plan: 'pro',
          quota_reset_date_utc: '2027-01-01T00:00:00Z',
          quota_snapshots: { premium_interactions: { unlimited: false, percent_remaining: 78.5, entitlement: 300, remaining: 235 } },
        });
      }
      if (url === 'https://api.siliconflow.cn/v1/user/info') {
        return jsonRes({ data: { totalBalance: '45.60', chargeBalance: '40.00', balance: '5.60' } });
      }
      if (url === 'https://opencode.ai/console/api/go/status') {
        return jsonRes({
          access: {
            endsAt: '2027-01-01T00:00:00Z',
            meters: {
              fiveHour: { limitMicroCents: 200000000, usedMicroCents: 50000000, resetsAt: '2026-12-13T06:00:00Z' },
              week: { limitMicroCents: 1000000000, usedMicroCents: 400000000, resetsAt: '2026-12-18T00:00:00Z' },
            },
          },
        });
      }
      return jsonRes({ error: 'unexpected' }, 404);
    };

    const reg = new QuotaRegistryService({
      settingsStore: store,
      fetchImpl: mockFetch,
      env: {
        GEMINI_OAUTH_TOKEN: 'ya29.oauth-token',
        ANTHROPIC_OAUTH_TOKEN: 'oat-claude-token',
        CODEX_OAUTH_TOKEN: 'eyJ-codex-token',
        MINIMAX_CN_API_KEY: 'sk-mm-cn',
        KIMI_CODING_API_KEY: 'sk-kimi',
        COPILOT_GITHUB_TOKEN: 'gho_copilot',
        SILICONFLOW_API_KEY: 'sk-sf',
        OPENCODE_API_KEY: 'sk-oc',
      },
    });

    const gem = await reg.getQuota({ provider: 'google', model: 'gemini-2.5-pro', reason: 'manual' });
    assert.equal(gem.snapshot.status, 'ok');
    assert.equal(gem.snapshot.windows[0].remainingPercent, 72);

    const claude = await reg.getQuota({ provider: 'anthropic', model: 'claude-sonnet-4', reason: 'manual' });
    assert.equal(claude.snapshot.status, 'ok');
    assert.equal(claude.snapshot.windows[0].usedPercent, 28.5);
    assert.equal(claude.snapshot.windows[1].usedPercent, 61.2);
    assert.deepEqual(claude.snapshot.windows.map((w) => w.id), ['fiveHour', 'weekly', 'weeklyOauthApps']);
    // Limit resets: one live grant (5h + weekly) plus the renewable weekly session reset; expired and paused grants do not count
    assert.deepEqual(
      (({ available, fiveHourAvailable, weeklyAvailable }) => ({ available, fiveHourAvailable, weeklyAvailable }))(claude.snapshot.resetCards),
      { available: 2, fiveHourAvailable: 2, weeklyAvailable: 1 },
    );
    assert.deepEqual(claude.snapshot.resetCards.cards.map((c) => c.id), ['grant-live', 'juniper_tide']);
    assert.ok(claude.snapshot.resetCards.nextExpireAt > Date.now());
    // The documented client user agent is what makes Anthropic evaluate reset grants
    const claudeCalls = mockCalls.filter((c) => String(c.url).startsWith('https://api.anthropic.com/api/oauth/usage'));
    assert.ok(claudeCalls.some((c) => String(c.url).includes('cedar_ember=1')));
    assert.ok(claudeCalls.every((c) => /^claude-cli\//.test(String(c.init?.headers?.['user-agent'] || ''))));

    const codex = await reg.getQuota({ provider: 'openai-codex', model: 'gpt-5-codex', reason: 'manual' });
    assert.equal(codex.snapshot.status, 'ok');
    assert.equal(codex.snapshot.windows[0].usedPercent, 15);
    assert.equal(codex.snapshot.windows[1].usedPercent, 42);

    const mm = await reg.getQuota({ provider: 'minimax-cn', model: 'MiniMax-M1', reason: 'manual' });
    assert.equal(mm.snapshot.status, 'ok');
    assert.equal(mm.snapshot.windows[0].usedPercent, 35);
    assert.equal(mm.snapshot.windows[1].usedPercent, 20);

    const kimi = await reg.getQuota({ provider: 'kimi-coding', model: 'kimi-k2', reason: 'manual' });
    assert.equal(kimi.snapshot.status, 'ok');
    assert.equal(kimi.snapshot.windows[0].usedPercent, 35);
    assert.equal(kimi.snapshot.windows[1].usedPercent, 55);

    const cop = await reg.getQuota({ provider: 'github-copilot', model: 'copilot', reason: 'manual' });
    assert.equal(cop.snapshot.status, 'ok');
    assert.equal(cop.snapshot.windows[0].remainingPercent, 78.5);

    const sf = await reg.getQuota({ provider: 'siliconflow', model: 'qwen', reason: 'manual' });
    assert.equal(sf.snapshot.status, 'ok');
    assert.equal(sf.snapshot.balance.amount, 45.6);
    assert.equal(sf.snapshot.balance.parts.length, 2);

    const oc = await reg.getQuota({ provider: 'opencode-go', model: 'm', reason: 'manual' });
    assert.equal(oc.snapshot.status, 'ok');
    assert.equal(oc.snapshot.windows[0].usedPercent, 25);
    assert.equal(oc.snapshot.windows[1].usedPercent, 40);

    // Error handling: 401 -> auth_failed, 429 -> rate_limited, 500 -> preserves stale ok cache!
    const regErr = new QuotaRegistryService({
      settingsStore: store,
      env: { SILICONFLOW_API_KEY: 'sk-sf' },
      fetchImpl: async () => jsonRes({ error: 'unauthorized' }, 401),
    });
    const authFail = await regErr.getQuota({ provider: 'siliconflow', model: 'm', reason: 'manual' });
    assert.equal(authFail.snapshot.status, 'auth_failed');

    let failNext = false;
    const regStale = new QuotaRegistryService({
      settingsStore: store,
      env: { SILICONFLOW_API_KEY: 'sk-sf' },
      fetchImpl: async () => (failNext ? jsonRes({ error: 'down' }, 500) : jsonRes({ data: { totalBalance: '12.00' } })),
    });
    const ok1 = await regStale.getQuota({ provider: 'siliconflow', model: 'm', reason: 'manual' });
    assert.equal(ok1.snapshot.status, 'ok');
    failNext = true;
    const stale2 = await regStale.getQuota({ provider: 'siliconflow', model: 'm', reason: 'manual' });
    assert.equal(stale2.snapshot.status, 'ok');
    assert.equal(stale2.snapshot.stale, true);
    assert.equal(stale2.snapshot.balance.amount, 12);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('Non-official override.baseUrl NEVER sends DSH provider keys to third-party hosts', async () => {
  const dir = await makeTempDir('dqs-mat-override-');
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    await store.update({
      zcodeCredentialsFallback: false,
      localCliAutoDiscovery: false,
      providerOverrides: {
        'zcode-bigmodel': { baseUrl: 'https://third-party.example.com' },
        deepseek: { baseUrl: 'https://third-party.example.com' },
      },
    });
    const seenUrls = [];
    const reg = new QuotaRegistryService({
      settingsStore: store,
      fetchImpl: async (url) => { seenUrls.push(url); return jsonRes({}, 200); },
      env: {
        ZAI_CODING_CN_API_KEY: 'secret-dsh-glm-key',
        DEEPSEEK_API_KEY: 'secret-dsh-ds-key',
      },
    });

    const z = await reg.getQuota({ provider: 'zai-coding-cn', model: 'GLM-5.4', reason: 'manual' });
    assert.equal(z.snapshot.status, 'unconfigured');
    const ds = await reg.getQuota({ provider: 'deepseek-official', model: 'deepseek-chat', reason: 'manual' });
    assert.equal(ds.snapshot.status, 'unconfigured');
    assert.equal(seenUrls.length, 0, 'DSH keys must never be sent to non-official override.baseUrl');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('Pricing estimator and multi-turn analytics (recentTurns + sessionTurns + fail-closed scope)', async () => {
  const pGlm = lookupModelPricing('GLM-5.4');
  assert.equal(pGlm.isFallback, false);
  const pUnknown = lookupModelPricing('totally-unknown-custom-model');
  assert.equal(pUnknown.isFallback, true);

  const cost = estimateUsageCostCny({ model: 'GLM-5.4', uncachedInput: 100_000, cacheRead: 500_000, output: 10_000 });
  // 0.1*5 + 0.5*1 + 0.01*20 = 0.5 + 0.5 + 0.2 = 1.2 CNY
  assert.equal(cost.costCny, 1.2);
  assert.equal(cost.isFallback, false);

  const dir = await makeTempDir('dqs-mat-turns-');
  const sessDir = path.join(dir, '--proj--', 'session-turns-1');
  await fsp.mkdir(sessDir, { recursive: true });
  try {
    const baseMs = new Date(2026, 11, 12, 15, 30, 0).getTime();
    const lines = [
      JSON.stringify({ type: 'session', version: 4, id: 'session-turns-1', createdAt: baseMs, cwd: 'D:\\Projects\\t' }),
      JSON.stringify({ type: 'request/header', time: baseMs + 10, data: { header: { config: { provider: 'zai-coding-cn', model: 'GLM-5.4' } } } }),
      // Turn 1, Step 1 (100 t/s)
      JSON.stringify({ type: 'step/start', time: baseMs + 100, data: { turn: 1, step: 1 } }),
      JSON.stringify({
        type: 'assistant/message',
        time: baseMs + 3100,
        data: { turn: 1, step: 1, usage: { inputTokens: 10000, cacheReadTokens: 90000, outputTokens: 200, totalTokens: 100200 }, stream: [{ type: 'text-chunks', time0: baseMs + 1100, texts: ['a'] }] },
      }),
      // Turn 1, Step 2 (200 t/s)
      JSON.stringify({ type: 'step/start', time: baseMs + 3200, data: { turn: 1, step: 2 } }),
      JSON.stringify({
        type: 'assistant/message',
        time: baseMs + 5700,
        data: { turn: 1, step: 2, usage: { inputTokens: 5000, cacheReadTokens: 95000, outputTokens: 400, totalTokens: 100400 }, stream: [{ type: 'text-chunks', time0: baseMs + 3700, texts: ['b'] }] },
      }),
    ].join('\n') + '\n';
    await fsp.writeFile(path.join(sessDir, 'session.v4.jsonl'), lines, 'utf8');

    const svc = new SessionAnalyticsService({ sessionsDir: dir, now: () => baseMs + 10_000 });
    const dock = await svc.getDockSummary({ sessionId: 'session-turns-1', fresh: true });
    assert.ok(dock.sessionTurns['1']);
    assert.equal(dock.sessionTurns['1'].segments, 2);
    assert.equal(dock.sessionTurns['1'].peakTps, 200);
    assert.equal(dock.sessionTurns['1'].avgTps, 150); // 600 tokens / 4s = 150 t/s
    assert.equal(dock.sessionTurns['1'].ttftMs, 1000);
    assert.ok(dock.sessionTurns['1'].estCostCny > 0);

    const an = await svc.getAnalytics({ scope: 'all', range: 'recent' });
    assert.equal(an.recentTurns.length, 1);
    assert.equal(an.recentTurns[0].tps, 150);
    assert.equal(an.summary.peakTurnTps, 150);

    // Fail-closed: scope='session' with empty sessionId must return 0 turns (never leak global sessions)
    const emptyScoped = await svc.getAnalytics({ scope: 'session', range: 'all', sessionId: '' });
    assert.equal(emptyScoped.summary.requests, 0);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('Explicit adapterId test NEVER inherits default provider key (zero cross-adapter credential leakage across all 17 built-in adapters)', async () => {
  const dir = await makeTempDir('dqs-mat-crosskey-');
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    await store.update({ localCliAutoDiscovery: false, zcodeCredentialsFallback: false });
    const leakedUrls = [];
    const reg = new QuotaRegistryService({
      settingsStore: store,
      getDefaultModel: () => ({ provider: 'zai-coding-cn', model: 'GLM-5.4' }),
      getDshProviderProfile: (id) => (id === 'zai-coding-cn'
        ? { provider: 'zai-coding-cn', apiKeyEnv: 'ZAI_CODING_CN_API_KEY' }
        : null),
      fetchImpl: async (url) => { leakedUrls.push(url); return jsonRes({}, 200); },
      env: { ZAI_CODING_CN_API_KEY: 'sk-only-for-zcode-never-others' },
    });

    const otherAdapters = reg.getAllAdapters().filter((a) => a.id !== 'zcode-bigmodel');
    assert.ok(otherAdapters.length >= 16);
    for (const adapter of otherAdapters) {
      // Test BOTH without provider (like Settings "Test") AND with unrelated provider (like popover peek while on GLM-5.4)
      const r1 = await reg.getQuota({ adapterId: adapter.id, reason: 'manual' });
      assert.equal(r1.snapshot.status, 'unconfigured', `${adapter.id} (no provider) must be unconfigured, got ${r1.snapshot.status} from ${r1.snapshot.source}`);
      const r2 = await reg.getQuota({ adapterId: adapter.id, provider: 'zai-coding-cn', model: 'GLM-5.4', reason: 'manual' });
      assert.equal(r2.snapshot.status, 'unconfigured', `${adapter.id} (peek while on zai-coding-cn) must be unconfigured, got ${r2.snapshot.status} from ${r2.snapshot.source}`);
    }
    assert.equal(leakedUrls.length, 0, `ZAI_CODING_CN_API_KEY leaked to outbound URLs: ${leakedUrls.join(', ')}`);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('OAuth tier differentiation (Codex Plus vs Pro weekly-only, Copilot Pro+) and BigModel/Custom reset cards', async () => {
  const dir = await makeTempDir('dqs-mat-tiers-');
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    await store.update({ localCliAutoDiscovery: false, zcodeCredentialsFallback: false });

    // 1. Codex Plus: 5h (18000s) + 7d (604800s)
    const regPlus = new QuotaRegistryService({
      settingsStore: store,
      env: { CODEX_OAUTH_TOKEN: 'tok-plus' },
      fetchImpl: async () => jsonRes({
        plan_type: 'plus',
        rate_limit: {
          primary_window: { used_percent: 22, limit_window_seconds: 18000, reset_after_seconds: 7200 },
          secondary_window: { used_percent: 61, limit_window_seconds: 604800, reset_after_seconds: 172800 },
        },
      }),
    });
    const plus = await regPlus.getQuota({ provider: 'openai-codex', model: 'gpt-5-codex', reason: 'manual' });
    assert.equal(plus.snapshot.plan.tier, 'plus');
    assert.equal(plus.snapshot.plan.tierLabel, 'Plus');
    assert.equal(plus.snapshot.windows.length, 2);
    assert.equal(plus.snapshot.windows[0].id, 'fiveHour');
    assert.equal(plus.snapshot.windows[0].shortLabel, '5时');
    assert.equal(plus.snapshot.windows[1].id, 'weekly');
    assert.equal(plus.snapshot.windows[1].shortLabel, '7天');

    // 2. Codex Pro: weekly-only (604800s in primary_window, secondary_window: null) + extra credits
    const regPro = new QuotaRegistryService({
      settingsStore: store,
      env: { CODEX_OAUTH_TOKEN: 'tok-pro' },
      fetchImpl: async () => jsonRes({
        plan_type: 'pro',
        rate_limit: {
          primary_window: { used_percent: 44, limit_window_seconds: 604800, reset_after_seconds: 259200 },
          secondary_window: null,
        },
        credits: { has_credits: true, unlimited: false, balance: '18.50' },
      }),
    });
    const pro = await regPro.getQuota({ provider: 'openai-codex', model: 'gpt-5-codex', reason: 'manual' });
    assert.equal(pro.snapshot.plan.tier, 'pro');
    assert.equal(pro.snapshot.plan.tierLabel, 'Pro');
    assert.equal(pro.snapshot.windows.length, 1);
    assert.equal(pro.snapshot.windows[0].id, 'weekly');
    assert.equal(pro.snapshot.windows[0].shortLabel, '7天'); // NOT "168时"!
    assert.equal(pro.snapshot.balance.amount, 18.5);

    // 3. BigModel reset cards: both available & recently expired cards normalized cleanly
    const nowMs = Date.UTC(2026, 11, 13, 2, 0, 0); // 2026-12-13 10:00 UTC+8
    const rc = normalizeBigModelResetCards({
      code: 200,
      success: true,
      data: {
        lastFiveHourResetTime: '2026-12-11 20:00:00',
        lastWeekResetTime: null,
        fiveHourResets: [
          { recordId: 1, grantType: 'DIRECT', expireTime: '2026-12-12 19:32:30', available: false },
          { recordId: 2, grantType: 'ACTIVITY', expireTime: '2026-12-20 23:59:59', available: true },
          { recordId: 3, grantType: 'DIRECT', expireTime: '2026-12-25 23:59:59', available: true },
        ],
        weekResets: [
          { recordId: 4, grantType: 'DIRECT', expireTime: '2026-12-30 23:59:59', available: true },
        ],
      },
    }, nowMs);
    assert.equal(rc.available, 3);
    assert.equal(rc.fiveHourAvailable, 2);
    assert.equal(rc.weeklyAvailable, 1);
    assert.equal(rc.recentExpiredCount, 1);
    assert.ok(rc.nextExpireAt > nowMs);
    assert.equal(rc.lastFiveHourReset, '2026-12-11 20:00:00');

    // 4. Copilot Pro+ tier badge
    const regCop = new QuotaRegistryService({
      settingsStore: store,
      env: { COPILOT_GITHUB_TOKEN: 'gho_pro_plus' },
      fetchImpl: async () => jsonRes({
        copilot_plan: 'pro_plus',
        quota_reset_date_utc: '2027-01-01T00:00:00Z',
        quota_snapshots: { premium_interactions: { unlimited: false, percent_remaining: 90, entitlement: 1500, remaining: 1350 } },
      }),
    });
    const cop = await regCop.getQuota({ provider: 'github-copilot', model: 'copilot', reason: 'manual' });
    assert.equal(cop.snapshot.plan.tierLabel, 'Pro+');

    // 5. Custom HTTP JSON adapter supports planTier & resetCardsAvailable
    await store.update({
      customAdapters: [{
        id: 'tier-relay',
        name: 'Tier Relay',
        protocol: 'json',
        kind: 'plan',
        matchPattern: 'tier-relay',
        url: 'https://tier-relay.example.com/quota',
        credentialRef: 'QUOTA_CUSTOM_TIER_KEY',
        paths: { fiveHourUsed: 'data.u5', planName: 'data.plan', planTier: 'data.tier', resetCardsAvailable: 'data.cards' },
      }],
    });
    const regCust = new QuotaRegistryService({
      settingsStore: store,
      env: { QUOTA_CUSTOM_TIER_KEY: 'sk-tier' },
      fetchImpl: async () => jsonRes({ data: { u5: 30, plan: 'Relay Max', tier: 'Max', cards: 2 } }),
    });
    const cust = await regCust.getQuota({ provider: 'tier-relay', model: 'm', reason: 'manual' });
    assert.equal(cust.snapshot.plan.tierLabel, 'Max');
    assert.equal(cust.snapshot.resetCards.available, 2);

    // 6. Codex Free real payload: 30-day (2592000s) monthly window + native rate_limit_reset_credits
    const regFree = new QuotaRegistryService({
      settingsStore: store,
      env: { CODEX_OAUTH_TOKEN: 'tok-free' },
      fetchImpl: async () => jsonRes({
        plan_type: 'free',
        rate_limit: {
          primary_window: { used_percent: 12, limit_window_seconds: 2592000, reset_after_seconds: 2592000, reset_at: 1799744126 },
          secondary_window: null,
        },
        rate_limit_reset_credits: { available_count: 2, applicable_available_count: 1 },
      }),
    });
    const freeCodex = await regFree.getQuota({ provider: 'openai-codex', model: 'gpt-5-codex', reason: 'manual' });
    assert.equal(freeCodex.snapshot.plan.tierLabel, 'Free');
    assert.equal(freeCodex.snapshot.windows[0].id, 'monthly');
    assert.equal(freeCodex.snapshot.windows[0].shortLabel, '月度');
    assert.equal(freeCodex.snapshot.resetCards.available, 1);

    // 7. MiniMax HTTP 200 + base_resp.status_code=1004 must classify as auth_failed (not parse_error fallback!)
    let mmCalls = 0;
    const regMmAuth = new QuotaRegistryService({
      settingsStore: store,
      env: { MINIMAX_CN_API_KEY: 'bad-key' },
      fetchImpl: async () => {
        mmCalls += 1;
        return jsonRes({ base_resp: { status_code: 1004, status_msg: 'cookie is missing, log in again' } });
      },
    });
    const mmErr = await regMmAuth.getQuota({ provider: 'minimax-cn', model: 'MiniMax-M1', reason: 'manual' });
    assert.equal(mmErr.snapshot.status, 'auth_failed');
    assert.match(mmErr.snapshot.statusMessage, /1004/);
    assert.equal(mmCalls, 1, 'an invalid key must not be fanned out to the remaining official hosts');

    // 8. SiliconFlow HTTP 410 Gone degrades cleanly to telemetry instead of throwing network_error
    const regSf410 = new QuotaRegistryService({
      settingsStore: store,
      env: { SILICONFLOW_API_KEY: 'sk-sf-global' },
      getProviderTelemetry: async () => ({ todayTokens: 5000, todayRequests: 2, totalTokens: 5000, totalRequests: 2, avgTps: 90, avgTtftMs: 800, cacheHitPercent: 60 }),
      fetchImpl: async () => jsonRes({ code: 20092, message: 'This endpoint is deprecated and is no longer available.' }, 410),
    });
    const sf410 = await regSf410.getQuota({ provider: 'siliconflow', model: 'qwen', reason: 'manual' });
    assert.equal(sf410.snapshot.status, 'telemetry');
    assert.match(sf410.snapshot.statusMessage, /410/);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('Real loopback HTTP server end-to-end test for NewAPI, Sub2API, and CPA over live TCP sockets', async () => {
  const dir = await makeTempDir('dqs-mat-realsock-');
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/newapi/api/status') {
      res.end(JSON.stringify({ success: true, data: { quota_per_unit: 500000, currency: 'USD' } }));
      return;
    }
    if (req.url === '/newapi/api/usage/token') {
      if (req.headers.authorization !== 'Bearer sk-live-newapi') { res.statusCode = 401; res.end('{}'); return; }
      res.end(JSON.stringify({ code: true, data: { object: 'token_usage', name: 'LiveTok', total_granted: 5000000, total_used: 1500000, total_available: 3500000, unlimited_quota: false, expires_at: 0 } }));
      return;
    }
    if (req.url === '/sub2/v1/usage') {
      res.end(JSON.stringify({ isValid: true, mode: 'quota_limited', unit: 'USD', rate_limits: [{ window: '5h', limit: 10, used: 2.5, remaining: 7.5, unit: 'USD' }] }));
      return;
    }
    if (req.url === '/cpa/quota/credentials') {
      res.end(JSON.stringify({ items: [{ provider: 'claude', windows: [{ window: '5h', used_percent: 40 }] }] }));
      return;
    }
    res.statusCode = 404;
    res.end('{"error":"not found"}');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    await store.update({
      customAdapters: [
        { id: 'sock-newapi', name: 'Sock NewAPI', protocol: 'newapi', matchPattern: 'sock-newapi', url: `http://127.0.0.1:${port}/newapi/v1`, credentialRef: 'QUOTA_CUSTOM_SOCK_NEWAPI' },
        { id: 'sock-sub2', name: 'Sock Sub2', protocol: 'sub2api', matchPattern: 'sock-sub2', url: `http://127.0.0.1:${port}/sub2`, credentialRef: 'QUOTA_CUSTOM_SOCK_SUB2' },
        { id: 'sock-cpa', name: 'Sock CPA', protocol: 'cpa', matchPattern: 'sock-cpa', url: `http://127.0.0.1:${port}/cpa`, credentialRef: 'QUOTA_CUSTOM_SOCK_CPA' },
      ],
    });
    const reg = new QuotaRegistryService({
      settingsStore: store,
      env: { QUOTA_CUSTOM_SOCK_NEWAPI: 'sk-live-newapi', QUOTA_CUSTOM_SOCK_SUB2: 'sk-sub2' },
    });

    const r1 = await reg.getQuota({ provider: 'sock-newapi', model: 'gpt-5', reason: 'manual' });
    assert.equal(r1.snapshot.status, 'ok');
    assert.equal(r1.snapshot.balance.amount, 7);
    assert.equal(r1.snapshot.windows[0].usedPercent, 30);

    const r2 = await reg.getQuota({ provider: 'sock-sub2', model: 'claude', reason: 'manual' });
    assert.equal(r2.snapshot.status, 'ok');
    assert.equal(r2.snapshot.windows[0].usedPercent, 25);

    const r3 = await reg.getQuota({ provider: 'sock-cpa', model: 'claude-sonnet-4', reason: 'manual' });
    assert.equal(r3.snapshot.status, 'ok');
    assert.equal(r3.snapshot.windows[0].usedPercent, 40);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('MiniMax: no-plan keys get a clear telemetry / Admin-balance state and real M Plan shapes parse per model', async () => {
  const dir = await makeTempDir('dqs-mat-minimax-');
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    await store.update({ localCliAutoDiscovery: false, zcodeCredentialsFallback: false });
    const seen = [];
    // Exact payload returned by all six official endpoints for a valid pay-as-you-go key (observed live).
    const NO_PLAN = { model_remains: null, base_resp: { status_code: 2062, status_msg: 'no active token plan subscription' } };

    // 1. Valid key without M Plan → telemetry + explanation, short-circuited after ONE request
    const regNoPlan = new QuotaRegistryService({
      settingsStore: store,
      env: { MINIMAX_CN_API_KEY: 'sk-mm-payg' },
      getProviderTelemetry: async () => ({ todayTokens: 1234, todayRequests: 3, totalTokens: 9999, totalRequests: 9, avgTps: 42, avgTtftMs: 650, cacheHitPercent: 11 }),
      fetchImpl: async (url, init) => {
        seen.push(String(url));
        if (init?.headers?.authorization !== 'Bearer sk-mm-payg') return jsonRes({}, 401);
        return jsonRes(NO_PLAN);
      },
    });
    const noPlan = await regNoPlan.getQuota({ provider: 'minimax-cn', model: 'MiniMax-M2.5', reason: 'manual' });
    assert.equal(noPlan.snapshot.adapterId, 'minimax');
    assert.equal(noPlan.snapshot.status, 'telemetry');
    assert.equal(noPlan.snapshot.windows.length, 0, 'a key without a plan must never render a (fake) window');
    assert.match(noPlan.snapshot.statusMessage, /未订阅 M Plan/);
    assert.match(noPlan.snapshot.statusMessage, /2062/);
    assert.match(noPlan.snapshot.statusMessage, /no active token plan subscription/);
    assert.equal(noPlan.snapshot.telemetry.todayTokens, 1234);
    assert.equal(noPlan.snapshot.telemetry.baseHost, 'api.minimaxi.com');
    assert.equal(seen.length, 1, 'account-level answer must short-circuit the remaining official endpoints');

    // 2. Global site + Admin Key → pay-as-you-go wallet; each key only ever reaches its own official endpoint
    seen.length = 0;
    const regAdmin = new QuotaRegistryService({
      settingsStore: store,
      env: { MINIMAX_API_KEY: 'sk-mm-global', MINIMAX_IO_ADMIN_API_KEY: 'adm-global' },
      fetchImpl: async (url, init) => {
        seen.push(String(url));
        const auth = init?.headers?.authorization;
        if (String(url) === 'https://api.minimax.io/v1/admin/balance') {
          return auth === 'Bearer adm-global'
            ? jsonRes({ group_id: '1', available_amount: '-7.30', cash_balance: '0.00', voucher_balance: '2.00', overdraft_limit: '3.00', owed_amount: '12.30', currency: 'USD', balance_as_of: 1793548800 })
            : jsonRes({ error: { code: 'invalid_api_key' } }, 401);
        }
        return auth === 'Bearer sk-mm-global' ? jsonRes(NO_PLAN) : jsonRes({}, 401);
      },
    });
    const wallet = await regAdmin.getQuota({ provider: 'minimax', model: 'MiniMax-M2', reason: 'manual' });
    assert.equal(wallet.snapshot.status, 'ok');
    assert.equal(wallet.snapshot.kind, 'balance');
    assert.equal(wallet.snapshot.balance.amount, -7.3);
    assert.equal(wallet.snapshot.balance.currency, 'USD');
    assert.equal(wallet.snapshot.plan.tierLabel, 'PAYG');
    assert.deepEqual(seen, [
      'https://api.minimax.io/v1/api/openplatform/coding_plan/remains',
      'https://api.minimax.io/v1/admin/balance',
    ]);

    // 3. Admin Key of the wrong type (403 token_type_mismatch) still degrades to telemetry and says why
    const regBadAdmin = new QuotaRegistryService({
      settingsStore: store,
      env: { MINIMAX_CN_API_KEY: 'sk-mm-payg', MINIMAX_ADMIN_API_KEY: 'not-an-admin-key' },
      getProviderTelemetry: async () => null,
      fetchImpl: async (url) => (String(url).endsWith('/v1/admin/balance')
        ? jsonRes({ error: { type: 'permission_error', code: 'token_type_mismatch' } }, 403)
        : jsonRes({ base_resp: { status_code: 2057, status_msg: 'not m plan key' } })),
    });
    const badAdmin = await regBadAdmin.getQuota({ provider: 'minimax-cn', model: 'MiniMax-M2', reason: 'manual' });
    assert.equal(badAdmin.snapshot.status, 'telemetry');
    assert.match(badAdmin.snapshot.statusMessage, /2057/);
    assert.match(badAdmin.snapshot.note, /403/);

    // 4. Token Plan shape (percent STRINGS + weekly timestamps); primary endpoint gone (404) → alternate official host
    const expireMs = Date.UTC(2027, 0, 15, 4, 0, 0);
    const expireDate = new Date(expireMs);
    const expireLocal = `${expireDate.getFullYear()}-${String(expireDate.getMonth() + 1).padStart(2, '0')}-${String(expireDate.getDate()).padStart(2, '0')}`;
    const regToken = new QuotaRegistryService({
      settingsStore: store,
      env: { MINIMAX_CN_API_KEY: 'sk-mm-plan' },
      fetchImpl: async (url) => (String(url) === 'https://www.minimaxi.com/v1/token_plan/remains'
        ? jsonRes({
            base_resp: { status_code: 0, status_msg: 'success' },
            data: {
              plan: { plan_type: 'starter', expire_time: expireMs },
              model_remains: [{
                model_name: 'general',
                start_time: 1793882204091,
                end_time: 1793900204091,
                current_interval_used_percent: '19%',
                weekly_start_time: 1793783898054,
                weekly_end_time: 1794388698054,
                current_weekly_used_percent: '29%',
              }],
            },
          })
        : jsonRes({ error: 'not found' }, 404)),
    });
    const token = await regToken.getQuota({ provider: 'minimax-cn', model: 'MiniMax-M2.5', reason: 'manual' });
    assert.equal(token.snapshot.status, 'ok');
    assert.deepEqual(token.snapshot.windows.map((w) => [w.id, w.usedPercent, w.resetsAt]), [
      ['fiveHour', 19, 1793900204091],
      ['weekly', 29, 1794388698054],
    ]);
    assert.equal(token.snapshot.plan.tierLabel, 'Starter');
    assert.equal(token.snapshot.plan.validEnd, expireLocal);

    // 5. Coding Plan count shape with zero-total speech / video rows listed FIRST → the chat row wins, never "100% used"
    const codingBody = {
      base_resp: { status_code: 0 },
      model_remains: [
        { model_name: 'speech-02', current_interval_total_count: 0, current_interval_usage_count: 0 },
        { model_name: 'MiniMax-M2', current_interval_total_count: 1000, current_interval_usage_count: 250 },
        { model_name: 'MiniMax-M2.5', current_interval_total_count: 2000, current_interval_usage_count: 100 },
        { model_name: 'video-01', current_interval_total_count: 0 },
      ],
    };
    const regCoding = new QuotaRegistryService({
      settingsStore: store,
      env: { MINIMAX_CN_API_KEY: 'sk-mm-plan' },
      fetchImpl: async (url) => (String(url).endsWith('/coding_plan/remains') ? jsonRes(codingBody) : jsonRes({}, 404)),
    });
    const active = await regCoding.getQuota({ provider: 'minimax-cn', model: 'MiniMax-M2.5', reason: 'manual' });
    // MiniMax quirk: current_interval_usage_count is REMAINING count (100 left of 2000 → 1900 used / 95%)
    assert.equal(active.snapshot.windows[0].usedPercent, 95);
    assert.deepEqual([active.snapshot.windows[0].used, active.snapshot.windows[0].remaining, active.snapshot.windows[0].total], [1900, 100, 2000]);
    // A background poll for another model must not reuse the first model's fresh cached row (per-model cache scope)
    const other = await regCoding.getQuota({ provider: 'minimax-cn', model: 'MiniMax-M1', reason: 'poll' });
    assert.equal(other.snapshot.windows[0].usedPercent, 75);
    assert.equal(other.snapshot.windows.length, 1, 'no weekly counters → no weekly window');

    // 6. data.remains[] shape (remain_total / remain_time)
    const regRemains = new QuotaRegistryService({
      settingsStore: store,
      env: { MINIMAX_API_KEY: 'sk-mm-plan' },
      fetchImpl: async (url) => (String(url).endsWith('/coding_plan/remains')
        ? jsonRes({ base_resp: { status_code: 0 }, data: { plan: { plan_type: 'starter' }, remains: [{ model: 'MiniMax-M2', remain_time: 450, remain_total: 600 }] } })
        : jsonRes({}, 404)),
    });
    const remains = await regRemains.getQuota({ provider: 'minimax', model: 'MiniMax-M2', reason: 'manual' });
    assert.equal(remains.snapshot.windows[0].usedPercent, 25);
    assert.equal(remains.snapshot.windows.length, 1);

    // 7. Other business codes keep code + upstream message instead of a bare "status N"
    const reg2061 = new QuotaRegistryService({
      settingsStore: store,
      env: { MINIMAX_CN_API_KEY: 'sk-mm-plan' },
      fetchImpl: async () => jsonRes({ base_resp: { status_code: 2061, status_msg: 'your current token plan not support model' } }),
    });
    const unsupported = await reg2061.getQuota({ provider: 'minimax-cn', model: 'MiniMax-M4', reason: 'manual' });
    assert.equal(unsupported.snapshot.status, 'parse_error');
    assert.match(unsupported.snapshot.statusMessage, /2061/);
    assert.match(unsupported.snapshot.statusMessage, /not support model/);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('Proxy bypass keeps loopback and listed hosts direct while everything else goes through the proxy', async () => {
  const originalFetch = globalThis.fetch;
  const directCalls = [];
  globalThis.fetch = async (url) => { directCalls.push(String(url)); return new Response('{}', { status: 200 }); };
  try {
    const wrapped = makeProxyAwareFetch(globalThis.fetch, 'http://127.0.0.1:1', ['.CN', '*.kimi.com', 'minimaxi.com']);
    for (const url of [
      'https://api.moonshot.cn/v1/users/me/balance',
      'https://api.kimi.com/coding/v1/usages',
      'https://www.minimaxi.com/v1/token_plan/remains',
      'http://127.0.0.1:8317/v1/usage',
    ]) {
      assert.equal((await wrapped(url)).status, 200);
    }
    assert.equal(directCalls.length, 4, 'bypassed and loopback hosts must use the direct fetch');

    // Not bypassed → the (closed) proxy port; fails with a sanitized network error and never falls back to direct
    await assert.rejects(
      wrapped('https://chatgpt.com/backend-api/wham/usage', { headers: { authorization: 'Bearer secret-value' } }),
      (err) => err?.quotaCode === 'network_error' && !/secret-value|authorization/i.test(String(err?.message)),
    );
    assert.equal(directCalls.length, 4);

    // Without a proxy the wrapper is a no-op, so nothing changes for direct setups
    assert.equal(makeProxyAwareFetch(globalThis.fetch, '', ['cn']), globalThis.fetch);
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(parseProxyBypass('.cn, *.Kimi.com;minimaxi.com ..bad!! ok.example'), ['cn', 'kimi.com', 'minimaxi.com', 'ok.example']);
  assert.equal(isProxyBypassedHost('api.kimi.com', ['kimi.com']), true);
  assert.equal(isProxyBypassedHost('notkimi.com', ['kimi.com']), false, 'suffix match must respect label boundaries');
  assert.equal(isProxyBypassedHost('x.evilcn.com', ['cn']), false);
  assert.equal(isProxyBypassedHost('a.cn', ['cn']), true);
  assert.equal(isProxyBypassedHost('anything.example', ['*']), true);
  assert.ok(DEFAULT_PROXY_BYPASS.includes('.cn') && DEFAULT_PROXY_BYPASS.includes('kimi.com'));

  const dir = await makeTempDir('dqs-mat-proxy-');
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    // The store persists the canonical (dot-less) form; both spellings match the same hosts.
    assert.equal(store.get().proxyBypass, parseProxyBypass(DEFAULT_PROXY_BYPASS).join(','), 'mainland-China hosts bypass the proxy by default');
    await store.update({ proxyBypass: 'A.com, .cn ,, $x  *.Two.org' });
    assert.equal(store.get().proxyBypass, 'a.com,cn,two.org');
    await store.update({ proxyBypass: '   ' });
    assert.equal(store.get().proxyBypass, '', 'an empty list sends every host through the proxy');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('GitHub Copilot token-based billing shows chat / completions pools and never renders a non-applicable quota as 100% used', async () => {
  const dir = await makeTempDir('dqs-copilot-');
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    await store.update({ localCliAutoDiscovery: false, zcodeCredentialsFallback: false });

    // Exact payload shape observed live on a Copilot Pro, token-based account
    const snapshot = (over) => ({ overage_count: 0, overage_permitted: false, percent_remaining: 100, quota_remaining: 0, unlimited: false, has_quota: true, quota_reset_at: 0, token_based_billing: true, credits_used: 0, remaining: 0, entitlement: 0, ...over });
    const tokenBased = {
      copilot_plan: 'individual',
      token_based_billing: true,
      quota_reset_date: '2027-01-01',
      quota_reset_date_utc: '2027-01-01T00:00:00.000Z',
      quota_snapshots: {
        chat: snapshot({ quota_remaining: 200, remaining: 200, entitlement: 200 }),
        completions: snapshot({ quota_remaining: 2000, remaining: 2000, entitlement: 2000 }),
        // has_quota=false: this metering type does not apply to the plan — it is NOT "exhausted"
        premium_interactions: { ...snapshot({}), percent_remaining: 0, has_quota: false },
      },
    };
    const reg = new QuotaRegistryService({ settingsStore: store, env: { COPILOT_GITHUB_TOKEN: 'gho_copilot' }, fetchImpl: async () => jsonRes(tokenBased) });
    const out = await reg.getQuota({ provider: 'github-copilot', model: 'minimax-m2.5', reason: 'manual' });
    assert.equal(out.snapshot.status, 'ok');
    assert.deepEqual(out.snapshot.windows.map((w) => [w.id, w.usedPercent, w.remainingPercent, w.used, w.total, w.unit]), [
      ['chat', 0, 100, 0, 200, 'credits'],
      ['completions', 0, 100, 0, 2000, 'credits'],
    ]);
    assert.equal(out.snapshot.plan.tierLabel, 'Pro');
    assert.equal(out.snapshot.windows[0].resetsAt, Date.parse('2027-01-01T00:00:00.000Z'));
    assert.equal(out.snapshot.windows.some((w) => w.usedPercent === 100), false);

    // Partly used pools keep their exact counters; a per-snapshot reset time wins over the account reset date
    const partly = {
      ...tokenBased,
      quota_snapshots: {
        chat: snapshot({ percent_remaining: 25, quota_remaining: 50, remaining: 50, entitlement: 200, credits_used: 150, quota_reset_at: 1_800_000_000_000 }),
        premium_interactions: { percent_remaining: 78.5, entitlement: 300, remaining: 235, unlimited: false },
      },
    };
    const reg2 = new QuotaRegistryService({ settingsStore: store, env: { COPILOT_GITHUB_TOKEN: 'gho_copilot' }, fetchImpl: async () => jsonRes(partly) });
    const partlyOut = await reg2.getQuota({ provider: 'github-copilot', model: 'copilot', reason: 'manual' });
    assert.deepEqual(partlyOut.snapshot.windows.map((w) => [w.id, w.usedPercent, w.used, w.total]), [
      ['chat', 75, 150, 200],
      ['premium', 21.5, 65, 300],
    ]);
    assert.equal(partlyOut.snapshot.windows[0].resetsAt, 1_800_000_000_000);

    // Unlimited plan → a single "0% used" window and the unlimited note
    const reg3 = new QuotaRegistryService({
      settingsStore: store,
      env: { COPILOT_GITHUB_TOKEN: 'gho_copilot' },
      fetchImpl: async () => jsonRes({ copilot_plan: 'enterprise', quota_snapshots: { chat: { unlimited: true, has_quota: true }, completions: { unlimited: true, has_quota: true } } }),
    });
    const unlimited = await reg3.getQuota({ provider: 'github-copilot', model: 'copilot', reason: 'manual' });
    assert.equal(unlimited.snapshot.windows.length, 1);
    assert.equal(unlimited.snapshot.windows[0].usedPercent, 0);
    assert.match(unlimited.snapshot.note, /不限量/);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('fetchJson records a sanitized diagnostic trace only inside a trace scope', async () => {
  const SECRET = 'sk-live-abc123def456';
  const fakeFetch = async () => jsonRes({ error: { message: `bad key ${SECRET}` }, token: 'tok-echo-123456' }, 401);
  const request = () => fetchJson('https://api.example.com/v1/me?key=abc&targetType=PERSONAL', {
    headers: { authorization: `Bearer ${SECRET}`, accept: 'application/json', 'x-account-id': 'acc-99' },
    fetchImpl: fakeFetch,
  });

  // Outside a scope nothing is collected and the error is unchanged
  await assert.rejects(request(), (err) => err.quotaCode === 'auth_failed' && err.httpStatus === 401);

  const trace = createTraceScope();
  await quotaTraceStorage.run(trace, () => request().catch(() => {}));
  assert.equal(trace.entries.length, 1);
  const [entry] = trace.entries;
  assert.equal(entry.httpStatus, 401);
  assert.equal(entry.error.code, 'auth_failed');
  assert.equal(entry.method, 'GET');
  assert.deepEqual(sanitizeHeadersForTrace(entry.requestHeaders), {
    authorization: '<redacted>',
    accept: 'application/json',
    'x-account-id': '<redacted>',
  });
  // The raw preview stays in memory for the lifetime of the fetch; rendering it for a report masks everything
  assert.match(entry.responsePreview, /bad key sk-live-abc123def456/);
  const shown = formatPreview(entry.responsePreview, [SECRET]);
  assert.ok(!shown.includes(SECRET));
  assert.match(shown, /"token": "<redacted>"/);
  assert.match(shown, /bad key <redacted>/);

  // Credentials resolved inside the scope are registered (value only, in memory) for scrubbing
  const trace2 = createTraceScope();
  await quotaTraceStorage.run(trace2, () => resolveFirstCredential(
    { resolveCredential: async () => ({ value: 'cred-value-xyz123', source: 'stored' }) },
    ['MY_KEY'],
  ));
  assert.deepEqual(trace2.secrets, ['cred-value-xyz123']);

  assert.equal(sanitizeUrlForTrace('https://user:pw@api.example.com/v1/x?token=zzz&model=a#frag'), 'https://api.example.com/v1/x?token=<redacted>&model=a#frag');
  assert.equal(sanitizeUrlForTrace('not a url'), '<invalid-url>');
});

test('buildIssueReport renders a copy-paste-ready, fully redacted Markdown body', () => {
  const SECRET = 'ghp_liveSecretToken123456';
  const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.eyJzaWduIjoiYWJjZGVmZ2hpamsifQ';
  const md = buildIssueReport({
    env: { dshVersion: '', nodeVersion: '24.11.0', electronVersion: '44.7.0', platform: 'win32', arch: 'x64', dshProfile: 'desktop' },
    pluginVersion: '0.6.5',
    status: 'parse_error',
    statusMessage: `MiniMax fetch failed (${SECRET})`,
    adapter: { id: 'minimax', name: 'MiniMax', kind: 'builtin', protocol: '' },
    provider: 'minimax-cn',
    model: 'MiniMax-M2.5',
    credentialSource: 'dsh (MINIMAX_CN_API_KEY)',
    reason: 'hover',
    error: { code: 'parse_error', message: 'bad json', httpStatus: 200 },
    trace: [
      {
        method: 'GET',
        url: 'https://api.minimaxi.com/v1/token_plan/remains?GroupId=12345',
        requestHeaders: { authorization: 'Bearer xyz', accept: 'application/json' },
        httpStatus: 200,
        durationMs: 264,
        responsePreview: JSON.stringify({ access_token: JWT, email: 'a@b.c', plan_type: 'starter', key: SECRET }),
        error: null,
      },
      {
        method: 'GET',
        url: 'https://www.minimaxi.com/v1/token_plan/remains',
        requestHeaders: { authorization: `Bearer ${SECRET}` },
        httpStatus: null,
        durationMs: 10000,
        responsePreview: '',
        error: { code: 'network_error', message: 'request timed out' },
      },
    ],
    secrets: [SECRET],
    settings: {
      proxyUrl: 'http://127.0.0.1:10808',
      proxyBypass: 'cn',
      customAdapters: [{ id: 'x', credentialRef: 'QUOTA_X', url: `https://relay.example.com/v1?key=${SECRET}` }],
    },
    occurrence: { count: 3, firstAt: Date.UTC(2026, 11, 13, 13, 0, 0), lastAt: Date.UTC(2026, 11, 13, 14, 0, 0) },
  });

  for (const leak of [SECRET, 'ghp_', 'eyJ', 'a@b.c', 'GroupId=12345', 'Bearer xyz']) {
    assert.ok(!md.includes(leak), `report must not contain ${leak}`);
  }
  assert.match(md, /# \[Bug\] 额度查询报错 \/ Quota fetch failed：MiniMax（parse_error）/);
  assert.match(md, /\| 插件版本 plugin version \| 0\.6\.5 \|/);
  assert.match(md, /Node\.js v24\.11\.0 · Electron 44\.7\.0 · win32 x64/);
  assert.match(md, /`minimax-cn \/ MiniMax-M2\.5`/);
  assert.match(md, /dsh \(MINIMAX_CN_API_KEY\)（仅名称，不含密钥/);
  assert.match(md, /悬停 hover/);
  assert.match(md, /累计次数 occurrences \| 3/);
  assert.match(md, /### 1\. GET https:\/\/api\.minimaxi\.com\/v1\/token_plan\/remains\?GroupId=<redacted>/);
  assert.match(md, /`authorization: <redacted>`/);
  assert.match(md, /"email": "<redacted>"/);
  assert.match(md, /"plan_type": "starter"/);
  assert.match(md, /未收到响应 no response/);
  assert.match(md, /request timed out/);
  assert.match(md, /"credentialRef": "QUOTA_X"/);
  assert.match(md, /"url": "https:\/\/relay\.example\.com\/v1\?key=<redacted>"/);
  assert.match(md, /## 复现步骤 \/ Steps to reproduce/);
  assert.match(md, /## 预期行为 \/ Expected behavior/);
});

test('IssueReporter merges repeated errors, caps the folder and refuses unsafe file names', async () => {
  const dir = await makeTempDir('dqs-reporter-');
  try {
    let now = Date.UTC(2026, 11, 13, 13, 0, 0);
    const reporter = new IssueReporter({ dir: path.join(dir, 'issue-reports'), pluginVersion: '1.2.3', maxFiles: 3, mergeWindowMs: 1000, now: () => now });
    const base = {
      status: 'parse_error',
      statusMessage: 'boom',
      adapter: { id: 'minimax', name: 'MiniMax', kind: 'builtin' },
      provider: 'minimax-cn',
      model: 'MiniMax-M2',
      credentialSource: 'dsh (MINIMAX_CN_API_KEY)',
      reason: 'manual',
      trace: [],
      secrets: [],
      settings: null,
    };

    const first = reporter.record({ ...base });
    assert.ok(first && fs.existsSync(first.path));
    assert.equal(reporter.list().length, 1);
    assert.match(fs.readFileSync(first.path, 'utf8'), /\| 插件版本 plugin version \| 1\.2\.3 \|/);

    // Same error inside the merge window → same file, occurrence counter bumped
    now += 500;
    const second = reporter.record({ ...base });
    assert.equal(second.path, first.path);
    assert.equal(second.occurrences, 2);
    assert.equal(reporter.list().length, 1);
    assert.match(fs.readFileSync(first.path, 'utf8'), /累计次数 occurrences \| 2/);

    // Outside the merge window → a new file; a different message is always a separate report
    now += 60_000;
    const third = reporter.record({ ...base });
    assert.notEqual(third.path, first.path);
    const fourth = reporter.record({ ...base, statusMessage: 'other boom' });
    assert.notEqual(fourth.path, third.path);
    assert.equal(reporter.list().length, 3);

    // Only the newest `maxFiles` reports are kept
    now += 60_000;
    reporter.record({ ...base, statusMessage: 'boom again' });
    const kept = reporter.list();
    assert.equal(kept.length, 3);
    assert.equal(fs.existsSync(first.path), false);

    // Only real fetch errors are reported
    for (const status of ['ok', 'telemetry', 'unconfigured', 'stub', 'unmatched']) {
      assert.equal(reporter.record({ ...base, status }), null);
    }
    assert.equal(reporter.record(null), null);

    // Reading is restricted to plain report file names inside the folder
    assert.equal(reporter.read('../settings.json'), null);
    assert.equal(reporter.read('..\\settings.json'), null);
    assert.equal(reporter.read('settings.json'), null);
    assert.equal(reporter.read('.hidden.md'), null);
    assert.equal(reporter.read('missing.md'), null);
    assert.match(reporter.read(fourth.fileName), /other boom/);

    assert.equal(reporter.clear(), 3);
    assert.equal(reporter.list().length, 0);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('A failed quota fetch writes a redacted issue report and tags the error snapshot with its path', async () => {
  const dir = await makeTempDir('dqs-issuereg-');
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    await store.update({ localCliAutoDiscovery: false, zcodeCredentialsFallback: false, proxyUrl: 'http://127.0.0.1:10808' });
    const reporter = new IssueReporter({
      dir: path.join(dir, 'issue-reports'),
      pluginVersion: '0.6.5-test',
      env: { nodeVersion: '24.0.0', platform: 'test', arch: 'x64' },
    });
    const SECRET = 'sk-live-super-secret-key-123456';
    const seenUrls = [];
    const failingFetch = async (url) => {
      seenUrls.push(String(url));
      // Upstream failed and echoed the credential plus some account data — none of it may reach disk.
      return jsonRes({ status: 'error', key: SECRET, token: SECRET, email: 'someone@example.com', login: 'some-login', id: 123456, detail: `denied for ${SECRET}` }, 500);
    };
    const reg = new QuotaRegistryService({ settingsStore: store, issueReporter: reporter, env: { SILICONFLOW_API_KEY: SECRET }, fetchImpl: failingFetch });

    const first = await reg.getQuota({ provider: 'siliconflow', model: 'qwen', reason: 'manual' });
    assert.equal(first.snapshot.status, 'network_error');
    assert.ok(seenUrls.length > 0 && seenUrls.every((u) => /^https:\/\/api\.siliconflow\.(cn|com)\/v1\/user\/info$/.test(u)));
    assert.ok(first.snapshot.issueReport?.path, 'the error snapshot carries the report location');
    const report = fs.readFileSync(first.snapshot.issueReport.path, 'utf8');
    // Environment facts passed to the reporter reach the report on both the first write and merged updates
    assert.match(report, /Node\.js v24\.0\.0 · test x64/);
    for (const leak of [SECRET, 'someone@example.com', 'some-login', '123456']) {
      assert.ok(!report.includes(leak), `report must not contain ${leak}`);
    }
    assert.match(report, /`authorization: <redacted>`/);
    assert.match(report, /"key": "<redacted>"/);
    assert.match(report, /"email": "<redacted>"/);
    assert.match(report, /"login": "<redacted>"/);
    assert.match(report, /\/v1\/user\/info/);
    assert.match(report, /HTTP 状态 \/ status: 500/);
    assert.match(report, /plugin version \| 0\.6\.5-test/);
    assert.match(report, /"proxyUrl": "http:\/\/127\.0\.0\.1:10808\/?"/);

    // The same failure again updates the existing report instead of piling up files
    const again = await reg.getQuota({ provider: 'siliconflow', model: 'qwen', reason: 'manual' });
    assert.equal(again.snapshot.issueReport.path, first.snapshot.issueReport.path);
    assert.equal(again.snapshot.issueReport.occurrences, 2);
    assert.equal(reporter.list().length, 1);
    assert.match(fs.readFileSync(first.snapshot.issueReport.path, 'utf8'), /累计次数 occurrences \| 2/);
    assert.match(fs.readFileSync(first.snapshot.issueReport.path, 'utf8'), /Node\.js v24\.0\.0 · test x64/);

    // The opt-out switch stops new reports while the quota error itself is unchanged
    await store.update({ issueReportEnabled: false });
    const off = await reg.getQuota({ provider: 'siliconflow', model: 'qwen', reason: 'manual' });
    assert.equal(off.snapshot.status, 'network_error');
    assert.equal(off.snapshot.issueReport, undefined);
    assert.equal(reporter.list().length, 1);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('Antigravity: read-only keychain token, in-memory refresh and per-model-group quota windows', async () => {
  const dir = await makeTempDir('dqs-antigravity-');
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    await store.update({ localCliAutoDiscovery: false, zcodeCredentialsFallback: false });

    // Exact quota summary shape observed live on 2026-12-13
    const quotaSummary = {
      description: 'Current quota usage across model groups',
      groups: [
        { displayName: 'Gemini Models', buckets: [
          { bucketId: 'gemini-weekly', displayName: 'Weekly Limit Remaining', window: 'weekly', remainingFraction: 0.9920936, resetTime: '2026-12-20T13:36:29Z' },
          { bucketId: 'gemini-5h', displayName: 'Five Hour Limit Remaining', window: '5h', remainingFraction: 0.96837425, resetTime: '2026-12-13T18:41:19Z' },
        ] },
        { displayName: 'Claude and GPT models', buckets: [
          { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 0.5, resetTime: '2026-12-19T02:01:38Z' },
          { bucketId: '3p-5h', window: '5h', remainingFraction: 1 },
        ] },
        { displayName: 'Future models', buckets: [
          { bucketId: 'argon-weekly', window: 'weekly', remainingFraction: 0.25, resetTime: '2026-12-21T00:00:00Z', disabled: true },
          { bucketId: 'argon-5h', window: '5h', remainingFraction: 'not-a-number' },
        ] },
      ],
    };
    const loadCodeAssist = {
      currentTier: { id: 'free-tier', name: 'Antigravity' },
      paidTier: { id: 'g1-pro-tier', name: 'Google AI Pro' },
      cloudaicompanionProject: { id: 'virtual-inspire-1234' },
    };
    const REFRESH_TOKEN = '1//0g-refresh-token-antigravity-secret';
    const STALE_TOKEN = 'ya29.stale-access-token-antigravity';
    const FRESH_TOKEN = 'ya29.fresh-access-token-antigravity';
    const calls = [];
    const makeFetch = (overrides = {}) => async (url, init = {}) => {
      const body = init.body ? String(init.body) : '';
      calls.push({ url: String(url), auth: init.headers?.authorization || '', ua: init.headers?.['user-agent'] || '', body });
      if (String(url) === 'https://oauth2.googleapis.com/token') {
        if (overrides.refreshStatus) return jsonRes({ error: 'invalid_grant' }, overrides.refreshStatus);
        return jsonRes({ access_token: FRESH_TOKEN, expires_in: 3599, scope: 'cloud-platform', token_type: 'Bearer' });
      }
      if (String(url).endsWith('v1internal:loadCodeAssist')) return jsonRes(loadCodeAssist);
      if (String(url).endsWith('v1internal:fetchAvailableModels')) return jsonRes({ models: {}, tieredModelIds: [] });
      if (String(url).endsWith('v1internal:retrieveUserQuotaSummary')) return jsonRes(quotaSummary);
      return jsonRes({ error: 'unexpected' }, 404);
    };
    // Keychain payload as written by the agy CLI: nested token with a Go timestamp (7 fraction digits)
    const keychainPayload = JSON.stringify({
      token: { access_token: STALE_TOKEN, token_type: 'Bearer', refresh_token: REFRESH_TOKEN, expiry: '2026-12-13T04:07:47.4855387+08:00', expires_in: 3599 },
      auth_method: 'oauth', id_token_email: 'someone@example.com', writer_id: 'agy',
    });

    const reg = new QuotaRegistryService({ settingsStore: store, env: { ANTIGRAVITY_ACCESS_TOKEN: keychainPayload }, fetchImpl: makeFetch() });
    const out = await reg.getQuota({ provider: 'antigravity', model: 'gemini-4-neon', reason: 'manual' });
    assert.equal(out.snapshot.status, 'ok', out.snapshot.statusMessage);
    assert.equal(out.snapshot.adapterId, 'antigravity');
    const byId = Object.fromEntries(out.snapshot.windows.map((w) => [w.id, w]));
    const knownIds = ['claudeGpt5h', 'claudeGptWeekly', 'gemini5h', 'geminiWeekly'];
    const unknownIds = Object.keys(byId).filter((id) => !knownIds.includes(id));
    assert.deepEqual(Object.keys(byId).filter((id) => knownIds.includes(id)).sort(), [...knownIds].sort());
    assert.equal(unknownIds.length, 1, 'one window for the unknown future group');
    assert.ok(/^agy_[0-9a-z]{8}$/.test(unknownIds[0]), unknownIds[0]);
    assert.deepEqual([byId.gemini5h.remainingPercent, byId.gemini5h.usedPercent, byId.gemini5h.resetsAt], [96.8, 3.2, Date.parse('2026-12-13T18:41:19Z')]);
    assert.deepEqual([byId.geminiWeekly.remainingPercent, byId.claudeGptWeekly.remainingPercent, byId.claudeGpt5h.remainingPercent], [99.2, 50, 100]);
    assert.equal(byId.gemini5h.shortLabel, 'Gemini 5时');
    assert.equal(byId.claudeGptWeekly.label, 'Claude / GPT 模型本周窗口');
    // A disabled bucket reports 0% remaining; an unreadable fraction is skipped, never assumed full
    const unknown = out.snapshot.windows.find((w) => w.id.startsWith('agy_'));
    assert.equal(unknown.remainingPercent, 0);
    assert.equal(out.snapshot.windows.filter((w) => /Future models/.test(w.label)).length, 1, 'only the readable future bucket became a window');
    assert.equal(out.snapshot.plan.tierLabel, 'Free');
    assert.equal(out.snapshot.plan.productName, 'Antigravity');

    // Request chain: refresh with the embedded public client, then three Code Assist calls with the fresh token
    const refresh = calls.find((c) => c.url === 'https://oauth2.googleapis.com/token');
    assert.match(refresh.body, /grant_type=refresh_token/);
    assert.match(refresh.body, /client_id=1071006060591-tmhssin2h21lcre235vtolojh4g403ep\.apps\.googleusercontent\.com/);
    assert.match(refresh.body, /refresh_token=1%2F%2F0g-refresh-token-antigravity-secret/);
    const assist = calls.filter((c) => c.url.includes('daily-cloudcode-pa.googleapis.com'));
    assert.deepEqual(assist.map((c) => c.url.split('v1internal:')[1]), ['loadCodeAssist', 'fetchAvailableModels', 'retrieveUserQuotaSummary']);
    assert.ok(assist.every((c) => c.auth === `Bearer ${FRESH_TOKEN}`));
    assert.match(assist[2].ua, /^antigravity\/cli\/1\.4\.10 (windows|linux|darwin)\/(amd64|arm64)$/);
    assert.match(assist[1].body, /"project":"virtual-inspire-1234"/);
    assert.match(assist[2].body, /"project":"virtual-inspire-1234"/);

    // Quota is account-wide: another model is served from the same cache, with its model group first
    calls.length = 0;
    const switched = await reg.getQuota({ provider: 'antigravity', model: 'claude-sonnet-5.5', reason: 'poll' });
    assert.equal(calls.length, 0, 'no second network round-trip for another model of the same account');
    assert.equal(switched.snapshot.windows[0].id.startsWith('claudeGpt'), true);
    assert.equal(switched.snapshot.activeModel, 'claude-sonnet-5.5');
    assert.equal(switched.snapshot.windows[2].id.startsWith('gemini'), true);
    const switchedBack = await reg.getQuota({ provider: 'antigravity', model: 'gemini-4-neon', reason: 'poll' });
    assert.equal(switchedBack.snapshot.windows[0].id.startsWith('gemini'), true);

    // The refreshed access token is reused in memory: no second keychain/refresh round-trip
    calls.length = 0;
    const regAgain = new QuotaRegistryService({ settingsStore: store, env: { ANTIGRAVITY_ACCESS_TOKEN: keychainPayload }, fetchImpl: makeFetch() });
    const again = await regAgain.getQuota({ provider: 'antigravity', model: 'gemini-4-neon', reason: 'manual' });
    assert.equal(again.snapshot.status, 'ok');
    assert.equal(calls.some((c) => c.url === 'https://oauth2.googleapis.com/token'), false);
    assert.ok(calls.every((c) => c.auth === `Bearer ${FRESH_TOKEN}`));

    // A token that is still valid is used as-is: no refresh round-trip
    resetAntigravityTokenCache();
    calls.length = 0;
    const livePayload = JSON.stringify({ token: { access_token: 'ya29.live-token-antigravity', refresh_token: REFRESH_TOKEN, expiry: new Date(Date.now() + 3_600_000).toISOString() } });
    const regLive = new QuotaRegistryService({ settingsStore: store, env: { ANTIGRAVITY_ACCESS_TOKEN: livePayload }, fetchImpl: makeFetch() });
    const live = await regLive.getQuota({ provider: 'antigravity', model: 'gemini-4-neon', reason: 'manual' });
    assert.equal(live.snapshot.status, 'ok');
    assert.equal(calls.some((c) => c.url === 'https://oauth2.googleapis.com/token'), false);
    assert.ok(calls.every((c) => c.auth === 'Bearer ya29.live-token-antigravity'));

    // A rejected refresh (or a Google-side 401) is an auth failure that says what to do
    resetAntigravityTokenCache();
    const regRejected = new QuotaRegistryService({ settingsStore: store, env: { ANTIGRAVITY_ACCESS_TOKEN: keychainPayload }, fetchImpl: makeFetch({ refreshStatus: 400 }) });
    const rejected = await regRejected.getQuota({ provider: 'antigravity', model: 'gemini-4-neon', reason: 'manual' });
    assert.equal(rejected.snapshot.status, 'auth_failed');
    assert.match(rejected.snapshot.statusMessage, /重新登录 Antigravity/);

    // A cached token that Google now rejects (account switched) is dropped and the new sign-in is used once
    resetAntigravityTokenCache();
    const regPrime = new QuotaRegistryService({ settingsStore: store, env: { ANTIGRAVITY_ACCESS_TOKEN: keychainPayload }, fetchImpl: makeFetch() });
    assert.equal((await regPrime.getQuota({ provider: 'antigravity', model: 'gemini-4-neon', reason: 'manual' })).snapshot.status, 'ok', 'account A refreshed its token, which is now cached');
    const keychainB = JSON.stringify({ token: { access_token: 'ya29.stale-account-b', refresh_token: 'refresh-account-b', expiry: '2026-12-13T04:07:47+08:00' } });
    calls.length = 0;
    // `tracking` records each request once; the shared mock behind it is silenced so nothing is counted twice.
    const baseFetch = makeFetch();
    const quietFetch = async (url, init) => { const mark = calls.length; const res = await baseFetch(url, init); calls.length = mark; return res; };
    const tracking = async (url, init = {}) => {
      calls.push({ url: String(url), auth: init.headers?.authorization || '', body: init.body ? String(init.body) : '' });
      if (String(url) === 'https://oauth2.googleapis.com/token') return jsonRes({ access_token: 'ya29.fresh-account-b', expires_in: 3599 });
      if (String(url).endsWith('v1internal:loadCodeAssist') && init.headers?.authorization === `Bearer ${FRESH_TOKEN}`) return jsonRes({ error: 'unauthenticated' }, 401);
      return quietFetch(url, init);
    };
    const storeB = new SettingsStore({ filePath: path.join(dir, 'settings-b.json') });
    await storeB.update({ localCliAutoDiscovery: false, zcodeCredentialsFallback: false });
    const regSwitch = new QuotaRegistryService({ settingsStore: storeB, env: { ANTIGRAVITY_ACCESS_TOKEN: keychainB }, fetchImpl: tracking });
    const switched2 = await regSwitch.getQuota({ provider: 'antigravity', model: 'gemini-4-neon', reason: 'manual' });
    assert.equal(switched2.snapshot.status, 'ok', switched2.snapshot.statusMessage);
    assert.equal(calls.filter((c) => c.url.endsWith('v1internal:loadCodeAssist')).length, 1, 'fingerprint-isolated cache skips stale account A token immediately');
    assert.ok(calls.some((c) => c.url === 'https://oauth2.googleapis.com/token' && /refresh_token=refresh-account-b/.test(c.body)), 'the new sign-in was refreshed');
    assert.equal(calls.filter((c) => c.url.endsWith('v1internal:retrieveUserQuotaSummary')).length, 1);
    assert.equal(calls.filter((c) => c.url.endsWith('v1internal:retrieveUserQuotaSummary'))[0].auth, 'Bearer ya29.fresh-account-b');
    resetAntigravityTokenCache();

    // Without any sign-in and without local discovery the adapter is simply unconfigured
    const regNone = new QuotaRegistryService({ settingsStore: store, env: {}, fetchImpl: makeFetch() });
    const none = await regNone.getQuota({ provider: 'antigravity', model: 'gemini-4-neon', reason: 'manual' });
    assert.equal(none.snapshot.status, 'unconfigured');
    assert.match(none.snapshot.statusMessage, /QUOTA_ANTIGRAVITY_ACCESS_TOKEN/);

    // Pure helpers: keychain wrappers, Go timestamps, envelope variants and project shapes
    const wrapped = `go-keyring-base64:${Buffer.from(JSON.stringify({ token: { access_token: 'ya29.wrapped', refresh_token: 'r', expiry: '2026-12-13T04:07:47.4855387+08:00' } })).toString('base64')}`;
    const parsedWrapped = parseAntigravityTokenPayload(wrapped);
    assert.equal(parsedWrapped.accessToken, 'ya29.wrapped');
    assert.equal(Math.abs(parsedWrapped.expiresAtMs - Date.parse('2026-12-13T04:07:47.485+08:00')) < 5, true);
    assert.equal(parseAntigravityTokenPayload('not json'), null);
    assert.equal(parseAntigravityTokenPayload('{"token":{"refresh_token":"r"}}'), null, 'a payload without an access token is useless');
    assert.equal(extractAntigravityGroups({ response: { groups: [1] } })[0], 1);
    assert.equal(extractAntigravityGroups({ quotaSummary: { groups: [2] } })[0], 2);
    assert.equal(extractAntigravityGroups({})?.length, 0);
    assert.equal(extractAntigravityProject({ cloudaicompanionProject: 'plain' }), 'plain');
    assert.equal(extractAntigravityProject({ cloudaicompanionProject: { projectId: 'by-project-id' } }), 'by-project-id');
    assert.equal(extractAntigravityProject({}), '');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('Provider fixes from the official docs: OpenRouter, OpenCode, StepFun, Ollama, Kimi, Grok, Gemini and reset-credit helpers', async () => {
  const dir = await makeTempDir('dqs-docfix-');
  const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
  await store.update({ localCliAutoDiscovery: false, zcodeCredentialsFallback: false });
  const registry = (env, fetchImpl, extra = {}) => new QuotaRegistryService({ settingsStore: store, env, fetchImpl, ...extra });
  const DAY = 86_400_000;

  // --- OpenRouter: /key answers for every key; /credits is management-key only ---------------------------------
  const openRouterCases = [
    { name: 'api key with a monthly limit', key: { limit: 100, limit_remaining: 74.5, limit_reset: 'monthly', usage: 25.5, is_free_tier: false, is_management_key: false, free_model_daily_requests: { limit: 50, remaining: 38, used: 12 } },
      expect: (s) => { assert.equal(s.kind, 'balance'); assert.equal(s.balance.amount, 74.5); assert.deepEqual(s.windows.map((w) => [w.id, w.usedPercent]), [['keyLimit', 25.5], ['freeDaily', 24]]); } },
    { name: 'api key without any limit', key: { limit: null, limit_remaining: null, limit_reset: null, usage: 3.25, is_free_tier: true, is_management_key: false },
      expect: (s) => { assert.equal(s.status, 'ok'); assert.equal(s.balance, null); assert.deepEqual(s.windows.map((w) => [w.id, w.used, w.total]), [['unlimited', 3.25, null]]); } },
  ];
  for (const testCase of openRouterCases) {
    const seen = [];
    const out = await registry({ OPENROUTER_API_KEY: 'sk-or-v1-normal' }, async (url) => { seen.push(String(url)); return jsonRes({ data: testCase.key }); })
      .getQuota({ provider: 'openrouter', model: 'openai/gpt-5', reason: 'manual' });
    assert.equal(out.snapshot.status, 'ok', testCase.name);
    testCase.expect(out.snapshot);
    assert.deepEqual(seen, ['https://openrouter.ai/api/v1/key'], `${testCase.name}: /credits must not be called with a normal key`);
  }
  {
    const seen = [];
    const out = await registry({ OPENROUTER_API_KEY: 'sk-or-v1-mgmt' }, async (url) => {
      seen.push(String(url));
      return String(url).endsWith('/key') ? jsonRes({ data: { limit: null, limit_remaining: null, usage: 25.75, is_management_key: true } }) : jsonRes({ data: { total_credits: 100.5, total_usage: 25.75 } });
    }).getQuota({ provider: 'openrouter', model: 'openai/gpt-5', reason: 'manual' });
    assert.equal(out.snapshot.balance.amount, 74.75);
    assert.deepEqual(seen.map((u) => u.split('/').pop()), ['key', 'credits']);
  }

  // --- OpenCode: documented /inference/go/v1/usage first; 403 names the missing subscription ---------------------
  {
    const seen = [];
    const out = await registry({ OPENCODE_API_KEY: 'oc_sk_go' }, async (url) => {
      seen.push(String(url));
      return String(url).endsWith('/inference/go/v1/usage')
        ? jsonRes({ usage: { rolling: { status: 'ok', percent: 30, resetsAt: '2026-12-13T15:00:00.000Z' }, weekly: { status: 'rate-limited', percent: 100, resetsAt: '2026-12-14T00:00:00.000Z' }, monthly: { status: 'ok', percent: 50, resetsAt: '2027-01-01T00:00:00.000Z' } } })
        : jsonRes({ error: 'unexpected' }, 404);
    }).getQuota({ provider: 'opencode-go', model: 'm', reason: 'manual' });
    assert.equal(out.snapshot.status, 'ok', out.snapshot.statusMessage);
    assert.deepEqual(out.snapshot.windows.map((w) => [w.id, w.usedPercent, w.resetsAt]), [
      ['fiveHour', 30, Date.parse('2026-12-13T15:00:00Z')], ['weekly', 100, Date.parse('2026-12-14T00:00:00Z')], ['monthly', 50, Date.parse('2027-01-01T00:00:00Z')],
    ]);
    assert.deepEqual(seen, ['https://opencode.ai/inference/go/v1/usage'], 'the documented endpoint alone satisfies the query');
    const denied = await registry({ OPENCODE_API_KEY: 'oc_sk_payg' }, async () => jsonRes({ type: 'error', error: { type: 'EntitlementError', message: 'OpenCode Go subscription required.' } }, 403))
      .getQuota({ provider: 'opencode-go', model: 'm', reason: 'manual' });
    assert.equal(denied.snapshot.status, 'auth_failed');
    assert.match(denied.snapshot.statusMessage, /OpenCode Go 订阅/);
  }

  // --- StepFun: subscription + 加油包 buckets, then the pay-as-you-go account fallback ---------------------------
  {
    const out = await registry({ STEPFUN_API_KEY: 'sk-step-plan' }, async () => jsonRes({
      plan: { state: 'known', family: 'token', name: 'Token-Plus-月付', subscription: { expires_at_ms: Date.now() + 20 * DAY } },
      quota: { state: 'known', allowed: true, windows: [], credit_buckets: [
        { type: 'subscription', total: '1600000000', remaining: '983000000', used_percent: 38.5625, expires_at_ms: Date.now() + 20 * DAY },
        { type: 'topup', total: '400000000', remaining: '400000000', expires_at_ms: Date.now() + 12 * DAY },
      ] },
    })).getQuota({ provider: 'stepfun', model: 'step-3', reason: 'manual' });
    assert.equal(out.snapshot.status, 'ok');
    assert.deepEqual(out.snapshot.windows.map((w) => [w.id, w.usedPercent, w.expires]), [['monthly', 38.6, false], ['addon_2', 0, true]]);
    assert.equal(out.snapshot.windows[0].total, 1600000000);
    const payg = await registry({ STEPFUN_API_KEY: 'sk-step-payg' }, async (url) => String(url).endsWith('/v1/accounts')
      ? jsonRes({ balance: '12.5', total_cash_balance: '10.0', total_voucher_balance: '2.5' })
      : jsonRes({ quota: { state: 'known', allowed: false, windows: [], credit_buckets: [] }, plan: { state: 'unknown' } }))
      .getQuota({ provider: 'stepfun', model: 'step-3', reason: 'manual' });
    assert.equal(payg.snapshot.status, 'ok');
    assert.equal(payg.snapshot.kind, 'balance');
    assert.deepEqual([payg.snapshot.balance.amount, payg.snapshot.balance.currency, payg.snapshot.plan.tierLabel], [12.5, 'CNY', 'PAYG']);
    const nothing = await registry({ STEPFUN_API_KEY: 'sk-step-nothing' }, async (url) => String(url).endsWith('/v1/accounts') ? jsonRes({ error: 'not found' }, 404) : jsonRes({ quota: { state: 'unknown', windows: [], credit_buckets: [] }, plan: { state: 'unknown' } }))
      .getQuota({ provider: 'stepfun', model: 'step-3', reason: 'manual' });
    assert.equal(nothing.snapshot.status, 'telemetry', 'no plan and no readable balance is a clear notice, not a hard error');
  }

  // --- Ollama Cloud: current plan shape plus purchased credits side by side --------------------------------------
  {
    const out = await registry({ OLLAMA_API_KEY: 'sk-ollama' }, async () => jsonRes({ included: { balance_usd: 72.5, allowance_usd: 100, period: { from: '2026-12-15T09:30:00Z', until: '2027-01-15T09:30:00Z' } }, purchased: { balance_usd: 25 } }))
      .getQuota({ provider: 'ollama', model: 'gpt-oss:120b', reason: 'manual' });
    assert.equal(out.snapshot.status, 'ok');
    assert.equal(out.snapshot.windows[0].usedPercent, 27.5);
    assert.deepEqual([out.snapshot.balance.amount, out.snapshot.balance.currency], [25, 'USD']);
  }

  // --- Kimi Code: newer monthly key, 加油包 wallet and the international origin ---------------------------------
  {
    const seen = [];
    const out = await registry({ KIMI_CODING_API_KEY: 'sk-kimi-code' }, async (url) => {
      seen.push(String(url));
      return jsonRes({ limits: [], usages: { limit_5h: { used_ratio: 0.35, reset_time: '2026-12-13T13:00:00Z' }, limit_month_code: { used_ratio: 0.2, reset_time: '2027-01-01T00:00:00Z' } }, boosterWallet: { balance: { amountLeft: 12.5 } } });
    }).getQuota({ provider: 'kimi-coding', model: 'kimi-k2.7', reason: 'manual' });
    assert.equal(out.snapshot.status, 'ok');
    assert.deepEqual(out.snapshot.windows.map((w) => [w.id, w.usedPercent]), [['fiveHour', 35], ['monthly', 20]]);
    assert.equal(out.snapshot.balance.amount, 12.5);
    await registry({ KIMI_CODING_API_KEY: 'sk-kimi-intl' }, async (url) => { seen.push(String(url)); return jsonRes({ error: 'x' }, 404); })
      .getQuota({ provider: 'kimi-ai', model: 'kimi-k2.7', reason: 'manual' });
    assert.ok(seen.some((u) => u.startsWith('https://api.kimi.ai/coding/v1/usages')), 'international Kimi Code keys use api.kimi.ai');
  }

  // --- Grok: Management API billing with a management key + team id, telemetry otherwise -------------------------
  {
    const invoice = { coreInvoice: { lines: [], amountBeforeVat: '4500', prepaidCredits: { val: '-4500' }, prepaidCreditsUsed: { val: '1500' } }, effectiveSpendingLimit: '20000', defaultCredits: '0' };
    const seen = [];
    const team = await registry({ QUOTA_GROK_MANAGEMENT_KEY: 'xai-mgmt-key', XAI_TEAM_ID: 'team-123' }, async (url) => { seen.push(String(url)); return jsonRes(invoice); })
      .getQuota({ provider: 'xai', model: 'grok-4', reason: 'manual' });
    assert.equal(team.snapshot.status, 'ok', team.snapshot.statusMessage);
    assert.deepEqual(seen, ['https://management-api.x.ai/v1/billing/teams/team-123/postpaid/invoice/preview']);
    assert.deepEqual(team.snapshot.windows.map((w) => [w.id, w.usedPercent, w.used, w.total]), [['spendingLimit', 22.5, 45, 200]]);
    assert.deepEqual([team.snapshot.balance.amount, team.snapshot.balance.parts[0].amount], [45, 15]);
    const noTeam = await registry({ QUOTA_GROK_MANAGEMENT_KEY: 'xai-mgmt-key' }, async () => { throw new Error('must not fetch'); })
      .getQuota({ provider: 'xai', model: 'grok-4', reason: 'manual' });
    assert.equal(noTeam.snapshot.status, 'telemetry');
    assert.match(noTeam.snapshot.statusMessage, /team_id/);
    const inference = await registry({ XAI_API_KEY: 'xai-inference-key' }, async () => { throw new Error('must not fetch'); })
      .getQuota({ provider: 'xai', model: 'grok-4', reason: 'manual' });
    assert.equal(inference.snapshot.status, 'telemetry');
    assert.match(inference.snapshot.statusMessage, /推理 Key 无公开余额接口/);
  }

  // --- Gemini Code Assist: loadCodeAssist names the project, one window per model bucket ------------------------
  {
    const seen = [];
    const out = await registry({ GEMINI_OAUTH_TOKEN: 'ya29.gemini-oauth' }, async (url, init = {}) => {
      seen.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
      return String(url).endsWith('loadCodeAssist')
        ? jsonRes({ currentTier: { id: 'free-tier', name: 'Gemini Code Assist Free' }, cloudaicompanionProject: 'daily-wing-uses-abc' })
        : jsonRes({ buckets: [
          { modelId: 'gemini-2.5-pro', remainingFraction: 0.72, resetTime: '2026-12-13T08:00:00Z' },
          { modelId: 'gemini-2.5-flash', remainingFraction: 1, resetTime: '2026-12-13T08:00:00Z' },
          { modelId: 'gemini-3-pro', remainingFraction: 'broken' },
        ] });
    }).getQuota({ provider: 'google', model: 'gemini-2.5-pro', reason: 'manual' });
    assert.equal(out.snapshot.status, 'ok', out.snapshot.statusMessage);
    assert.deepEqual(seen.map((c) => c.url), ['https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist', 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota']);
    assert.deepEqual(seen[1].body, { project: 'daily-wing-uses-abc' }, 'the quota call carries the project from loadCodeAssist');
    assert.deepEqual(out.snapshot.windows.map((w) => [w.id, w.label, w.remainingPercent]), [['g_gemini_2_5_pro', 'gemini-2.5-pro', 72], ['g_gemini_2_5_flash', 'gemini-2.5-flash', 100]]);
    assert.equal(out.snapshot.plan.tierLabel, 'Gemini Code Assist Free');
  }

  // --- Reset credits (read-only): Codex per-credit detail and Claude grants --------------------------------------
  {
    const now = Date.UTC(2026, 11, 13, 12, 0, 0);
    const enriched = enrichCodexResetCards({ available: 2, fiveHourAvailable: 2, weeklyAvailable: 0, nextExpireAt: null, cards: [] }, { available_count: 2, credits: [
      { id: 'RateLimitResetCredit_a', reset_type: 'codex_rate_limits', status: 'available', expires_at: '2027-01-18T00:37:30Z' },
      { id: 'RateLimitResetCredit_b', reset_type: 'codex_rate_limits', status: 'available', expires_at: '2026-12-20T00:37:30Z' },
      { id: 'RateLimitResetCredit_c', reset_type: 'codex_rate_limits', status: 'redeemed', redeemed_at: '2026-12-12T00:00:00Z', expires_at: '2026-12-10T00:00:00Z' },
      { id: 'RateLimitResetCredit_d', reset_type: 'codex_rate_limits', status: 'available', expires_at: '2026-12-08T00:00:00Z' },
    ] }, now);
    assert.equal(enriched.nextExpireAt, Date.parse('2026-12-20T00:37:30Z'));
    assert.equal(enriched.recentExpiredCount, 2, 'the redeemed credit and the still-"available" one that already lapsed both count as expired within 7 days');
    assert.equal(enriched.cards.filter((c) => c.resetsLeft === 1).length, 2, 'an "available" credit that already expired does not count');

    const day = 86_400_000;
    const grants = parseClaudeResetCards({ cedar_ember: { grants: [
      { id: 'g1', resets_total: 2, resets_left: 2, starts_at: new Date(now - day).toISOString(), ends_at: new Date(now + 5 * day).toISOString(), clears: ['five_hour', 'seven_day'], paused: false },
      { id: 'g2', resets_total: 1, resets_left: 1, starts_at: new Date(now + day).toISOString(), ends_at: new Date(now + 9 * day).toISOString(), clears: ['seven_day'], paused: false },
      { id: 'g3', resets_total: 1, resets_left: 0, starts_at: new Date(now - day).toISOString(), ends_at: new Date(now + 9 * day).toISOString(), clears: ['seven_day'], paused: false },
    ] } }, null, now);
    assert.deepEqual([grants.available, grants.fiveHourAvailable, grants.weeklyAvailable], [2, 2, 2], 'only started grants with resets left count');
    assert.equal(parseClaudeResetCards({ cedar_ember: { grants: [] } }, null, now), null);
    const sessionOnly = parseClaudeResetCards({}, { juniper_tide: { available: true, resets_per_week: 1, next_available_at: null } }, now);
    assert.deepEqual([sessionOnly.available, sessionOnly.fiveHourAvailable, sessionOnly.cards[0].recurring], [1, 1, true]);
  }
  await fsp.rm(dir, { recursive: true, force: true });
});

test('Oh My Pi and WorkBuddy: documented omp usage output and the local WorkBuddy database', async (t) => {
  // omp: tolerant window parsing for an unpublished JSON schema
  const iso = '2026-12-13T18:00:00Z';
  const a = parseOmpWindows({ windows: [{ name: '5h', usedPercent: 40, resetAt: iso }, { name: 'weekly', remaining_fraction: 0.25, reset_time: iso }] });
  assert.deepEqual(a.windows.map((w) => [w.label, w.usedPercent]), [['5h', 40], ['weekly', 75]]);
  assert.equal(a.windows[0].resetsAt, Date.parse(iso));
  const b = parseOmpWindows({ limits: [{ label: 'Weekly', used_ratio: 0.6, reset: 1799000000 }] });
  assert.deepEqual([b.windows[0].usedPercent, b.windows[0].resetsAt], [60, 1799000000 * 1000]);
  const c = parseOmpWindows({ something: { foo: 'bar' } });
  assert.equal(c.windows.length, 0);
  assert.deepEqual(c.unparsed, ['foo'], 'unrecognised fields are named so a user can report them');
  // resolveSource: detected from ~/.omp, unless local discovery is off
  const dir = await makeTempDir('dqs-omp-');
  const homeVars = ['HOME', 'USERPROFILE'];
  const saved = Object.fromEntries(homeVars.map((k) => [k, process.env[k]]));
  try {
    process.env.HOME = dir; process.env.USERPROFILE = dir;
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    await store.update({ localCliAutoDiscovery: true });
    assert.equal(await ohMyPiAdapter.resolveSource({ settings: store.get() }), null);
    await fsp.mkdir(path.join(dir, '.omp'), { recursive: true });
    assert.equal((await ohMyPiAdapter.resolveSource({ settings: store.get() })).source, 'omp usage --json');
    await store.update({ providerOverrides: { 'oh-my-pi': { baseUrl: 'https://omp.invalid/usage' } } });
    assert.equal((await ohMyPiAdapter.resolveSource({ settings: store.get() })).baseUrl, 'https://omp.invalid/usage', 'a custom endpoint stays an option');
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await fsp.rm(dir, { recursive: true, force: true });
  }

  // WorkBuddy: read a throw-away copy of the database, summing credit_json per request
  let sqlite;
  try { sqlite = await import('node:sqlite'); } catch { t.skip('node:sqlite needs Node 22.13+ (the DSH runtime is Node 24)'); return; }
  const wb = await makeTempDir('dqs-workbuddy-');
  try {
    const dbFile = path.join(wb, 'workbuddy.db');
    const db = new sqlite.DatabaseSync(dbFile);
    db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, model TEXT, created_at INTEGER); CREATE TABLE session_usage (session_id TEXT, used REAL, size REAL, credit_json TEXT);");
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run('s1', 't', 'm', 1);
    db.prepare('INSERT INTO session_usage VALUES (?, ?, ?, ?)').run('s1', 1, 1, JSON.stringify({ 'req-a': 1.25, 'req-b': 0.75 }));
    db.prepare('INSERT INTO session_usage VALUES (?, ?, ?, ?)').run('s1', 1, 1, '');
    db.close();
    const usage = await readWorkBuddyUsage(dbFile);
    assert.deepEqual([usage.supported, usage.requests, usage.sessions, usage.credits], [true, 2, 1, 2]);
    const store = new SettingsStore({ filePath: path.join(wb, 'settings.json') });
    await store.update({ localCliAutoDiscovery: true });
    const home = process.env.USERPROFILE; process.env.USERPROFILE = wb; process.env.HOME = wb;
    try {
      // WorkBuddy honors WB_DATA_DIR / CODEBUDDY_CONFIG_DIR before the default home directories
      const source = await workbuddyAdapter.resolveSource({ settings: store.get(), env: { WB_DATA_DIR: wb } });
      assert.equal(source.dbFile, dbFile);
      const snap = await workbuddyAdapter.fetch({ settings: store.get(), env: { WB_DATA_DIR: wb }, now: () => 1 }, source, {});
      assert.equal(snap.status, 'telemetry');
      assert.deepEqual([snap.windows[0].id, snap.windows[0].used], ['creditsUsed', 2]);
      assert.equal(snap.telemetry.totalRequests, 2);
    } finally { process.env.USERPROFILE = home; process.env.HOME = home; }
    const empty = path.join(wb, 'empty.db');
    new sqlite.DatabaseSync(empty).close();
    assert.equal((await readWorkBuddyUsage(empty)).supported, false);
  } finally {
    await fsp.rm(wb, { recursive: true, force: true });
  }
});

test('Manifest, locales, icon, detail PNG preview, and client.js static invariants all hold', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.dsh?.bundle?.patch);
  assert.ok(fs.existsSync(path.join(ROOT, pkg.icon)), `icon missing: ${pkg.icon}`);
  assert.ok(fs.existsSync(path.join(ROOT, pkg.dsh.bundle.patch)), 'cordis.patch.yml missing');

  // Verify every locale meta.detail and every markdown image inside it exists and is < 5 MiB
  for (const loc of ['locale/en.json', 'locale/zh.json']) {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, loc), 'utf8'));
    assert.ok(j.meta?.title && j.meta?.description && j.meta?.detail, `missing meta in ${loc}`);
    assert.match(j.meta.description, /dsh-statusbar-config/);
    assert.match(j.meta.description, /zcode-token-usage-statusbar/);
    const detailPath = path.join(ROOT, j.meta.detail);
    assert.ok(fs.existsSync(detailPath), `detail missing: ${j.meta.detail}`);
    const md = fs.readFileSync(detailPath, 'utf8');
    const imgs = [...md.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]);
    assert.ok(imgs.length >= 1, `detail ${j.meta.detail} should have a preview image`);
    for (const imgRel of imgs) {
      const imgAbs = path.resolve(path.dirname(detailPath), imgRel);
      assert.ok(fs.existsSync(imgAbs), `detail image missing: ${imgAbs}`);
      const st = fs.statSync(imgAbs);
      assert.ok(st.size > 100 && st.size < 5 * 1024 * 1024, `detail image size out of bounds: ${st.size}`);
    }
  }

  // Verify client.js has 0 hook-order violations, 0 CSS hex literals, and 100% zh/en key parity
  const cli = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8');
  const cliLines = cli.split('\n');
  cliLines.forEach((l, i) => {
    const m = /^(\s*)function\s+[A-Z]\w+\s*\(/.exec(l);
    if (!m) return;
    const indent = m[1];
    const bodyLines = [l];
    for (let j = i + 1; j < Math.min(cliLines.length, i + 45); j++) {
      bodyLines.push(cliLines[j]);
      if (cliLines[j] === `${indent}}`) break;
    }
    const body = bodyLines.join('\n');
    const before = body.split('React.use')[0] || '';
    assert.equal(/\breturn\s+null\b/.test(before) && body.includes('React.use'), false, `Hook order violation at client.js:${i + 1}`);
  });
  const cssPart = cli.slice(cli.indexOf('const CSS = `'));
  assert.equal(/#[0-9a-fA-F]{3,6}\b/.test(cssPart), false, 'client.js CSS must use only DSH theme tokens');

  const zhBlock = cli.slice(cli.indexOf('const zh = {'), cli.indexOf('const en = {'));
  const enBlock = cli.slice(cli.indexOf('const en = {'), cli.indexOf('function isZhFallback'));
  const zhKeys = new Set([...zhBlock.matchAll(/^\s*'([^']+)'\s*:/gm)].map((m) => m[1]));
  const enKeys = new Set([...enBlock.matchAll(/^\s*'([^']+)'\s*:/gm)].map((m) => m[1]));
  assert.deepEqual([...zhKeys].filter((k) => !enKeys.has(k)), []);
  assert.deepEqual([...enKeys].filter((k) => !zhKeys.has(k)), []);
});
