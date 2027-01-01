import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { estimateCacheSavingsCny, estimateUsageCostCny } from '../src/host/pricing.js';
import { normalizeSettings, DEFAULT_SETTINGS, SettingsStore } from '../src/host/settings.js';
import { SessionAnalyticsService, parseSessionEventsText } from '../src/host/analytics.js';
import { FxRateService, parseCfetsUsdCny, parseSinaUsdCny, parseOpenErUsdCny, parseFrankfurterUsdCny } from '../src/host/fx-rate.js';

const CLIENT = new URL('../client.js', import.meta.url);

test('estimateCacheSavingsCny and estimateUsageCostCny compute Prompt Cache savings accurately', () => {
  // DeepSeek: input=2.0, cacheRead=0.2 -> diff=1.8 CNY per 1M tokens
  const saved = estimateCacheSavingsCny({ model: 'deepseek-chat', cacheRead: 1_000_000 });
  assert.equal(saved, 1.8);
  assert.equal(estimateCacheSavingsCny({ model: 'deepseek-chat', cacheRead: 0 }), 0);

  const est = estimateUsageCostCny({
    model: 'deepseek-chat',
    uncachedInput: 500_000,
    cacheRead: 1_000_000,
    output: 250_000,
  });
  // 0.5*2 + 1*0.2 + 0.25*8 = 1 + 0.2 + 2 = 3.2
  assert.equal(est.costCny, 3.2);
  assert.equal(est.cacheSavedCny, 1.8);
  assert.equal(est.isFallback, false);
});

test('normalizeSettings sanitizes pricing (currency, rate, multiplier, budgets) and alerts', () => {
  const def = normalizeSettings({});
  assert.deepEqual(def.pricing, DEFAULT_SETTINGS.pricing);
  assert.deepEqual(def.alerts, DEFAULT_SETTINGS.alerts);

  const custom = normalizeSettings({
    pricing: {
      currency: 'USD',
      usdToCnyRate: 7.1,
      discountMultiplier: 0.3,
      dailyBudget: 15.5,
      monthlyBudget: 200,
    },
    alerts: {
      enabled: true,
      lowRemainingPct: 20,
      lowBalanceAmount: 5,
      resetReadyNotice: false,
    },
  });
  assert.equal(custom.pricing.currency, 'USD');
  assert.equal(custom.pricing.usdToCnyRate, 7.1);
  assert.equal(custom.pricing.discountMultiplier, 0.3);
  assert.equal(custom.pricing.dailyBudget, 15.5);
  assert.equal(custom.pricing.monthlyBudget, 200);
  assert.equal(custom.alerts.lowRemainingPct, 20);
  assert.equal(custom.alerts.lowBalanceAmount, 5);
  assert.equal(custom.alerts.resetReadyNotice, false);

  const bad = normalizeSettings({
    pricing: { currency: 'EUR', usdToCnyRate: -5, discountMultiplier: 999, dailyBudget: -10, monthlyBudget: NaN },
    alerts: { enabled: 'yes', lowRemainingPct: 150, lowBalanceAmount: -3 },
  });
  assert.equal(bad.pricing.currency, 'CNY');
  assert.equal(bad.pricing.usdToCnyRate, 7.25);
  assert.equal(bad.pricing.discountMultiplier, 10);
  assert.equal(bad.pricing.dailyBudget, 0);
  assert.equal(bad.pricing.monthlyBudget, 0);
  assert.equal(bad.alerts.lowRemainingPct, 99);
  assert.equal(bad.alerts.lowBalanceAmount, 0);
});

