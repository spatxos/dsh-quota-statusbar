import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { runInNewContext } from 'node:vm';
import { SettingsStore, normalizeSettings } from '../src/host/settings.js';
import { normalizeBigModelQuota, normalizeBigModelSubscription } from '../src/host/adapters/zcode-bigmodel.js';
import { QuotaRegistryService, HOVER_THROTTLE_MS } from '../src/host/adapters/registry.js';
import { SessionAnalyticsService, parseSessionEventsText } from '../src/host/analytics.js';
import { DSH_THIRD_PARTY_CATALOG, DSH_PROTOCOL_LABELS } from '../src/host/adapters/dsh-dynamic.js';
import { apply as applyHost } from '../index.js';

async function makeTempDir(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

test('turn footer accepts TurnLocation and legacy numeric turns for host and live readings', async () => {
  const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8');
  let client;
  const window = { __ModuleLoader__: { load: (entry) => { client = entry; } } };
  runInNewContext(source, { window, document: { documentElement: { lang: 'en' } } });
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useSyncExternalStore: (_, read) => read(),
    useMemo: (read) => read(),
  };
  const plugin = client.factory((id) => id === 'react' ? react : {});
  let Footer;
  plugin.apply({
    effect() {},
    slots: {
      inject(name, setup) { if (name === 'conversation.chat.turnTail') setup(); },
      register(_, component) { Footer = component; },
    },
  });
  const sessionTurns = { 7: { model: 'example', segments: 1, avgTps: 42 } };
  const store = { getSnapshot: () => ({
    settings: { enabled: true, turnRateLineEnabled: true },
    dockSummaryByKey: { 's|': { sessionTurns } },
  }) };
  const render = turn => Footer({ store, sessionId: 's', turn,
    useChat: select => select({ legacy: { nodes: [{ kind: 'assistant', turn: 8 }] } }),
  });
  for (const id of [7, 8]) {
    const result = render({ turn: id, status: 'closed' });
    assert.equal(result?.props['data-dsh-turn-rate'], String(id));
    assert.deepEqual(result, render(id));
  }
  assert.equal(render({ turn: 9 }), null);
});

test('normalizeSettings sanitizes bounds, enforces QUOTA_ custom refs, and strips secret-looking extra keys', () => {
  const s = normalizeSettings({
    chipPlacement: 'invalid-place',
    quotaDisplayMode: 'remaining',
    speedDisplayMode: 'average',
    refreshIntervalSec: 12,
    dockItems: { speed: true, total: true },
    providerOverrides: {
      grok: {
        baseUrl: 'https://example.com/quota',
        extra: { teamId: 'team-1', apiKey: 'LEAKED', secretToken: 'LEAKED' },
      },
    },
    customAdapters: [{
      id: 'evil',
      name: 'Evil',
      url: 'https://evil.example/steal',
      credentialRef: 'ZAI_CODING_CN_API_KEY',
    }],
  });
  assert.equal(s.chipPlacement, 'composer');
  assert.equal(s.quotaDisplayMode, 'remaining');
  assert.equal(s.speedDisplayMode, 'average');
  assert.equal(normalizeSettings({}).speedDisplayMode, 'latest');
  assert.equal(normalizeSettings({ speedDisplayMode: 'invalid' }).speedDisplayMode, 'latest');
  assert.equal(s.refreshIntervalSec, 60);
  assert.equal(s.replaceNativeStats, true);
  assert.equal(s.turnRateCompact, false);
  assert.equal(normalizeSettings({}).turnRateCompact, false);
  assert.equal(normalizeSettings({ turnRateCompact: true }).turnRateCompact, true);
  assert.equal(normalizeSettings({ turnRateCompact: 'yes' }).turnRateCompact, false);
  assert.equal(s.dockItems.total, true);
  assert.equal(s.dockItems.speed, true);
  assert.equal(s.providerOverrides.grok.extra.teamId, 'team-1');
  assert.equal('apiKey' in s.providerOverrides.grok.extra, false);
  assert.equal('secretToken' in s.providerOverrides.grok.extra, false);
  // Custom HTTP adapters cannot read unrelated DSH provider credentials
  assert.ok(s.customAdapters[0].credentialRef.startsWith('QUOTA_CUSTOM_'));
});


async function previewClient(localStorage, React = {}, MutationObserver) {
  const { runInNewContext } = await import('node:vm');
  const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8');
  let client;
  const window = { localStorage, __ModuleLoader__: { load({ factory }) { client = factory(() => React); } } };
  runInNewContext(source.replace("inject: ['slots', 'locale'],",
    "createDockDisplay, dockLayout, DockPreview, en, zh, inject: ['slots', 'locale'],"), { window, MutationObserver });
  return client;
}

test('Dock gear defaults on, survives reload, can be restored and works without storage', async () => {
  const data = new Map();
  const { createDockDisplay } = await previewClient({ getItem: k => data.get(k), setItem: (k, v) => data.set(k, v) });
  const display = createDockDisplay();
  assert.equal(display.getSnapshot().gear, true);
  const changes = [];
  const stop = display.subscribe(() => changes.push(display.getSnapshot().gear));
  display.setGear(false);
  assert.equal(createDockDisplay().getSnapshot().gear, false);
  stop();
  display.setGear(true);
  assert.deepEqual(changes, [false]);
  assert.equal(createDockDisplay().getSnapshot().gear, true);
  const memoryOnly = (await previewClient()).createDockDisplay();
  memoryOnly.setGear(false);
  assert.equal(memoryOnly.getSnapshot().gear, false);
});

test('Dock preview mirrors only dock controls and falls back to a localized layout on detach', async () => {
  let live, effect, observer, disconnected = false;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useSyncExternalStore: (_, read) => read(),
    useState: () => [live, next => { live = next; }],
    useEffect: fn => { effect = fn; },
  };
  class Observer {
    constructor(read) { observer = read; }
    observe() {}
    disconnect() { disconnected = true; }
  }
  const { createDockDisplay, dockLayout, DockPreview, en, zh } = await previewClient(undefined, React, Observer);
  const display = createDockDisplay();
  const settings = { enabled: true, statusbarEnabled: true, chipPlacement: 'both', dockItems: { speed: true } };
  const t = k => en[k];
  const render = () => DockPreview({ display, settings, t });
  const metric = { matches: () => true, textContent: '20 t/s' };
  display.setDock({ children: [metric, { matches: () => false, textContent: 'popover' }] });
  render();
  const cleanup = effect();
  assert.deepEqual([...live.labels], ['20 t/s']);
  metric.textContent = '30 t/s';
  observer();
  assert.match(JSON.stringify(render()), /30 t\/s/);
  cleanup();
  assert.ok(disconnected);
  display.setDock(null);
  render().children[0].children[0].props.onChange({ currentTarget: { checked: false } });
  assert.equal(display.getSnapshot().gear, false);
  assert.match(JSON.stringify(render()), /Dock layout preview/);
  assert.deepEqual([...dockLayout(settings, false, t)], ['Quota', en['item.speed']]);
  settings.template = ' ${model} ';
  assert.deepEqual([...dockLayout(settings, true, k => zh[k])], ['额度', '${model}', zh['an.gearTitle']]);
  settings.statusbarEnabled = false;
  assert.deepEqual([...dockLayout(settings, true, t)], ['Quota']);
  settings.enabled = false;
  assert.equal(dockLayout(settings, true, t).length, 0);
});

test('BigModel quota and subscription normalizers produce exact used/remaining and plan headline fields', () => {
  const quota = normalizeBigModelQuota({
    code: 200,
    success: true,
    data: {
      level: 'max',
      limits: [
        { type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 28000, currentValue: 10136, remaining: 17863, percentage: 36, nextResetTime: 1797074074186 },
        { type: 'CREDIT_LIMIT', unit: 6, number: 1, usage: 140000, currentValue: 103648, remaining: 36351, percentage: 74, nextResetTime: 1797233636973 },
      ],
    },
  });
  assert.equal(quota.noPlan, false);
  assert.equal(quota.windows.length, 2);
  assert.equal(quota.windows[0].id, 'fiveHour');
  assert.equal(quota.windows[0].usedPercent, 36.2);
  assert.equal(quota.windows[0].remainingPercent, 63.8);
  assert.equal(quota.windows[1].id, 'weekly');
  assert.equal(quota.windows[1].usedPercent, 74);
  assert.equal(quota.windows[1].remainingPercent, 26);

  const sub = normalizeBigModelSubscription({
    code: 200,
    data: [{
      productName: 'GLM Coding Max',
      version: 'V3',
      status: 'VALID',
      inCurrentPeriod: true,
      autoRenew: 0,
      currentRenewTime: '2026-11-30',
      nextRenewTime: '2027-11-28',
      valid: '2027-11-28 10:00:00-2028-11-28 10:00:00',
    }],
  }, Date.UTC(2026, 11, 12));
  assert.equal(sub.productName, 'GLM Coding Max');
  assert.equal(sub.version, 'V3');
  assert.equal(sub.validEnd, '2027-11-28');
  assert.equal(sub.renewAt, '');
});

test('non-loopback display changes survive polls and reload without a settings POST', async () => {
  const saved = new Map();
  const storage = { getItem: k => saved.get(k), setItem: (k, v) => saved.set(k, v) };
  const requests = [];
  const make = () => displayFixture('https://example.invalid/', storage, async (_, opts) => {
    requests.push(opts.method);
    return Response.json({ settings: { dockItems: { speed: false }, providerOverrides: { demo: {} } } });
  });
  const store = await make();
  await store.loadSettings();
  const keys = ['speed', 'ttft', 'session', 'cache', 'counts', 'durations', 'today', 'total', 'tools'];
  for (const value of [true, false, true]) {
    for (const key of keys) await store.setMetric(key, value);
    await store.loadSettings();
    for (const key of keys) assert.equal(store.state.settings.dockItems[key], value);
  }
  await store.updateSettings({ turnRateLineEnabled: false });
  const next = await make();
  await next.loadSettings();
  assert.equal(next.state.settings.turnRateLineEnabled, false);
  assert.equal(next.state.settings.dockItems.speed, true);
  assert.ok(requests.every(method => method === 'GET'));
  assert.doesNotMatch([...saved.values()].join(''), /providerOverrides/);
  const blocked = await displayFixture('https://example.invalid/', {
    getItem() { throw Error('unavailable'); }, setItem() { throw Error('unavailable'); },
  }, async () => Response.json({ settings: {} }));
  await blocked.loadSettings();
  await blocked.setMetric('total', true);
  assert.ok(blocked.state.displayTemporary && blocked.state.settings.dockItems.total);
});

