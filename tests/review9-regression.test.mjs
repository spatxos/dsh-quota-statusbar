import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const CLIENT = new URL('../client.js', import.meta.url);

test('floating popovers cache safe-area probes and refresh them only on resize', async () => {
  const source = await fs.readFile(CLIENT, 'utf8');
  const start = source.indexOf('    function readSafeAreaInsets()');
  const end = source.indexOf('    async function copyTextToClipboard(', start);
  assert.ok(start >= 0 && end > start, 'safe-area/floating-position block is present');

  let probes = 0;
  let measurements = 0;
  const probe = { style: { cssText: '' }, remove() {} };
  const insets = { top: 44, right: 0, bottom: 34, left: 0 };
  const document = {
    body: { appendChild() {} },
    createElement() { probes += 1; return probe; },
  };
  const getComputedStyle = () => {
    measurements += 1;
    return {
      paddingTop: `${insets.top}px`, paddingRight: `${insets.right}px`,
      paddingBottom: `${insets.bottom}px`, paddingLeft: `${insets.left}px`,
    };
  };
  const handlers = new Map();
  const on = scope => (type, fn) => handlers.set(`${scope}:${type}`, fn);
  const off = scope => (type, fn) => {
    if (handlers.get(`${scope}:${type}`) === fn) handlers.delete(`${scope}:${type}`);
  };
  const vv = {
    offsetLeft: 0, offsetTop: 20, width: 390, height: 500,
    addEventListener: on('vv'), removeEventListener: off('vv'),
  };
  const window = {
    innerWidth: 800, innerHeight: 600, visualViewport: vv,
    addEventListener: on('win'), removeEventListener: off('win'),
  };
  const pos = {};
  let cleanup = null;
  const React = {
    useState: () => [pos, value => {
      const next = typeof value === 'function' ? value(pos) : value;
      for (const key of Object.keys(pos)) delete pos[key];
      Object.assign(pos, next);
    }],
    useLayoutEffect: effect => { cleanup = effect(); },
  };
  const { useFloatingPosition } = runInNewContext(
    `${source.slice(start, end)}\n({ useFloatingPosition })`,
    { React, window, document, getComputedStyle },
  );
  const anchorEl = {
    getBoundingClientRect: () => ({ left: 200, top: 150, width: 60, height: 40, right: 260, bottom: 190 }),
  };
  const panelRef = { current: { offsetHeight: 300 } };

  useFloatingPosition(anchorEl, panelRef, 440, []);
  assert.equal(probes, 1, 'one probe on effect initialisation');
  assert.equal(measurements, 1, 'one computed-style read on initialisation');
  assert.deepEqual({ ...pos }, { left: 12, top: 174, width: 366, maxHeight: 398 });

  // Scrolling repositions from cached insets: it must not append/measure the probe.
  handlers.get('win:scroll')();
  handlers.get('vv:scroll')();
  handlers.get('win:scroll')();
  assert.equal(probes, 1, 'scroll must not re-read safe-area insets');
  assert.equal(measurements, 1, 'scroll must not re-read computed safe-area insets');

  // A visualViewport resize (for example the mobile keyboard) refreshes the cache.
  insets.top = 20;
  insets.bottom = 10;
  vv.height = 350;
  handlers.get('vv:resize')();
  assert.equal(probes, 2, 'visualViewport resize refreshes the cache');
  assert.equal(measurements, 2);
  assert.deepEqual({ ...pos }, { left: 12, top: 52, width: 366, maxHeight: 296 });

  // Window resize shares the same refresh path.
  handlers.get('win:resize')();
  assert.equal(probes, 3, 'window resize refreshes the cache');
  assert.equal(measurements, 3);

  cleanup();
  for (const key of ['win:resize', 'win:scroll', 'vv:resize', 'vv:scroll']) {
    assert.equal(handlers.has(key), false, `${key} listener was not removed`);
  }
});

test('popover info uses the shared quota icon and popover selects override only within popover controls', async () => {
  const source = await fs.readFile(CLIENT, 'utf8');
  assert.match(source, /Info:\s*'M[^']+'/, 'Info has a fallback quota path');
  assert.match(source, /quotaIcon\('Info',\s*14\)/, 'the info button reuses quotaIcon');
  assert.match(source, /\.dqs-pop-controls \.dqs-field-button\.dqs-pop-select\{max-width:none\}/,
    'the popover MenuField can use the popover width');
  assert.match(source, /\.dqs-field-button\.dqs-pop-select\{max-width:195px\}/,
    'upstream SettingsCard fields keep the 195px cap');
});