test('SessionAnalyticsService aggregates cacheSavedCny, projectBreakdown (cwd), and monthly dock cost', async () => {
  const now = new Date(2027, 0, 15, 14, 0, 0).getTime();
  const makeEvents = (ts, model, inputTokens, cacheReadTokens, outputTokens) => [
    { type: 'model/selection', time: ts - 2000, data: { provider: 'deepseek', model } },
    {
      type: 'assistant/message',
      time: ts,
      data: {
        turn: 1,
        usage: { inputTokens, cacheReadTokens, outputTokens },
      },
    },
  ];
  const s1 = parseSessionEventsText(
    [makeEvents(now, 'deepseek-chat', 100_000, 1_000_000, 50_000).map((e) => JSON.stringify(e)).join('\n')],
    { sessionId: 's1', cwd: '/mnt/d/Projects/alpha-app' },
  );
  const s2 = parseSessionEventsText(
    [makeEvents(now - 2 * 86_400_000, 'glm-5.4', 200_000, 500_000, 100_000).map((e) => JSON.stringify(e)).join('\n')],
    { sessionId: 's2', cwd: '/mnt/d/Projects/beta-service' },
  );
  const svc = new SessionAnalyticsService({ now: () => now });
  svc.ensureScanned = async () => {};
  svc._allSessions = () => [s1, s2];

  const an = await svc.getAnalytics({ scope: 'all', range: 'month', month: '2027-01' });
  assert.ok(an.summary.cacheSavedCny > 3.0, `expected > 3.0 CNY saved, got ${an.summary.cacheSavedCny}`);
  assert.equal(an.projectBreakdown.length, 2);
  assert.equal(an.projectBreakdown[0].label, 'alpha-app');
  assert.equal(an.projectBreakdown[1].label, 'beta-service');
  assert.ok(an.projectBreakdown[0].totalTokens > an.projectBreakdown[1].totalTokens);
  assert.ok(an.projectBreakdown[0].cacheSavedCny > 0);
  assert.ok(an.projectBreakdown[0].sharePercent > 50);

  const dock = await svc.getDockSummary({ sessionId: 's1' });
  assert.ok(dock.today.estCostCny > 0);
  assert.ok(dock.today.cacheSavedCny > 0);
  assert.ok(dock.month.estCostCny > dock.today.estCostCny);
});

