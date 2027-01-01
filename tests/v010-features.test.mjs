import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { estimateCacheSavingsCny, estimateUsageCostCny } from '../src/host/pricing.js';
import { normalizeSettings, DEFAULT_SETTINGS } from '../src/host/settings.js';
import { SessionAnalyticsService, parseSessionEventsText } from '../src/host/analytics.js';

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
});
