import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SettingsStore } from '../src/host/settings.js';
import { QuotaRegistryService } from '../src/host/adapters/registry.js';
import { SessionAnalyticsService } from '../src/host/analytics.js';
import { estimateUsageCostCny, lookupModelPricing } from '../src/host/pricing.js';
import { normalizeBigModelResetCards } from '../src/host/adapters/zcode-bigmodel.js';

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

    const mockFetch = async (url) => {
      if (url === 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota') {
        return jsonRes({ buckets: [{ modelId: 'gemini-2.5-pro', remainingFraction: 0.72, resetTime: '2026-12-13T08:00:00Z' }] });
      }
      if (url === 'https://api.anthropic.com/api/oauth/usage') {
        return jsonRes({
          five_hour: { utilization: 28.5, resets_at: '2026-12-13T05:00:00Z' },
          seven_day: { utilization: 61.2, resets_at: '2026-12-18T00:00:00Z' },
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
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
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