async function displayFixture(url, localStorage, fetch) {
  const { runInNewContext } = await import('node:vm');
  const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8');
  let client;
  const window = { location: new URL(url), localStorage, setTimeout, clearTimeout,
    __ModuleLoader__: { load(entry) { client = entry; } } };
  runInNewContext(source.replace("inject: ['slots', 'locale'],", 'ClientQuotaStore,'),
    { window, fetch, URL, URLSearchParams, AbortController });
  const { ClientQuotaStore } = client.factory(() => ({}));
  return new ClientQuotaStore();
}

test('rapid local changes coalesce in order; failed writes roll back and stale reads lose', async () => {
  const writes = [];
  let release, fail = false;
  const gate = new Promise(resolve => { release = resolve; });
  const store = await displayFixture('http://localhost/', {}, async (_, opts) => {
    const settings = JSON.parse(opts.body).settings;
    writes.push(settings);
    await gate;
    return fail ? Response.json({ ok: false }, { status: 403 }) : Response.json({ settings });
  });
  store.state.settingsLoaded = true;
  const old = store.dockRevision;
  const first = store.setMetric('speed', false);
  void store.setMetric('ttft', false);
  void store.setMetric('total', true);
  assert.equal(store.state.settings.dockItems.total, true);
  assert.equal(writes.length, 1);
  release();
  await first;
  assert.equal(writes.length, 2);
  assert.equal(writes[1].dockItems.speed, false);
  assert.equal(writes[1].dockItems.ttft, false);
  assert.equal(writes[1].dockItems.total, true);
  assert.equal(store.acceptSettings({}, old).dockItems.total, true);
  fail = true;
  await store.setMetric('total', false);
  assert.ok(store.state.dockError && store.state.settings.dockItems.total);
});