test('Client helpers handle multi-currency cost, discount multiplier, quota alerts, reset recovery, and CSV export', async () => {
  const source = await fs.readFile(CLIENT, 'utf8');
  assert.doesNotMatch(source, /\p{Extended_Pictographic}/u);
  const start = source.indexOf('    const DEFAULT_PRICING =');
  const end = source.indexOf('    const DATA_AFFECTING_KEYS =', start);
  assert.ok(start >= 0 && end > start);

  const { convertEstCost, formatEstCost, evaluateQuotaAlerts, buildAnalyticsCsv } = runInNewContext(
    `${source.slice(start, end)}\n({ convertEstCost, formatEstCost, evaluateQuotaAlerts, buildAnalyticsCsv })`,
    {
      DEFAULT_DOCK_ITEMS: {},
      DEFAULT_AUTO_REDEEM: {},
      formatCurrencyAmount: (amt, cur) => `${cur === 'USD' ? '$' : '¥'}${Number(amt).toFixed(2)}`,
    },
  );

  // CNY & USD & relay discount
  assert.equal(formatEstCost(10, { currency: 'CNY', discountMultiplier: 1 }), '¥10.00');
  assert.equal(formatEstCost(10, { currency: 'CNY', discountMultiplier: 0.3 }), '¥3.00');
  assert.equal(formatEstCost(7.25, { currency: 'USD', usdToCnyRate: 7.25, discountMultiplier: 1 }), '$1.00');
  assert.equal(formatEstCost(0.01, { currency: 'USD', usdToCnyRate: 7.25, discountMultiplier: 1 }, { showSmall: true }), '<$0.01');
  assert.equal(convertEstCost(14.5, { currency: 'USD', usdToCnyRate: 7.25, discountMultiplier: 0.5 }).amount, 1);

  // Low remaining % alert + low balance alert
  const snapLow = {
    adapterId: 'zcode',
    shortName: 'ZCode',
    status: 'ok',
    windows: [{ id: '5h', label: '5小时', labelEn: '5h', remainingPercent: 10 }],
    balance: { amount: 4.5, currency: 'CNY' },
  };
  const { lowAlerts } = evaluateQuotaAlerts(null, snapLow, { enabled: true, lowRemainingPct: 15, lowBalanceAmount: 10 }, true);
  assert.equal(lowAlerts.length, 2);
  assert.match(lowAlerts[0].text, /10%/);
  assert.match(lowAlerts[1].text, /¥4\.50/);

  // Unlimited plan should not trigger percentage alert
  const snapUnlim = { ...snapLow, plan: { level: 'unlimited' }, balance: null };
  assert.equal(evaluateQuotaAlerts(null, snapUnlim, { enabled: true, lowRemainingPct: 15 }, false).lowAlerts.length, 0);

  // Reset recovery notice when window recovers from <50% to >=95%
  const prevSnap = {
    adapterId: 'zcode',
    shortName: 'ZCode',
    status: 'ok',
    windows: [{ id: '5h', label: '5小时', labelEn: '5h', remainingPercent: 12, resetsAt: 1000 }],
  };
  const nextSnap = {
    adapterId: 'zcode',
    shortName: 'ZCode',
    status: 'ok',
    windows: [{ id: '5h', label: '5小时', labelEn: '5h', remainingPercent: 100, resetsAt: 2000 }],
  };
  const { resetNotices } = evaluateQuotaAlerts(prevSnap, nextSnap, { enabled: true, resetReadyNotice: true }, true);
  assert.equal(resetNotices.length, 1);
  assert.match(resetNotices[0].text, /100%/);

  // CSV export
  const csv = buildAnalyticsCsv({
    scope: 'all',
    range: '7d',
    summary: { requests: 5, totalTokens: 10000, cacheRead: 6000, cacheHitPercent: 60, estCostCny: 7.25, cacheSavedCny: 3.625, avgTps: 45 },
    modelsBreakdown: [{ model: 'deepseek-chat', requests: 5, totalTokens: 10000, cacheHitPercent: 60, estCostCny: 7.25, cacheSavedCny: 3.625, avgTps: 45 }],
    projectBreakdown: [{ cwd: '/tmp/my,proj', label: 'my,proj', requests: 5, totalTokens: 10000, cacheRead: 6000, cacheHitPercent: 60, estCostCny: 7.25, cacheSavedCny: 3.625, avgTps: 45 }],
  }, { currency: 'USD', usdToCnyRate: 7.25, discountMultiplier: 1 });
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /EstCost\(USD\)/);
  assert.match(csv, /"\/tmp\/my,proj"/);
  assert.match(csv, /1\.00,0\.50/);

  // Regression guard: overview tab must format formatResetCountdown({ countdown, exact }) into a string, never pass the object as a React child
  assert.match(source, /formatResetCountdown\(w\.resetsAt,\s*Date\.now\(\),\s*zhFlag/);
  assert.match(source, /\[cd\.countdown,\s*cd\.exact\]\.filter\(Boolean\)\.join/);

  // Medium #2: Low-balance alert converts USD balance to CNY before comparing against CNY threshold
  const usdSnap = {
    adapterId: 'openai',
    shortName: 'OpenAI',
    status: 'ok',
    windows: [],
    balance: { amount: 4.5, currency: 'USD' }, // 4.5 * 7.25 = 32.625 CNY > 10 CNY -> must NOT alert
  };
  assert.equal(
    evaluateQuotaAlerts(null, usdSnap, { enabled: true, lowRemainingPct: 0, lowBalanceAmount: 10 }, true, { currency: 'CNY', usdToCnyRate: 7.25 }).lowAlerts.length,
    0,
  );
  // $1.00 USD = 7.25 CNY <= 10 CNY -> MUST alert
  const usdLowSnap = { ...usdSnap, balance: { amount: 1.0, currency: 'USD' } };
  assert.equal(
    evaluateQuotaAlerts(null, usdLowSnap, { enabled: true, lowRemainingPct: 0, lowBalanceAmount: 10 }, true, { currency: 'CNY', usdToCnyRate: 7.25 }).lowAlerts.length,
    1,
  );

  // Medium #3: CSV formula injection neutralized for leading =, +, -, @
  const formulaCsv = buildAnalyticsCsv({
    scope: 'all',
    range: 'all',
    summary: { requests: 1, totalTokens: 100, cacheRead: 0, estCostCny: 0, cacheSavedCny: 0 },
    modelsBreakdown: [{ model: '=cmd|"/C calc"!A0', requests: 1, totalTokens: 100, estCostCny: 0, cacheSavedCny: 0 }],
    projectBreakdown: [{ cwd: '+SUM(A1:A2)', label: '+SUM(A1:A2)', requests: 1, totalTokens: 100, cacheRead: 0, estCostCny: 0, cacheSavedCny: 0 }],
  }, { currency: 'CNY', discountMultiplier: 1 });
  assert.match(formulaCsv, /"'=cmd\|""\/C calc""!A0"/);
  assert.match(formulaCsv, /'\+SUM\(A1:A2\)/);
});

test('Audit fixes: nested settings partial update preserves custom fields, pricing guards Infinity, analytics returns 400 on invalid dates and preserves POSIX cwd case', async () => {
  // Medium #1: partial nested update preserves other fields
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dqs-audit-settings-'));
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    await store.update({
      pricing: { currency: 'USD', usdToCnyRate: 7.1, discountMultiplier: 0.3, dailyBudget: 15, monthlyBudget: 200 },
      alerts: { enabled: true, lowRemainingPct: 20, lowBalanceAmount: 5, resetReadyNotice: false },
    });
    const afterPricing = await store.update({ pricing: { currency: 'CNY' } });
    assert.equal(afterPricing.pricing.currency, 'CNY');
    assert.equal(afterPricing.pricing.usdToCnyRate, 7.1);
    assert.equal(afterPricing.pricing.discountMultiplier, 0.3);
    assert.equal(afterPricing.pricing.dailyBudget, 15);
    assert.equal(afterPricing.pricing.monthlyBudget, 200);
    const afterAlerts = await store.update({ alerts: { lowRemainingPct: 10 } });
    assert.equal(afterAlerts.alerts.lowRemainingPct, 10);
    assert.equal(afterAlerts.alerts.lowBalanceAmount, 5);
    assert.equal(afterAlerts.alerts.resetReadyNotice, false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }

  // Low #4: Infinity guarded in pricing
  assert.equal(estimateCacheSavingsCny({ model: 'deepseek-chat', cacheRead: Infinity }), 0);
  const infEst = estimateUsageCostCny({ model: 'deepseek-chat', uncachedInput: Infinity, cacheRead: Infinity, output: NaN });
  assert.equal(infEst.costCny, 0);
  assert.equal(infEst.cacheSavedCny, 0);

  // Low #5 & #6: invalid date range sets statusCode=400, POSIX cwd case & '/' root preserved
  const now = new Date(2027, 0, 15, 14, 0, 0).getTime();
  const makeSession = (id, cwd) => parseSessionEventsText([
    JSON.stringify({ type: 'model/selection', time: now - 1000, data: { provider: 'deepseek', model: 'deepseek-chat' } }),
    JSON.stringify({ type: 'assistant/message', time: now, data: { turn: 1, usage: { inputTokens: 100, outputTokens: 50 } } }),
  ], { sessionId: id, cwd });
  const svc = new SessionAnalyticsService({ now: () => now });
  svc.ensureScanned = async () => {};
  svc._allSessions = () => [makeSession('s1', '/srv/App'), makeSession('s2', '/srv/app'), makeSession('s3', '/')];
  await assert.rejects(
    svc.getAnalytics({ range: 'dates:2027-01-20:2027-01-10' }),
    (err) => err.statusCode === 400 && /Invalid date range/.test(err.message),
  );
  const an = await svc.getAnalytics({ scope: 'all', range: 'all' });
  const labels = an.projectBreakdown.map((p) => p.cwd).sort();
  assert.deepEqual(labels, ['/', '/srv/App', '/srv/app']);
  assert.equal(an.projectBreakdown.find((p) => p.cwd === '/').label, '/');
});

test('FxRateService parses CFETS, OpenER, and ECB Frankfurter payloads with fallback and 24h cache', async () => {
  assert.deepEqual(parseCfetsUsdCny({
    data: { lastDate: '2027-01-02 09:15' },
    records: [
      { vrtEName: 'EUR/CNY', price: '7.6543', sDate: '2027-01-02' },
      { vrtEName: 'USD/CNY', price: '7.1842', sDate: '2027-01-02' },
    ],
  }), { rate: 7.1842, date: '2027-01-02', source: 'CFETS', sourceLabel: '中国外汇交易中心 (CFETS)' });

  assert.deepEqual(parseOpenErUsdCny({
    time_last_update_utc: 'Fri, 02 Jan 2027 00:00:01 +0000',
    rates: { CNY: 7.1915 },
  }), { rate: 7.1915, date: '2027-01-02', source: 'OpenER', sourceLabel: 'Open ER-API' });

  assert.deepEqual(parseFrankfurterUsdCny({
    date: '2027-01-02',
    rates: { CNY: 7.189 },
  }), { rate: 7.189, date: '2027-01-02', source: 'ECB', sourceLabel: 'European Central Bank (Frankfurter)' });

  assert.deepEqual(parseSinaUsdCny('var hq_str_fx_susdcny="00:25:00,6.6665,6.6675,6.6670,2027-01-02,美元/人民币";'), {
    rate: 6.6665, date: '2027-01-02', source: 'SinaFX', sourceLabel: '新浪外汇在岸汇率',
  });

  assert.equal(parseCfetsUsdCny({ records: [{ vrtEName: 'USD/CNY', price: '999' }] }), null);

  // Primary fails -> falls back to Sina -> cached on second call
  const calls = [];
  const svc = new FxRateService({
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.includes('chinamoney.com.cn')) return { ok: false, status: 503 };
      if (url.includes('hq.sinajs.cn')) {
        return { ok: true, text: async () => 'var hq_str_fx_susdcny="00:25:00,6.6665,6.6675,2027-01-02";' };
      }
      throw new Error('unexpected');
    },
  });
  const r1 = await svc.getUsdCny();
  assert.equal(r1.rate, 6.6665);
  assert.equal(r1.source, 'SinaFX');
  assert.equal(r1.cached, false);
  assert.equal(calls.length, 2);

  const r2 = await svc.getUsdCny();
  assert.equal(r2.cached, true);
  assert.equal(calls.length, 2);
});