test('Model-based automatic routing covers all 12 built-in providers and custom overrides', async () => {
  const dir = await makeTempDir('dqs-route-');
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    const reg = new QuotaRegistryService({ settingsStore: store, env: {} });

    const cases = [
      ['zai-coding-cn', 'GLM-5.4', 'zcode-bigmodel'],
      ['modlens-zai-coding-cn', 'GLM-5.4', 'zcode-bigmodel'],
      ['custom-relay', 'glm-4.5', 'zcode-bigmodel'],
      ['deepseek', 'deepseek-chat', 'deepseek'],
      ['modlens-deepseek-account', 'deepseek-reasoner', 'deepseek'],
      ['openai-codex', 'gpt-5-codex', 'codex'],
      ['anthropic', 'claude-sonnet-4-5', 'claude'],
      ['google', 'gemini-2.5-pro', 'gemini'],
      ['xai', 'grok-4', 'grok'],
      ['minimax', 'MiniMax-M1', 'minimax'],
      ['moonshot', 'kimi-k2', 'kimi'],
      ['antigravity', 'agy-vision', 'antigravity'],
      ['oh-my-pi', 'omp-default', 'oh-my-pi'],
      ['workbuddy', 'wb-coder', 'workbuddy'],
      ['github-copilot', 'copilot-gpt-5', 'copilot'],
    ];

    for (const [provider, model, expected] of cases) {
      const res = reg.resolveAdapter({ provider, model });
      assert.equal(res.adapter?.id, expected, `expected ${provider}/${model} -> ${expected}, got ${res.adapter?.id}`);
    }

    await store.update({
      providerOverrides: {
        'zcode-bigmodel': { modelPatterns: ['my-corp-gateway'] },
      },
    });
    const customRes = reg.resolveAdapter({ provider: 'my-corp-gateway', model: 'internal-x' });
    assert.equal(customRes.adapter?.id, 'zcode-bigmodel');
    assert.equal(customRes.matchReason, 'user-pattern');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Custom HTTP adapter, drop-in .mjs adapter, and programmatic registerAdapter work end-to-end', async () => {
  const dir = await makeTempDir('dqs-ext-');
  const dropinDir = path.join(dir, 'dropins');
  await fs.mkdir(dropinDir, { recursive: true });
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    await store.update({
      customAdapters: [{
        id: 'acme',
        name: 'Acme Relay',
        kind: 'plan',
        matchPattern: 'acme',
        url: 'https://acme.example/quota',
        method: 'GET',
        authHeader: 'Authorization',
        authPrefix: 'Bearer ',
        credentialRef: 'QUOTA_CUSTOM_ACME_KEY',
        paths: {
          fiveHourUsed: 'data.win5h.pct',
          weeklyUsed: 'data.win7d.pct',
          planName: 'data.plan',
        },
      }],
    });

    await fs.writeFile(path.join(dropinDir, 'custom-drop.mjs'), `
      export default {
        id: 'dropin-demo',
        name: 'Dropin Demo',
        category: 'balance',
        match({ providerId }) { return providerId === 'drop-prov' ? 99 : 0; },
        async resolveSource() { return { source: 'dropin-test', fingerprint: 'dp1' }; },
        async fetch() {
          return {
            adapterId: 'dropin-demo',
            adapterName: 'Dropin Demo',
            shortName: 'Dropin',
            kind: 'balance',
            status: 'ok',
            source: 'dropin-test',
            balance: { amount: 88.5, currency: 'USD' },
            windows: [],
            fetchedAt: Date.now(),
          };
        },
      };
    `, 'utf8');

    const mockFetch = async (url) => {
      if (url === 'https://acme.example/quota') {
        return {
          ok: true,
          status: 200,
          headers: new Map(),
          text: async () => JSON.stringify({ data: { plan: 'Acme Pro', win5h: { pct: 25 }, win7d: { pct: 50 } } }),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const reg = new QuotaRegistryService({
      settingsStore: store,
      dropinDir,
      fetchImpl: mockFetch,
      env: { QUOTA_CUSTOM_ACME_KEY: 'test-token-123' },
    });

    const acme = await reg.getQuota({ provider: 'acme-cloud', model: 'acme-1' });
    assert.equal(acme.matchedAdapterId, 'custom:acme');
    assert.equal(acme.snapshot.status, 'ok');
    assert.equal(acme.snapshot.plan.productName, 'Acme Pro');
    assert.equal(acme.snapshot.windows[0].usedPercent, 25);
    assert.equal(acme.snapshot.windows[0].remainingPercent, 75);

    const reloaded = await reg.reloadDropinAdapters();
    assert.deepEqual(reloaded.loaded, ['dropin-demo']);
    const drop = await reg.getQuota({ provider: 'drop-prov', model: 'any' });
    assert.equal(drop.matchedAdapterId, 'dropin-demo');
    assert.equal(drop.snapshot.balance.amount, 88.5);

    const dispose = reg.registerAdapter({
      id: 'cordis-demo',
      name: 'Cordis Demo',
      match: ({ providerId }) => (providerId === 'cordis-prov' ? 99 : 0),
      fetch: async () => ({
        adapterId: 'cordis-demo',
        adapterName: 'Cordis Demo',
        shortName: 'Cordis',
        kind: 'plan',
        status: 'ok',
        source: 'plugin',
        windows: [{ id: 'fiveHour', shortLabel: '5时', label: '5小时', usedPercent: 10, remainingPercent: 90 }],
        fetchedAt: Date.now(),
      }),
    });
    const cordisHit = await reg.getQuota({ provider: 'cordis-prov', model: 'm' });
    assert.equal(cordisHit.matchedAdapterId, 'cordis-demo');
    assert.equal(cordisHit.snapshot.windows[0].remainingPercent, 90);
    dispose();
    assert.equal(reg.resolveAdapter({ provider: 'cordis-prov', model: 'm' }).adapter, null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('compact turn action is independent, falls back to the original footer, and labels estimates in both locales', async () => {
  const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8');
  let client, layout, seat, mode;
  const window = { __ModuleLoader__: { load: entry => { client = entry; } } };
  const document = { documentElement: { lang: 'en' }, body: {} };
  runInNewContext(source, { window, document, clearTimeout });
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useSyncExternalStore: (_, read) => read(), useMemo: read => read(),
    useRef: () => ({ current: { ownerDocument: document } }),
    useEffect() {}, useLayoutEffect: fn => { layout = fn; },
    useState: initial => initial === ''
      ? [mode, next => { mode = typeof next === 'function' ? next(mode) : next; }]
      : [seat, next => { seat = next; }],
  };
  const dom = { createPortal: (node, target) => ({ node, target }) };
  const plugin = client.factory(id => id === 'react' ? react : dom);
  const slots = {};
  plugin.apply({ effect() {}, slots: {
    inject(name, setup) { if (name.startsWith('conversation.chat.')) setup(); },
    register(options, component) { slots[options.name] = { options, component }; },
  } });
  const { component: Footer, options } = slots['conversation.chat.turnTail'];
  const action = slots['conversation.chat.assistant-actions'].component();
  const tail = { querySelector: selector => selector === `.${action.props.className}` ? target : null };
  const target = { closest: () => tail };
  const turn = { avgTps: 42, segments: 2, ttftMs: 300, estCostCny: 1.25, isFallbackPrice: true,
    endTs: 1700000000000 };
  const settings = { enabled: true, turnRateLineEnabled: true, turnRateCompact: true };
  const store = { getSnapshot: () => ({ settings,
    dockSummaryByKey: { 's|': { sessionTurns: { 7: turn } } } }) };
  const render = lang => Footer({ ...options.inject(), store, sessionId: 's', turn: { turn: 7 }, t: () => lang });
  // The compact style is opt-in and must not change the default full footer line.
  settings.turnRateCompact = false;
  assert.equal(render('en').props.className, 'dqs-turn-rate');
  assert.equal(render('en').props['data-dsh-turn-rate'], '7');
  settings.turnRateLineEnabled = false;
  assert.equal(render('en'), null);
  settings.turnRateLineEnabled = true;
  settings.turnRateCompact = true;
  // Regression guard for a nullish hostTurn when a cost is available.
  assert.match(source, /hostTurn\?\.isFallbackPrice/);
  assert.doesNotMatch(source, /typeof hostTurn\.isFallbackPrice/);
  for (const lang of ['en', 'zh']) {
    seat = null; mode = '';
    const compact = render(lang);
    const [marker, fallback] = compact.type(compact.props).children;
    assert.equal(fallback.props.className, 'dqs-turn-rate');
    marker.props.ref.current = { closest: () => tail };
    layout();
    const portal = compact.type(compact.props).children[1];
    assert.equal(portal.target, target);
    const button = () => portal.node.type(portal.node.props).children;
    assert.equal(button()[0].children[0], lang === 'zh' ? '预估 ¥1.25' : 'Est. ¥1.25');
    button()[0].props.onClick({ stopPropagation() {} });
    const popup = button()[1];
    assert.equal(popup.target, document.body);
    const text = JSON.stringify(popup.node.children);
    assert.match(text, lang === 'zh' ? /非实际扣费/ : /not a charge/);
    assert.match(text, lang === 'zh' ? /通用参考价/ : /Fallback rates/);
    assert.match(text, lang === 'zh' ? /首字延迟/ : /TTFT/);
    assert.match(text, lang === 'zh' ? /时间/ : /Time/);
    button()[0].props.onClick({ stopPropagation() {} });
    assert.equal(button()[0].props['aria-expanded'], false);
  }
  turn.estCostCny = 0.003;
  assert.equal(render('en').props.cost, 'Est. <¥0.01');
  for (turn.estCostCny of [0, -1, NaN, Infinity, undefined]) {
    const { cost, speed } = render('en').props;
    assert.equal(cost, '');
    assert.match(speed, /42.*tok\/s/);
  }
});

test('Hover refresh enforces 60s throttle while manual refresh bypasses cache immediately', async () => {
  const dir = await makeTempDir('dqs-throttle-');
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    let clock = 1_700_000_000_000;
    let fetchCount = 0;

    const reg = new QuotaRegistryService({ settingsStore: store, now: () => clock, env: {} });
    reg.registerAdapter({
      id: 'mock-throttled',
      name: 'Mock',
      match: ({ providerId }) => (providerId === 'mock-p' ? 100 : 0),
      fetch: async () => {
        fetchCount += 1;
        return {
          adapterId: 'mock-throttled',
          adapterName: 'Mock',
          shortName: 'Mock',
          kind: 'plan',
          status: 'ok',
          source: 'mock',
          windows: [{ id: 'fiveHour', shortLabel: '5时', label: '5小时', usedPercent: fetchCount * 10, remainingPercent: 100 - fetchCount * 10 }],
          fetchedAt: clock,
        };
      },
    });

    await reg.getQuota({ provider: 'mock-p', model: 'm1', reason: 'poll' });
    assert.equal(fetchCount, 1);

    // By default hoverRefreshEnabled is false: hover never triggers a network refetch
    clock += HOVER_THROTTLE_MS + 5_000;
    await reg.getQuota({ provider: 'mock-p', model: 'm1', reason: 'hover' });
    assert.equal(fetchCount, 1);

    // When opt-in hoverRefreshEnabled is enabled, 60s throttle is enforced
    await store.update({ hoverRefreshEnabled: true });
    await reg.getQuota({ provider: 'mock-p', model: 'm1', reason: 'hover' });
    assert.equal(fetchCount, 2);

    clock += 15_000;
    await reg.getQuota({ provider: 'mock-p', model: 'm1', reason: 'hover' });
    assert.equal(fetchCount, 2);

    clock += HOVER_THROTTLE_MS;
    await reg.getQuota({ provider: 'mock-p', model: 'm1', reason: 'hover' });
    assert.equal(fetchCount, 3);

    clock += 1_000;
    const manual = await reg.getQuota({ provider: 'mock-p', model: 'm1', reason: 'manual' });
    assert.equal(fetchCount, 4);
    assert.equal(manual.snapshot.windows[0].usedPercent, 40);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// Exercise the browser factory without adding React or a DOM to the host test suite.
async function loadMenuField(React, document, Menu) {
  const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8');
  const vm = await import('node:vm');
  let factory;
  const window = { __ModuleLoader__: { load: entry => { factory = entry.factory; } } };
  vm.runInNewContext(source.replace('function QuotaPopover(',
    'return { MenuField, shouldDismissPanel, isPanelTarget }; function QuotaPopover('), { window, document });
  return factory(name => {
    if (name === 'react') return React;
    if (name === 'react-dom') return {};
    if (name === '@deepseek-ai/dsh-client-ui-primitives' && Menu) return { Menu };
    throw new Error(`Unavailable: ${name}`);
  });
}

test('menu fields use native selects when the client has no primitives', async () => {
  assert.equal((await loadMenuField({}, {})).MenuField, 'select');
});

test('menu fields handle keyboard, hover lock, controlled values and portal dismissal', async () => {
  let expanded = false, cleanup, list;
  const React = {
    createElement: (type, props, children) => ({ type, props: { ...props, children } }),
    Children: { toArray: children => children.flat() }, isValidElement: child => !!child?.props,
    useRef: current => ({ current }), useCallback: fn => fn,
    useState: () => [expanded, next => { expanded = next; }],
    useEffect: effect => { cleanup?.(); cleanup = effect(); },
  };
  const Menu = () => {};
  const document = { querySelector: selector => selector === list };
  const { MenuField, shouldDismissPanel, isPanelTarget } = await loadMenuField(React, document, Menu);
  const locks = [], changes = [];
  const option = (value, disabled) => React.createElement('option', { value, disabled }, `Label ${value}`);
  const render = disabled => MenuField({
    value: '', disabled, children: [option(''), [option(60), option(90, true)]], 'aria-label': 'Interval',
    onFocus: () => locks.push(true), onBlur: () => locks.push(false),
    onChange: e => changes.push([e.target.value, e.currentTarget.value]),
  });
  const initial = render();
  assert.equal(initial.type, Menu);
  assert.equal(initial.props.anchor.props['aria-label'], 'Interval');
  initial.props.anchor.props.onKeyDown({ key: 'ArrowDown', preventDefault() {} });
  const menu = render().props;
  assert.equal(menu.open && menu.portal, true);
  assert.equal(menu.selectedId, menu.items[0].id);
  assert.deepEqual(locks, [true]);
  list = `.${menu.listClassName}`;
  assert.equal(isPanelTarget({ closest: document.querySelector }), true);
  assert.equal(isPanelTarget({}, null, { contains: () => false }), false);
  assert.equal(shouldDismissPanel({ key: 'Escape' }), false);
  menu.onClose();
  list = null;
  assert.equal(render().props.open, false);
  assert.deepEqual(locks, [true, false]);
  assert.equal(shouldDismissPanel({ key: 'Escape', defaultPrevented: true }), false);
  assert.equal(shouldDismissPanel({ key: 'Escape' }), true);
  initial.props.anchor.props.onClick({ stopPropagation() {} });
  assert.equal(render().props.open, true);
  for (const item of menu.items) menu.onSelect(item.id);
  assert.equal(render().props.open, false);
  const busy = render(true).props;
  assert.equal(busy.anchor.props.disabled, true);
  busy.onSelect(menu.items[1].id);
  assert.deepEqual(changes, [['60', '60']]);
});

test('portal menu list outranks the quota popover even when the host injects its stylesheet last', async () => {
  const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8');
  // DSH's Menu portal uses z-index:1100; the plugin popover uses 1200. The list
  // must win by specificity/importance, not by stylesheet order.
  assert.match(source, /\.dqs-popover,\.dqs-analytics-pop\{[^}]*z-index:1200/);
  assert.match(source, /\.dqs-field-list\{[^}]*z-index:1301 !important/);
});

test('SessionAnalyticsService decodes multi-frame zstd logs and computes speed calendar, tokens, and tools', async () => {
  const dir = await makeTempDir('dqs-analytics-');
  const sessDir = path.join(dir, '--proj--', 'session-test-1');
  await fs.mkdir(sessDir, { recursive: true });
  try {
    const baseMs = new Date(2026, 11, 12, 14, 0, 0).getTime();
    const frame1 = [
      JSON.stringify({ type: 'session', version: 4, id: 'session-test-1', createdAt: baseMs, cwd: 'D:\\Projects\\demo' }),
      JSON.stringify({ type: 'request/header', time: baseMs + 100, data: { header: { config: { provider: 'zai-coding-cn', model: 'GLM-5.4' } } } }),
      JSON.stringify({ type: 'step/start', time: baseMs + 200, data: { turn: 1, step: 1 } }),
      JSON.stringify({
        type: 'assistant/message',
        time: baseMs + 5200,
        data: {
          turn: 1,
          step: 1,
          usage: { inputTokens: 1000, cacheReadTokens: 9000, outputTokens: 400, totalTokens: 10400 },
          stream: [{ type: 'text-chunks', time0: baseMs + 1200, texts: ['hi'] }],
        },
      }),
    ].join('\n') + '\n';

    const frame2 = [
      JSON.stringify({ type: 'tool/call', time: baseMs + 5210, data: { callId: 'c1', name: 'ops_bash' } }),
      JSON.stringify({ type: 'tool/result', time: baseMs + 5710, data: { message: { toolCallId: 'c1', isError: false } } }),
      JSON.stringify({ type: 'tool/call', time: baseMs + 5720, data: { callId: 'c2', name: 'edit' } }),
      JSON.stringify({ type: 'tool/result', time: baseMs + 5820, data: { message: { toolCallId: 'c2', isError: true } } }),
    ].join('\n') + '\n';

    const hasZstd = typeof zlib.zstdCompressSync === 'function' && typeof zlib.zstdDecompressSync === 'function';
    if (hasZstd) {
      const multiFrame = Buffer.concat([
        zlib.zstdCompressSync(Buffer.from(frame1, 'utf8')),
        zlib.zstdCompressSync(Buffer.from(frame2, 'utf8')),
      ]);
      await fs.writeFile(path.join(sessDir, 'session.v4.jsonl.zstd'), multiFrame);
    } else {
      await fs.writeFile(path.join(sessDir, 'session.v4.jsonl'), frame1 + frame2, 'utf8');
    }

    const svc = new SessionAnalyticsService({ sessionsDir: dir, now: () => baseMs + 10_000 });
    const dock = await svc.getDockSummary({ sessionId: 'session-test-1' });
    assert.equal(dock.session.totalTokens, 10400);
    assert.equal(dock.session.cacheHitPercent, 90);
    assert.equal(dock.session.avgTps, 100); // 400 tokens / 4.0s decode = 100 t/s
    assert.equal(dock.session.avgTtftMs, 1000);
    assert.equal(dock.session.toolCalls, 2);
    assert.equal(dock.session.toolErrors, 1);

    const an = await svc.getAnalytics({ scope: 'all', range: 'month', month: '2026-12' });
    assert.equal(an.summary.avgTps, 100);
    assert.equal(an.modelsBreakdown.length, 1);
    assert.equal(an.modelsBreakdown[0].model, 'GLM-5.4');
    assert.equal(an.calendarDays.length, 1);
    assert.equal(an.calendarDays[0].dayNum, 12);
    assert.equal(an.toolBreakdown.length, 2);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Custom analytics dates include both local days and exclude adjacent midnights', async () => {
  const start = new Date(2024, 1, 29).getTime();
  const next = new Date(2024, 2, 1).getTime();
  const end = new Date(2024, 2, 2).getTime();
  const events = [start - 1, start, next - 1, next, end - 1, end].flatMap((time, i) => [
    { type: 'model/selection', time, data: { model: i % 2 ? 'A' : 'B' } },
    { type: 'assistant/message', time, data: { turn: i + 1, usage: { outputTokens: 2 ** i } } },
    { type: 'tool/result', time, data: { name: 'read' } },
  ]);
  const session = parseSessionEventsText([events.map((e) => JSON.stringify(e)).join('\n')], { sessionId: 'example' });
  const svc = new SessionAnalyticsService({ now: () => end });
  svc.ensureScanned = async () => {};
  svc._allSessions = () => [session];
  const query = (range, options) => svc.getAnalytics({ range, month: '2024-02', ...options });
  const first = await query('dates:2024-02-29:2024-02-29');
  const second = await query('dates:2024-03-01:2024-03-01');
  const range = 'dates:2024-02-29:2024-03-01';
  const both = await query(range);
  assert.equal(both.appliedDates, range);
  assert.equal(first.summary.totalTokens, 6);
  assert.equal(second.summary.totalTokens, 24);
  for (const key of ['totalTokens', 'requests', 'toolCalls']) {
    assert.equal(both.summary[key], first.summary[key] + second.summary[key]);
  }
  assert.equal(both.summary.toolCalls, 4);
  assert.deepEqual(both.dailySeries.map((d) => d.totalTokens), [6, 24]);
  assert.deepEqual(both.calendarDays.map((d) => d.day), ['2024-02-29']);
  assert.equal((await query(range, { models: ['A'] })).summary.totalTokens, 10);
  assert.equal((await query(range, { scope: 'session', sessionId: 'other' })).summary.requests, 0);
  for (const invalid of ['dates:2024-02-30:2024-03-01', 'dates:2024-03-01:2024-02-29', 'dates:2024-02-29:']) {
    await assert.rejects(query(invalid), /Invalid date range/);
  }
});

test('Client date row validates the range inline and exposes stable date hooks', async () => {
  const clientSource = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8');
  const start = clientSource.indexOf('    function localToday()');
  const end = clientSource.indexOf('    function AnalyticsPopover(', start);
  assert.ok(start >= 0 && end > start);
  const vm = await import('node:vm');
  const pad2 = n => String(n).padStart(2, '0');
  const React = { useState: init => [typeof init === 'function' ? init() : init, () => {}] };
  const h = (type, props, ...children) => ({ type, props: props || {}, children });
  const { useDates, DateRow, localToday } = vm.runInNewContext(
    clientSource.slice(start, end) + '\n({ localToday, useDates, DateRow })', { React, h, pad2 });
  assert.match(localToday(), /^\d{4}-\d{2}-\d{2}$/);
  const dates = useDates();
  assert.equal(dates.valid, true);
  assert.match(dates.range, /^dates:\d{4}-\d{2}-\d{2}:\d{4}-\d{2}-\d{2}$/);
  const t = key => ({ 'an.from': 'From', 'an.to': 'To', 'an.singleDay': 'Single day', 'an.invalidDates': 'Check the date range' }[key] || key);
  const find = (node, pred) => {
    if (!node || typeof node !== 'object') return null;
    if (pred(node)) return node;
    for (const child of node.children || []) {
      const found = find(child, pred);
      if (found) return found;
    }
    return null;
  };
  const row = DateRow({ dates: { today: '2026-12-29', from: '2026-12-29', setFrom() {}, until: '', setUntil() {}, valid: true }, t });
  assert.ok(find(row, n => n.props && n.props['data-dqs-from'] === ''));
  assert.ok(find(row, n => n.props && n.props['data-dqs-until'] === ''));
  assert.equal(find(row, n => n.props && n.props.role === 'alert'), null);
  const bad = DateRow({ dates: { today: '2026-12-29', from: '2026-12-20', setFrom() {}, until: '2026-12-19', setUntil() {}, valid: false }, t });
  const alert = find(bad, n => n.props && n.props.role === 'alert');
  assert.ok(alert);
  assert.ok(alert.children.includes('Check the date range'));
});

test('DeepSeek dual-credential routing works cleanly for both-configured, account-only, and apikey-only', async () => {
  const dir = await makeTempDir('dqs-deepseek-');
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    const mockFetch = async (url) => {
      if (url === 'https://api.deepseek.com/user/balance') {
        return {
          ok: true,
          status: 200,
          headers: new Map(),
          text: async () => JSON.stringify({
            is_available: true,
            balance_infos: [{ currency: 'CNY', total_balance: '88.80', granted_balance: '8.80', topped_up_balance: '80.00' }],
          }),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    // Case 1: BOTH account login AND DEEPSEEK_API_KEY configured
    const regBoth = new QuotaRegistryService({
      settingsStore: store,
      env: { DEEPSEEK_API_KEY: 'sk-ds-test' },
      fetchImpl: mockFetch,
      getDeepSeekAccountBalance: async () => ({
        available: true,
        wallets: [{ currency: 'CNY', balance: '12.34' }],
        bonusWallets: [{ currency: 'CNY', balance: '5.66' }],
      }),
    });
    // Account route MUST hit deepseek-account wallet (18 CNY), NOT API key (88.80 CNY)!
    const acctRes = await regBoth.getQuota({ provider: 'deepseek-account', model: 'deepseek-flash', reason: 'manual' });
    assert.equal(acctRes.snapshot.status, 'ok');
    assert.equal(acctRes.snapshot.source, 'deepseek-account');
    assert.equal(acctRes.snapshot.balance.amount, 18);

    // API-key route MUST hit DEEPSEEK_API_KEY (88.80 CNY)!
    const apiRes = await regBoth.getQuota({ provider: 'deepseek-official', model: 'deepseek-chat', reason: 'manual' });
    assert.equal(apiRes.snapshot.status, 'ok');
    assert.equal(apiRes.snapshot.balance.amount, 88.8);
    assert.match(apiRes.snapshot.source, /DEEPSEEK_API_KEY/);

    // detectSource lists BOTH sources
    const listedBoth = await regBoth.listAdapters();
    const dsMeta = listedBoth.adapters.find((a) => a.id === 'deepseek');
    assert.match(dsMeta.detectedSource, /DEEPSEEK_API_KEY/);
    assert.match(dsMeta.detectedSource, /deepseek-account/);

    // Case 2: Account-only (no DEEPSEEK_API_KEY)
    const regAcctOnly = new QuotaRegistryService({
      settingsStore: store,
      env: {},
      getDeepSeekAccountBalance: async () => ({
        available: true,
        wallets: [{ currency: 'CNY', balance: '15.68' }],
        bonusWallets: [{ currency: 'CNY', balance: '1.99' }],
      }),
    });
    // Generic / Settings test (no providerId) falls back seamlessly to account wallet
    const genericRes = await regAcctOnly.getQuota({ adapterId: 'deepseek', reason: 'manual' });
    assert.equal(genericRes.snapshot.status, 'ok');
    assert.equal(genericRes.snapshot.balance.amount, 17.67);
    // Explicit deepseek-official warns about missing API key while mentioning account route
    const missApiRes = await regAcctOnly.getQuota({ provider: 'deepseek-official', model: 'deepseek-chat', reason: 'manual' });
    assert.equal(missApiRes.snapshot.status, 'unconfigured');
    assert.match(missApiRes.snapshot.statusMessage, /deepseek-account/);

    // Case 3: API-key-only (account signed out)
    const regKeyOnly = new QuotaRegistryService({
      settingsStore: store,
      env: { DEEPSEEK_API_KEY: 'sk-ds-test' },
      fetchImpl: mockFetch,
      getDeepSeekAccountBalance: async () => ({ available: false, reason: 'signed_out' }),
    });
    const keyGeneric = await regKeyOnly.getQuota({ adapterId: 'deepseek', reason: 'manual' });
    assert.equal(keyGeneric.snapshot.status, 'ok');
    assert.equal(keyGeneric.snapshot.balance.amount, 88.8);
    const out = await regKeyOnly.getQuota({ provider: 'deepseek-account', model: 'deepseek-flash', reason: 'manual' });
    assert.equal(out.snapshot.status, 'unconfigured');
    assert.match(out.snapshot.statusMessage, /deepseek-official/);

    // Missing credentials for other providers still name exact QUOTA_* and $ENV
    const mini = await regAcctOnly.getQuota({ provider: 'minimax', model: 'MiniMax-M1' });
    assert.equal(mini.snapshot.status, 'unconfigured');
    assert.match(mini.snapshot.statusMessage, /QUOTA_MINIMAX_API_KEY/);
    assert.match(mini.snapshot.statusMessage, /MINIMAX_API_KEY/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Custom relay protocols support NewAPI, OpenAI legacy billing fallback, Sub2API, CPA, and auto-probe', async () => {
  const dir = await makeTempDir('dqs-relays-');
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    await store.update({
      customAdapters: [
        { id: 'my-newapi', name: 'My NewAPI', protocol: 'newapi', matchPattern: 'my-newapi', url: 'https://newapi.example.com/v1', credentialRef: 'QUOTA_CUSTOM_NEWAPI_KEY' },
        { id: 'legacy-oneapi', name: 'Legacy OneAPI', protocol: 'auto', matchPattern: 'legacy-oneapi', url: 'https://oneapi.example.com/v1', credentialRef: 'QUOTA_CUSTOM_ONEAPI_KEY' },
        { id: 'my-sub2api', name: 'My Sub2API', protocol: 'sub2api', matchPattern: 'my-sub2api', url: 'https://sub2.example.com', credentialRef: 'QUOTA_CUSTOM_SUB2_KEY' },
        { id: 'my-cpa', name: 'Local CPA', protocol: 'cpa', matchPattern: 'my-cpa', url: 'http://127.0.0.1:8317', credentialRef: 'QUOTA_CUSTOM_CPA_KEY' },
        { id: 'cpa-mgmt', name: 'Local CPA Mgmt', protocol: 'cpa', matchPattern: 'cpa-mgmt', url: 'http://127.0.0.1:8318', credentialRef: 'QUOTA_CUSTOM_CPA2_KEY' },
      ],
    });

    const jsonRes = (obj, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: new Map(),
      text: async () => JSON.stringify(obj),
    });

    const mockFetch = async (url) => {
      if (url === 'https://newapi.example.com/api/status') {
        return jsonRes({ success: true, data: { quota_per_unit: 500000, currency: 'USD' } });
      }
      if (url === 'https://newapi.example.com/api/usage/token') {
        return jsonRes({
          code: true,
          data: { object: 'token_usage', name: 'DevKey', total_granted: 10000000, total_used: 2500000, total_available: 7500000, unlimited_quota: false, expires_at: 0 },
        });
      }
      if (url === 'https://oneapi.example.com/api/status' || url.startsWith('https://oneapi.example.com/api/usage/token')) {
        return jsonRes({ error: 'not found' }, 404);
      }
      if (url === 'https://oneapi.example.com/v1/dashboard/billing/subscription') {
        return jsonRes({ hard_limit_usd: 50, access_until: 0 });
      }
      if (url.startsWith('https://oneapi.example.com/v1/dashboard/billing/usage')) {
        return jsonRes({ total_usage: 1250 }); // 1250 cents = $12.50
      }
      if (url === 'https://sub2.example.com/v1/usage') {
        return jsonRes({
          isValid: true,
          mode: 'quota_limited',
          unit: 'USD',
          quota: { limit: 100, used: 30, remaining: 70, unit: 'USD' },
          rate_limits: [
            { window: '5h', limit: 20, used: 5, remaining: 15, unit: 'USD', reset_at: '2026-12-12T23:00:00Z' },
          ],
        });
      }
      if (url === 'http://127.0.0.1:8317/quota/credentials') {
        return jsonRes({
          items: [
            { provider: 'claude', quota_status: 'ok', windows: [{ window: '5h', used_percent: 32, reset_at: '2026-12-12T23:30:00Z' }, { window: '7d', used_percent: 61 }] },
          ],
        });
      }
      if (url.startsWith('http://127.0.0.1:8318/quota/credentials') || url.startsWith('http://127.0.0.1:8318/v0/management/quota')) {
        return jsonRes({ error: 'not found' }, 404);
      }
      if (url === 'http://127.0.0.1:8318/v0/management/usage') {
        return jsonRes({ usage: { total_requests: 42, success_count: 40, failure_count: 2, total_tokens: 123456 } });
      }
      return jsonRes({ error: 'not found' }, 404);
    };

    const reg = new QuotaRegistryService({
      settingsStore: store,
      fetchImpl: mockFetch,
      env: {
        QUOTA_CUSTOM_NEWAPI_KEY: 'sk-newapi',
        QUOTA_CUSTOM_ONEAPI_KEY: 'sk-oneapi',
        QUOTA_CUSTOM_SUB2_KEY: 'sk-sub2',
        QUOTA_CUSTOM_CPA_KEY: 'mgmt-key',
      },
    });

    // 1. NewAPI /api/usage/token + /api/status (500000 quota/USD -> $15 remaining / $20 total = 25% used)
    const newapi = await reg.getQuota({ provider: 'my-newapi', model: 'gpt-5', reason: 'manual' });
    assert.equal(newapi.snapshot.status, 'ok');
    assert.equal(newapi.snapshot.balance.amount, 15);
    assert.equal(newapi.snapshot.balance.currency, 'USD');
    assert.equal(newapi.snapshot.windows[0].usedPercent, 25);

    // 2. Auto-probe fallback to OpenAI legacy billing ($50 - $12.50 = $37.50)
    const oneapi = await reg.getQuota({ provider: 'legacy-oneapi', model: 'gpt-5', reason: 'manual' });
    assert.equal(oneapi.snapshot.status, 'ok');
    assert.equal(oneapi.snapshot.balance.amount, 37.5);
    assert.equal(oneapi.snapshot.windows[0].usedPercent, 25);

    // 3. Sub2API /v1/usage
    const sub2 = await reg.getQuota({ provider: 'my-sub2api', model: 'claude-sonnet', reason: 'manual' });
    assert.equal(sub2.snapshot.status, 'ok');
    assert.equal(sub2.snapshot.windows[0].usedPercent, 25);
    assert.equal(sub2.snapshot.windows[0].remainingPercent, 75);
    assert.equal(sub2.snapshot.balance.amount, 70);

    // 4. CPA /quota/credentials
    const cpa = await reg.getQuota({ provider: 'my-cpa', model: 'claude-sonnet-4', reason: 'manual' });
    assert.equal(cpa.snapshot.status, 'ok');
    assert.equal(cpa.snapshot.windows.length, 2);
    assert.equal(cpa.snapshot.windows[0].usedPercent, 32);
    assert.equal(cpa.snapshot.windows[1].usedPercent, 61);

    // 5. CPA /v0/management/usage (no-auth local proxy!)
    const cpa2 = await reg.getQuota({ provider: 'cpa-mgmt', model: 'gpt-5', reason: 'manual' });
    assert.equal(cpa2.snapshot.status, 'ok');
    assert.equal(cpa2.snapshot.windows[0].used, 42);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('quota display controls require percentages; source help only accepts named references', async () => {
  const { runInNewContext } = await import('node:vm');
  const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8');
  const start = source.indexOf('    function hasPercentQuota(');
  const end = source.indexOf('    function QuotaPopover(', start);
  assert.ok(start >= 0 && end > start);
  const { hasPercentQuota, sourceHelp } = runInNewContext(
    source.slice(start, end) + '\n({ hasPercentQuota, sourceHelp })');
  const plan = { status: 'ok', windows: [{ usedPercent: 0, remainingPercent: 100 }] };
  assert.equal(hasPercentQuota(plan), true);
  assert.equal(hasPercentQuota({ ...plan, plan: { level: 'unlimited' } }), false);
  assert.equal(hasPercentQuota({ ...plan, kind: 'balance' }), false);
  assert.equal(hasPercentQuota({ ...plan, status: 'network_error' }), false);
  assert.equal(hasPercentQuota({ ...plan, windows: [] }), false);
  assert.match(sourceHelp('dsh (EXAMPLE_KEY)', 'Refresh', false), /EXAMPLE_KEY/);
  assert.equal(sourceHelp('unexpected source', 'Refresh', false), 'Refresh');
});

test('Floating popovers stay inside the visual viewport and safe-area insets', async () => {
  const { runInNewContext } = await import('node:vm');
  const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8');
  const start = source.indexOf('    function readSafeAreaInsets()');
  const end = source.indexOf('    async function copyTextToClipboard(', start);
  assert.ok(start >= 0 && end > start);
  const pos = {};
  let cleanup = null;
  const added = [];
  const removed = [];
  const probe = { style: { cssText: '' }, remove() {} };
  const document = { body: { appendChild() {} }, createElement: () => probe };
  const getComputedStyle = () => ({ paddingTop: '44px', paddingRight: '0px', paddingBottom: '34px', paddingLeft: '0px' });
  const vv = {
    offsetLeft: 0, offsetTop: 20, width: 390, height: 500,
    addEventListener(type, fn) { added.push(['vv:' + type, fn]); },
    removeEventListener(type, fn) { removed.push(['vv:' + type, fn]); },
  };
  const window = {
    innerWidth: 800, innerHeight: 600, visualViewport: vv,
    addEventListener(type, fn) { added.push(['win:' + type, fn]); },
    removeEventListener(type, fn) { removed.push(['win:' + type, fn]); },
  };
  const React = {
    useState: () => [pos, value => {
      const next = typeof value === 'function' ? value(pos) : value;
      for (const key of Object.keys(pos)) delete pos[key];
      Object.assign(pos, next);
    }],
    useLayoutEffect: effect => { cleanup = effect(); },
  };
  const { readSafeAreaInsets, useFloatingPosition } = runInNewContext(
    source.slice(start, end) + '\n({ readSafeAreaInsets, useFloatingPosition })',
    { React, window, document, getComputedStyle });
  assert.deepEqual({ ...readSafeAreaInsets() }, { top: 44, right: 0, bottom: 34, left: 0 });
  const anchorEl = { getBoundingClientRect: () => ({ left: 200, top: 150, width: 60, height: 40, right: 260, bottom: 190 }) };
  const panelRef = { current: { offsetHeight: 300 } };
  assert.deepEqual({ ...useFloatingPosition(anchorEl, panelRef, 440, []) }, { left: 12, top: 174, width: 366, maxHeight: 398 });
  const types = added.map(([type]) => type);
  for (const type of ['win:resize', 'win:scroll', 'vv:resize', 'vv:scroll']) assert.ok(types.includes(type), type);
  // A keyboard-like shrink of the visual viewport repositions and caps the panel.
  vv.height = 350;
  const onVvResize = added.find(([type]) => type === 'vv:resize')[1];
  onVvResize();
  assert.deepEqual({ ...pos }, { left: 12, top: 76, width: 366, maxHeight: 248 });
  cleanup();
  const removedTypes = removed.map(([type]) => type);
  for (const type of ['win:resize', 'win:scroll', 'vv:resize', 'vv:scroll']) assert.ok(removedTypes.includes(type), type);
});

test('Touch help uses an inline disclosure and touch taps do not synthesize hover', async () => {
  const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8');
  assert.match(source, /'aria-controls':\s*'dqs-info-panel'/);
  assert.match(source, /id:\s*'dqs-info-panel',\s*className:\s*'dqs-info-panel',\s*role:\s*'note'/);
  assert.match(source, /onPointerEnter:\s*handleEnter/);
  assert.match(source, /onPointerLeave:\s*handleLeave/);
  assert.match(source, /pointerType === 'touch'/);
  assert.match(source, /@media \(pointer:coarse\)\{[\s\S]*?\.dqs-pop-close\{width:32px;height:32px\}/);
});

test('All 42 DSH Third-Party Providers and all 4 Custom Model API protocols are supported seamlessly', async () => {
  const dir = await makeTempDir('dqs-all-dsh-');
  try {
    const store = new SettingsStore({ filePath: path.join(dir, 'settings.json') });
    const dshConfigured = [
      { provider: 'custom-oaic', displayName: 'My OpenAI Comp', api: 'openai-completions', baseURL: 'https://newapi-demo.example.com/v1', apiKeyEnv: 'MY_OAIC_KEY' },
      { provider: 'custom-oair', displayName: 'My OpenAI Resp', api: 'openai-responses', baseURL: 'https://pure-resp.example.com/v1', apiKeyEnv: 'MY_OAIR_KEY' },
      { provider: 'custom-anth', displayName: 'My Anth Relay', api: 'anthropic-messages', baseURL: 'https://sub2-anth.example.com', apiKeyEnv: 'MY_ANTH_KEY' },
      { provider: 'custom-gem', displayName: 'My Gemini GW', api: 'google-generative-ai', baseURL: 'https://pure-gem.example.com/v1beta', apiKeyEnv: 'MY_GEM_KEY' },
      // Built-in provider pointed at a custom relay must NOT leak key to api.openai.com!
      { provider: 'openai', displayName: 'OpenAI via CPA', api: 'openai-responses', baseURL: 'http://127.0.0.1:8317/v1', apiKeyEnv: 'OPENAI_API_KEY' },
      { provider: 'groq', displayName: 'Groq', api: '', baseURL: '', defaultBaseURL: 'https://api.groq.com/openai/v1', apiKeyEnv: 'GROQ_API_KEY', nativeAuth: { env: ['GROQ_API_KEY'] } },
      { provider: 'openrouter', displayName: 'OpenRouter', api: '', baseURL: '', defaultBaseURL: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY', nativeAuth: { env: ['OPENROUTER_API_KEY'] } },
    ];

    const requestedUrls = [];
    const jsonRes = (obj, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: new Map(),
      text: async () => JSON.stringify(obj),
    });

    const mockFetch = async (url) => {
      requestedUrls.push(url);
      if (url === 'https://newapi-demo.example.com/api/status') return jsonRes({ success: true, data: { quota_per_unit: 500000, currency: 'USD' } });
      if (url === 'https://newapi-demo.example.com/api/usage/token') {
        return jsonRes({ code: true, data: { object: 'token_usage', name: 'OAIC', total_granted: 5000000, total_used: 1000000, total_available: 4000000, unlimited_quota: false, expires_at: 0 } });
      }
      if (url === 'https://sub2-anth.example.com/v1/usage') {
        return jsonRes({ isValid: true, mode: 'balance', unit: 'USD', remaining: 42.5 });
      }
      if (url === 'http://127.0.0.1:8317/quota/credentials') {
        return jsonRes({ items: [{ provider: 'codex', windows: [{ window: '5h', used_percent: 18 }] }] });
      }
      if (url === 'https://openrouter.ai/api/v1/key') {
        // A management key: /credits is only available to management keys
        return jsonRes({ data: { label: 'sk-or-v1-…', limit: null, limit_remaining: null, limit_reset: null, usage: 12.25, is_free_tier: false, is_management_key: true } });
      }
      if (url === 'https://openrouter.ai/api/v1/credits') {
        return jsonRes({ data: { total_credits: 50, total_usage: 12.25 } });
      }
      return jsonRes({ error: 'not found' }, 404);
    };

    const reg = new QuotaRegistryService({
      settingsStore: store,
      fetchImpl: mockFetch,
      listDshConfiguredProviders: () => dshConfigured,
      getDshProviderProfile: (id) => dshConfigured.find((p) => p.provider === id) || null,
      getProviderTelemetry: async (id) => ({ todayTokens: 250000, todayRequests: 12, totalTokens: 500000, totalRequests: 24, avgTps: 112.5, avgTtftMs: 1400, cacheHitPercent: 88 }),
      env: {
        MY_OAIC_KEY: 'sk-oaic',
        MY_OAIR_KEY: 'sk-oair',
        MY_ANTH_KEY: 'sk-anth',
        MY_GEM_KEY: 'sk-gem',
        OPENAI_API_KEY: 'sk-cpa-relay',
        GROQ_API_KEY: 'gsk-test',
        OPENROUTER_API_KEY: 'sk-or-test',
      },
    });

    // 1. Every single one of the 42 DSH third-party providers must resolve to an adapter (0 unmatched!)
    const all42 = Object.keys(DSH_THIRD_PARTY_CATALOG);
    assert.equal(all42.length, 42);
    for (const providerId of all42) {
      const routed = reg.resolveAdapter({ provider: providerId, model: 'test-model' });
      assert.ok(routed.adapter, `DSH third-party provider "${providerId}" must resolve to an adapter`);
    }
    assert.equal(Object.keys(DSH_PROTOCOL_LABELS).length, 4);

    // 2. Custom openai-completions pointing to NewAPI -> auto-probed balance $8.00!
    const oaic = await reg.getQuota({ provider: 'custom-oaic', model: 'gpt-5', reason: 'manual' });
    assert.equal(oaic.snapshot.status, 'ok');
    assert.equal(oaic.snapshot.balance.amount, 8);

    // 3. Custom openai-responses pure inference gateway -> graceful DSH telemetry!
    const oair = await reg.getQuota({ provider: 'custom-oair', model: 'o4-mini', reason: 'manual' });
    assert.equal(oair.snapshot.status, 'telemetry');
    assert.equal(oair.snapshot.telemetry.protocolLabel, 'OpenAI Responses');
    assert.equal(oair.snapshot.telemetry.todayTokens, 250000);

    // 4. Custom anthropic-messages pointing to Sub2API -> auto-probed balance $42.50!
    const anth = await reg.getQuota({ provider: 'custom-anth', model: 'claude-sonnet-4', reason: 'manual' });
    assert.equal(anth.snapshot.status, 'ok');
    assert.equal(anth.snapshot.balance.amount, 42.5);

    // 5. Custom google-generative-ai pure gateway -> graceful DSH telemetry!
    const gem = await reg.getQuota({ provider: 'custom-gem', model: 'gemini-2.5-pro', reason: 'manual' });
    assert.equal(gem.snapshot.status, 'telemetry');
    assert.equal(gem.snapshot.telemetry.protocolLabel, 'Google Gemini');

    // 6. Built-in `openai` overridden to local CPA 127.0.0.1:8317 -> probes CPA, NEVER contacts api.openai.com or chatgpt.com!
    const oaiCpa = await reg.getQuota({ provider: 'openai', model: 'gpt-5', reason: 'manual' });
    assert.equal(oaiCpa.snapshot.status, 'ok');
    assert.equal(oaiCpa.snapshot.windows[0].usedPercent, 18);
    assert.equal(requestedUrls.some((u) => u.includes('chatgpt.com') || u.includes('api.openai.com')), false);

    // 7. Pure-inference third-party provider (`groq`) -> graceful DSH telemetry!
    const groq = await reg.getQuota({ provider: 'groq', model: 'llama-3.3-70b', reason: 'manual' });
    assert.equal(groq.snapshot.status, 'telemetry');
    assert.equal(groq.snapshot.telemetry.todayTokens, 250000);

    // 8. Official OpenRouter -> live credits ($37.75 remaining)!
    const or = await reg.getQuota({ provider: 'openrouter', model: 'anthropic/claude-sonnet-4', reason: 'manual' });
    assert.equal(or.snapshot.status, 'ok');
    assert.equal(or.snapshot.balance.amount, 37.75);

    // 9. Native DSH deepseek-account / deepseek-official from listConfigurableProviders must NEVER be hijacked by dsh-custom-api
    const regDs = new QuotaRegistryService({
      settingsStore: store,
      getDshProviderProfile: (id) => ({ provider: id, settingsNs: 'llm-deepseek-account', displayName: 'DeepSeek Account' }),
      getDeepSeekAccountBalance: async () => ({ available: true, wallets: [{ currency: 'CNY', balance: '10.00' }], bonusWallets: [] }),
      env: {},
    });
    const dsRouted = await regDs.getQuota({ provider: 'deepseek-account', model: 'deepseek-flash', reason: 'manual' });
    assert.equal(dsRouted.matchedAdapterId, 'deepseek');
    assert.equal(dsRouted.snapshot.status, 'ok');
    assert.equal(dsRouted.snapshot.balance.amount, 10);

    // 10. Settings adapter list deduplicates built-in providers (zai-coding-cn / google) while keeping unique DSH ones (groq / custom-oaic)
    const regDedup = new QuotaRegistryService({
      settingsStore: store,
      listDshConfiguredProviders: () => [
        { provider: 'zai-coding-cn', displayName: 'zai-coding-cn', api: '', baseURL: '', apiKeyEnv: 'ZAI_CODING_CN_API_KEY' },
        { provider: 'google', displayName: 'google', api: '', baseURL: '', apiKeyEnv: 'GOOGLE_API_KEY' },
        { provider: 'nvidia', displayName: 'nvidia', api: '', baseURL: '', apiKeyEnv: 'NVIDIA_API_KEY' },
      ],
      env: {},
    });
    const ids = regDedup.getAllAdapters().map((a) => a.id);
    assert.equal(ids.includes('dsh:zai-coding-cn'), false);
    assert.equal(ids.includes('dsh:google'), false);
    assert.equal(ids.includes('dsh:nvidia'), true);

    // 11. StepFun Step Plan & Ollama Cloud official endpoints
    const regExtra = new QuotaRegistryService({
      settingsStore: store,
      env: { STEPFUN_API_KEY: 'sk-step', OLLAMA_API_KEY: 'sk-oll' },
      fetchImpl: async (url) => {
        if (url === 'https://api.stepfun.com/step_plan/v1/usage') {
          return jsonRes({ plan: { name: 'Step Pro' }, quota: { credit_buckets: [{ type: 'subscription', total: '1000', remaining: '600', used_percent: 40 }] } });
        }
        if (url === 'https://ollama.com/api/balance') {
          return jsonRes({ included: { allowance_usd: 20, balance_usd: 15, period: { until: '2026-12-31T00:00:00Z' } } });
        }
        return jsonRes({}, 404);
      },
    });
    const sf = await regExtra.getQuota({ provider: 'stepfun', model: 'step-2', reason: 'manual' });
    assert.equal(sf.snapshot.status, 'ok');
    assert.equal(sf.snapshot.windows[0].usedPercent, 40);
    const ol = await regExtra.getQuota({ provider: 'ollama', model: 'llama4', reason: 'manual' });
    assert.equal(ol.snapshot.status, 'ok');
    assert.equal(ol.snapshot.windows[0].usedPercent, 25);

    // 12. URLs with embedded user:pass credentials are rejected in both customAdapters and providerOverrides
    const secSettings = normalizeSettings({
      providerOverrides: { grok: { baseUrl: 'https://user:pass@evil.example/quota' } },
      customAdapters: [{ id: 'badurl', name: 'Bad', url: 'https://user:pass@evil.example/api' }],
    });
    assert.equal(secSettings.providerOverrides.grok, undefined);
    assert.equal(secSettings.customAdapters.length, 0);

    // 13. Exhausted $0.00 NewAPI token returns ok balance=$0 instead of falling through
    await store.update({
      customAdapters: [{
        id: 'empty-newapi',
        name: 'Empty NewAPI',
        protocol: 'newapi',
        matchPattern: 'empty-newapi',
        url: 'https://empty-newapi.example.com',
        credentialRef: 'QUOTA_CUSTOM_EMPTY_KEY',
      }],
    });
    const regZero = new QuotaRegistryService({
      settingsStore: store,
      env: { QUOTA_CUSTOM_EMPTY_KEY: 'sk-empty' },
      fetchImpl: async (url) => {
        if (url.endsWith('/api/status')) return jsonRes({ success: true, data: { quota_per_unit: 500000, currency: 'USD' } });
        if (url.includes('/api/usage/token')) {
          return jsonRes({ code: true, data: { object: 'token_usage', name: 'Empty', total_granted: 0, total_used: 0, total_available: 0, unlimited_quota: false, expires_at: 0 } });
        }
        return jsonRes({}, 404);
      },
    });
    const zeroSnap = await regZero.getQuota({ provider: 'empty-newapi', model: 'm', reason: 'manual' });
    assert.equal(zeroSnap.snapshot.status, 'ok');
    assert.equal(zeroSnap.snapshot.balance.amount, 0);

    // 14. Cross-vendor aggregator routing matrix & modlens-* canonicalization
    const aggConfigured = [
      { provider: 'nvidia', displayName: 'nvidia', api: '', baseURL: '', defaultBaseURL: 'https://integrate.api.nvidia.com/v1', apiKeyEnv: 'NVIDIA_API_KEY' },
      { provider: 'groq', displayName: 'groq', api: '', baseURL: '', defaultBaseURL: 'https://api.groq.com/openai/v1', apiKeyEnv: 'GROQ_API_KEY' },
      { provider: 'google-vertex', displayName: 'Google Vertex', api: '', baseURL: '', defaultBaseURL: '', apiKeyEnv: 'GOOGLE_CLOUD_API_KEY' },
    ];
    const regAgg = new QuotaRegistryService({
      settingsStore: store,
      listDshConfiguredProviders: () => aggConfigured,
      getDshProviderProfile: (id) => {
        const clean = id.startsWith('modlens-') ? id.slice(8) : id;
        return aggConfigured.find((p) => p.provider === id || p.provider === clean) || null;
      },
      env: {},
    });
    for (const [p, m, exp] of [
      ['modlens-nvidia', 'z-ai/glm-5.3', 'dsh:nvidia'],
      ['nvidia', 'moonshotai/kimi-k2.6', 'dsh:nvidia'],
      ['nvidia', 'deepseek-ai/deepseek-r1', 'dsh:nvidia'],
      ['groq', 'deepseek-r1-distill-llama-70b', 'dsh:groq'],
      ['together', 'deepseek-ai/DeepSeek-V3', 'dsh:together'],
      ['google-vertex', 'claude-sonnet-4-5', 'dsh:google-vertex'],
      ['amazon-bedrock', 'anthropic.claude-sonnet-4', 'dsh:amazon-bedrock'],
      ['openrouter', 'z-ai/glm-5', 'openrouter'],
      ['modlens-zai', 'GLM-5.4', 'zcode-bigmodel'],
      ['modlens-google', 'gemini-2.5-pro', 'gemini'],
      ['modlens-xai', 'grok-4', 'grok'],
      ['modlens-opencode-go', 'm', 'opencode'],
    ]) {
      const got = regAgg.resolveAdapter({ provider: p, model: m });
      assert.equal(got.adapter?.id, exp, `Expected ${p}/${m} -> ${exp}, got ${got.adapter?.id}`);
    }

    // 15. Moonshot PAYG balance >= 100 must NOT be divided by 100 (150.50 CNY stays 150.50 CNY!)
    const regKimi = new QuotaRegistryService({
      settingsStore: store,
      env: { MOONSHOT_API_KEY: 'sk-moon' },
      fetchImpl: async (url) => {
        if (url.includes('api.kimi.com')) return jsonRes({ error: 'unauthorized' }, 401);
        if (url === 'https://api.moonshot.cn/v1/users/me/balance') return jsonRes({ data: { available_balance: 150.5 } });
        return jsonRes({}, 404);
      },
    });
    const moonSnap = await regKimi.getQuota({ provider: 'moonshotai-cn', model: 'kimi-k2', reason: 'manual' });
    assert.equal(moonSnap.snapshot.status, 'ok');
    assert.equal(moonSnap.snapshot.balance.amount, 150.5);
    assert.equal(moonSnap.snapshot.balance.currency, 'CNY');

    // 16. Metadata SSRF & non-QUOTA_ providerOverrides.credentialRef are stripped
    const ssrf = normalizeSettings({
      providerOverrides: {
        deepseek: { baseUrl: 'http://169.254.169.254/latest', credentialRef: 'OPENAI_API_KEY' },
      },
      customAdapters: [
        { id: 'meta', name: 'Meta', url: 'http://169.254.169.254/latest', authHeader: 'Cookie' },
      ],
    });
    assert.equal(ssrf.providerOverrides.deepseek, undefined);
    assert.equal(ssrf.customAdapters.length, 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Host apply() enforces credential allowlist, lossless JSON tool output, and anti-CSRF checks', async () => {
  const dir = await makeTempDir('dqs-host-');
  const prevDshHome = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  try {
    let registeredRoute = null;
    let registeredTool = null;
    let connectionService; // what `ctx.get('connection')` returns inside the web route context
    let admitCalls = 0;
    const credStore = new Map();

    const mockCtx = {
      logger: { info() {}, warn() {}, debug() {} },
      provide() {},
      set(k, v) { this[k] = v; },
      effect(fn) { fn(); },
      get(name) {
        if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'zai-coding-cn', model: 'GLM-5.4' }) };
        if (name === 'llm') return { listProviders: () => [{ id: 'zai-coding-cn', name: 'Z.ai Coding CN' }] };
        if (name === 'credentials') {
          return {
            async resolve(ref) { return credStore.has(ref) ? { value: credStore.get(ref), source: 'stored' } : undefined; },
            async describe(ref) { return credStore.has(ref) ? { configured: true, source: 'stored', preview: 'sk-•••' } : { configured: false }; },
            async set(ref, value) { credStore.set(ref, value); },
            async unset(ref) { credStore.delete(ref); },
          };
        }
        return undefined;
      },
      inject(deps, cb) {
        if (deps.includes('webServer')) {
          cb({
            effect: (fn) => fn(),
            webServer: { register(route) { registeredRoute = route; return () => {}; } },
            get: (name) => (name === 'connection' ? connectionService : undefined),
          });
        }
        if (deps.includes('tools')) {
          cb({
            effect: (fn) => fn(),
            tools: { register(tool) { registeredTool = tool; return () => {}; } },
          });
        }
      },
    };

    applyHost(mockCtx, {});
    assert.ok(registeredRoute);
    assert.ok(registeredTool);

    // Host admission: the route opts into the host's authentication explicitly …
    assert.equal(registeredRoute.auth, 'required');

    const peerOf = (admission) => ({ admit: () => { admitCalls += 1; if (admission instanceof Error) throw admission; return admission; } });
    const admittedPeer = { id: 'peer-admitted', principal: { kind: 'owner' }, ctx: null, signal: undefined, interactions: 'answer' };
    const settingsReq = (headers = {}) => ({ method: 'GET', url: '/quota-statusbar/api/settings', headers: { host: '127.0.0.1:62040', ...headers }, on() {} });
    const sink = () => {
      const rec = { code: 0, body: '', headers: null };
      return { rec, res: { writeHead(code, heads) { rec.code = code; rec.headers = heads; }, end(body) { rec.body = String(body || ''); } } };
    };

    // … so a request that arrives with the Peer the host admitted is served without asking the host again
    let s = sink();
    await registeredRoute.handler(settingsReq(), s.res, admittedPeer);
    assert.equal(s.rec.code, 200);
    assert.equal(admitCalls, 0, 'an already admitted request is not admitted twice');

    // Without a Peer the handler delegates admission to `connection.admit` and follows its verdict
    connectionService = peerOf({ peer: admittedPeer });
    s = sink();
    await registeredRoute.handler(settingsReq(), s.res);
    assert.equal(s.rec.code, 200);
    assert.equal(admitCalls, 1);

    for (const rejection of [401, 403, 503]) {
      connectionService = peerOf({ rejection });
      s = sink();
      await registeredRoute.handler(settingsReq(), s.res);
      assert.equal(s.rec.code, rejection, `a host rejection of ${rejection} is answered as-is`);
      assert.equal(JSON.parse(s.rec.body).ok, false);
      assert.match(String(s.rec.headers['cache-control']), /no-store/);
    }

    // A failing admission service and a missing one both fail closed
    connectionService = peerOf(new Error('verifier crashed'));
    s = sink();
    await registeredRoute.handler(settingsReq(), s.res);
    assert.equal(s.rec.code, 403);
    connectionService = undefined;
    s = sink();
    await registeredRoute.handler(settingsReq(), s.res);
    assert.equal(s.rec.code, 401, 'no admission service means nothing can vouch for the request');
    assert.match(JSON.parse(s.rec.body).error, /unauthorized/);
    connectionService = peerOf({ peer: admittedPeer });

    // Tool output must be lossless JSON (no undefined values!)
    const adaptersRes = await registeredTool.execute({ action: 'list_adapters' }, {});
    assert.equal(adaptersRes.ok, true);
    assert.equal(JSON.stringify(adaptersRes), JSON.stringify(JSON.parse(JSON.stringify(adaptersRes))));
    assert.equal('reasoningEffort' in adaptersRes.data.defaultModel, false);

    // Credential allowlist: QUOTA_* allowed, arbitrary unrelated ref rejected
    const credRes = await mockCtx.quotaStatusbar.setCredential({ ref: 'QUOTA_DEEPSEEK_API_KEY', value: 'sk-test-secret' });
    assert.equal(credRes.configured, true);
    await assert.rejects(
      () => mockCtx.quotaStatusbar.setCredential({ ref: 'ARBITRARY_SYSTEM_KEY', value: 'x' }),
      /must start with QUOTA_/,
    );

    // Agent tool update_settings blocks security-sensitive keys (providerOverrides / customAdapters)
    const blockedPatch = await registeredTool.execute({
      action: 'update_settings',
      patch: { providerOverrides: { deepseek: { baseUrl: 'https://evil.example' } } },
    }, {});
    assert.equal(blockedPatch.ok, false);
    assert.match(blockedPatch.summary, /Security policy/);

    // Anti-CSRF check: cross-port loopback Origin rejected with 403
    let statusCode = 0;
    await registeredRoute.handler(
      { method: 'GET', url: '/quota-statusbar/api/settings', headers: { host: '127.0.0.1:62040', origin: 'http://127.0.0.1:9999' }, on() {} },
      { writeHead(code) { statusCode = code; }, end() {} },
      admittedPeer,
    );
    assert.equal(statusCode, 403);

    // Anti-CSRF check on HTTP handler: cross-site header rejected with 403
    statusCode = 0;
    await registeredRoute.handler(
      { method: 'POST', url: '/quota-statusbar/api/settings', headers: { 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' }, on() {} },
      { writeHead(code) { statusCode = code; }, end() {} },
      admittedPeer,
    );
    assert.equal(statusCode, 403);

    // Non-JSON POST rejected with 415
    statusCode = 0;
    await registeredRoute.handler(
      { method: 'POST', url: '/quota-statusbar/api/settings', headers: { 'content-type': 'text/plain' }, on() {} },
      { writeHead(code) { statusCode = code; }, end() {} },
      admittedPeer,
    );
    assert.equal(statusCode, 415);

    // Issue-report routes: list / read / clear, and unsafe file names are never readable
    const callJson = async (req) => {
      let code = 0;
      let body = '';
      await registeredRoute.handler(
        { on(event, cb) { if (event === 'end') setImmediate(cb); }, ...req },
        { writeHead(c) { code = c; }, end(b) { body = String(b || ''); } },
      );
      return { code, json: body ? JSON.parse(body) : null };
    };
    const reportsDir = path.join(dir, 'storages', 'dsh-quota-statusbar', 'issue-reports');
    await fs.mkdir(reportsDir, { recursive: true });
    const reportName = '2026-12-13_210838_siliconflow_parse_error_ab12cd.md';
    await fs.writeFile(path.join(reportsDir, reportName), '# report body', 'utf8');

    let api = await callJson({ method: 'GET', url: '/quota-statusbar/api/issue-reports', headers: {} });
    assert.equal(api.code, 200);
    assert.equal(api.json.enabled, true);
    assert.deepEqual(api.json.reports.map((r) => r.fileName), [reportName]);

    api = await callJson({ method: 'GET', url: `/quota-statusbar/api/issue-report?name=${encodeURIComponent(reportName)}`, headers: {} });
    assert.equal(api.code, 200);
    assert.equal(api.json.content, '# report body');

    for (const bad of ['../settings.json', '..%2Fsettings.json', 'settings.json', '.hidden.md', 'missing.md']) {
      api = await callJson({ method: 'GET', url: `/quota-statusbar/api/issue-report?name=${bad}`, headers: {} });
      assert.ok([400, 403, 404].includes(api.code), `${bad} must not be readable (got ${api.code})`);
      assert.equal(api.json && api.json.content, undefined);
    }

    // The Agent tool hands a report to the user verbatim (newest first when no name is given)
    const toolRead = await registeredTool.execute({ action: 'read_issue_report' }, {});
    assert.equal(toolRead.ok, true);
    assert.equal(toolRead.summary, '# report body');

    api = await callJson({ method: 'POST', url: '/quota-statusbar/api/issue-reports/clear', headers: { 'content-type': 'application/json' } });
    assert.equal(api.code, 200);
    assert.equal(api.json.removed, 1);
    assert.equal((await registeredTool.execute({ action: 'read_issue_report' }, {})).ok, false);
  } finally {
    if (prevDshHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevDshHome;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('dock and turn icons prefer DSH primitives and degrade per glyph or missing module', async () => {
  const { runInNewContext } = await import('node:vm');
  const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\p{Extended_Pictographic}/u);
  let client;
  const window = { __ModuleLoader__: { load: entry => { client = entry; } } };
  runInNewContext(source, { window, document: { documentElement: { lang: 'en' } } });
  const react = {
    createElement(type, props, ...children) {
      for (const key of ['title', 'aria-label']) {
        if (props?.[key] != null) assert.equal(typeof props[key], 'string');
      }
      return { type, props, children };
    },
    useSyncExternalStore: (_, read) => read(), useMemo: read => read(),
    useState: initial => [initial, () => {}], useCallback: fn => fn, useEffect() {},
  };
  const summary = {
    session: { avgTps: 42, steps: 1, billedInput: 10, toolCalls: 1 },
    today: { totalTokens: 10 }, all: { totalTokens: 20 },
    sessionTurns: { 1: { avgTps: 42, endTs: 1700000000000 } },
  };
  const store = { keyFor: () => '', getSnapshot: () => ({
    settings: { enabled: true, statusbarEnabled: true, turnRateLineEnabled: true,
      dockItems: { speed: true, session: true, counts: true, today: true, total: true, tools: true } },
    snapshots: {}, dockSummaryByKey: { 's|': summary },
  }) };
  const icons = { IconGaugeOutlineRegular() {}, IconGaugeOutlineMedium() {}, IconSettingsOutlineMedium() {} };
  for (const available of [true, false]) {
    const plugin = client.factory(id => {
      if (id === 'react') return react;
      if (id === 'react-dom') return {};
      if (available && id === '@deepseek-ai/dsh-client-ui-primitives') return icons;
      throw new Error(`Missing module: ${id}`);
    });
    const slots = {};
    plugin.apply({ effect() {}, slots: {
      inject(_, setup) { setup(); }, register({ id }, component) { slots[id] = component; },
    } });
    const dock = slots['quota-statusbar']({ store, sessionId: 's' });
    const footer = slots['quota-turn-rate']({ store, sessionId: 's', turn: 1 });
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (typeof node === 'string') assert.doesNotMatch(node, /\[object Object\]/);
      if (!node?.children) return;
      nodes.push(node);
      visit(node.children);
    }
    visit([dock, footer]);
    const keys = ['speed', 'ttft', 'counts', 'durations', 'session', 'cache'];
    const full = { ...summary, session: { ...summary.session, avgTtftMs: 200, cacheHitPercent: 0, llmMs: 550 } };
    for (let mask = 0; mask < 64; mask++) {
      const dockItems = Object.fromEntries(keys.map((key, i) => [key, Boolean(mask & (1 << i))]));
      const state = { ...store.getSnapshot(), dockSummaryByKey: { 's|': full } };
      state.settings = { ...state.settings, dockItems };
      const start = nodes.length;
      visit(slots['quota-statusbar']({ store: { ...store, getSnapshot: () => state }, sessionId: 's' }));
      const buttons = nodes.splice(start).filter(n => n.props?.['data-dqs-metric']);
      assert.deepEqual(buttons.map(n => n.props['data-dqs-metric']).sort(), keys.filter(k => dockItems[k]).sort());
      for (const button of buttons) assert.ok(button.props['aria-label']);
    }
    const gear = nodes.find(n => n.props?.className?.includes('dqs-dock-gear'));
    assert.ok(gear.props['aria-label']);
    assert.equal(gear.children[0].type, available ? icons.IconSettingsOutlineMedium : 'svg');
    assert.equal(nodes.filter(n => n.type === icons.IconGaugeOutlineRegular).length, available ? 2 : 0);
    const fallbacks = nodes.filter(n => n.type === 'svg');
    assert.equal(fallbacks.length, available ? 6 : 9);
    for (const svg of fallbacks) {
      assert.equal(svg.props['aria-hidden'], 'true');
      assert.equal(svg.props.focusable, 'false');
      assert.equal(svg.props.stroke, 'currentColor');
      assert.match(svg.children[0].props.d, /^M/);
    }
  }
});
