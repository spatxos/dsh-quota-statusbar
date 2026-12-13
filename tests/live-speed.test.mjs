import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply as applyHost } from '../index.js';
import {
  DEFAULT_CHARS_PER_TOKEN,
  STALL_MS,
  WINDOW_MS,
  countCodePoints,
  createLiveSpeedTracker,
} from '../src/host/live-speed.js';

async function makeTempDir(prefix) {
  return fs.promises.mkdtemp(path.join(os.tmpdir(), prefix));
}

const startFrame = (turn = 1, step = 1) => ({ type: 'start', attemptId: 's:1', revision: 1, turn, step });
const textChunk = (text, time) => ({ type: 'chunk', revision: 2, index: 0, time, chunk: { type: 'text-delta', text } });
const endFrame = (kind = 'committed', eventType = 'assistant/message') => ({ type: 'end', revision: 3, index: 9, outcome: { kind, eventType, seq: 12 } });

test('Live speed tracker: sliding-window character rate, stall, phases and calibration from finished steps', () => {
  let at = 100_000;
  const tracker = createLiveSpeedTracker({ now: () => at });

  // Idle and unknown sessions are never "live"
  assert.equal(tracker.read('s1').live, false);
  assert.equal(tracker.onFrame('s1', null), undefined);

  // A started attempt without chunks is live but has no measurable rate yet
  tracker.onFrame('s1', startFrame(1, 1));
  let snap = tracker.read('s1');
  assert.equal(snap.live, true);
  assert.equal(snap.tps, null);
  assert.equal(snap.charsPerToken, DEFAULT_CHARS_PER_TOKEN, 'uncalibrated sessions use the documented fallback ratio');

  // 10 characters every 100 ms → 100 chars/s; each sample carries the host chunk timestamp
  for (let i = 1; i <= 10; i += 1) tracker.onFrame('s1', textChunk('0123456789', at + i * 100), at + i * 100);
  at += 1000;
  snap = tracker.read('s1');
  assert.equal(snap.chars, 100);
  assert.equal(snap.phase, 'writing');
  assert.equal(Math.round(snap.charsPerSecond), 100);
  assert.equal(snap.tps, 100 / DEFAULT_CHARS_PER_TOKEN);

  // Less than 200 ms of history is not enough for a reading
  tracker.onFrame('s2', startFrame(1, 1));
  tracker.onFrame('s2', textChunk('0123456789', at), at);
  tracker.onFrame('s2', textChunk('0123456789', at + 150), at + 150);
  assert.equal(tracker.read('s2', at + 150).tps, null);

  // The window only spans the last 2 seconds: a burst followed by a slowdown converges to the slow rate
  tracker.onFrame('s1', textChunk('x'.repeat(500), at + 100), at + 100);
  for (let i = 2; i <= 30; i += 1) tracker.onFrame('s1', textChunk('y', at + i * 100), at + i * 100);
  snap = tracker.read('s1', at + 3000);
  assert.equal(Math.round(snap.charsPerSecond), 10, 'only the last 2 s of samples count');
  assert.ok(snap.sinceMs >= 2900);

  // No chunk for more than 2 s → the rate disappears while the attempt stays live
  snap = tracker.read('s1', at + 3000 + STALL_MS + 1);
  assert.equal(snap.live, true);
  assert.equal(snap.tps, null);
  assert.equal(snap.stalled, true);

  // Reasoning and tool-call deltas are metered too and name the phase
  tracker.onFrame('s3', startFrame(2, 1));
  tracker.onFrame('s3', { type: 'chunk', time: at, chunk: { type: 'reasoning-delta', text: 'thinking…' } }, at);
  assert.equal(tracker.read('s3', at).phase, 'thinking');
  tracker.onFrame('s3', { type: 'chunk', time: at + 300, chunk: { type: 'tool-call-delta', argumentsDelta: '{"a":1}', name: 'read' } }, at + 300);
  snap = tracker.read('s3', at + 300);
  assert.equal(snap.phase, 'tool');
  assert.equal(snap.chars, countCodePoints('thinking…') + '{"a":1}'.length, 'reasoning and tool-call argument text are both metered');
  // Usage / finish records carry no text and are ignored
  tracker.onFrame('s3', { type: 'chunk', time: at + 350, chunk: { type: 'usage', usage: { outputTokens: 5 } } }, at + 350);
  assert.equal(tracker.read('s3', at + 350).chars, snap.chars);

  assert.equal(countCodePoints('ab😀'), 3, 'an astral character counts once');
  assert.equal(countCodePoints('中文'), 2);

  // --- Calibration --------------------------------------------------------------------------------------
  tracker.onFrame('s4', startFrame(1, 1));
  for (let i = 1; i <= 10; i += 1) tracker.onFrame('s4', textChunk('0123456789', at + i * 100), at + i * 100);
  tracker.onFrame('s4', endFrame(), at + 1100);
  assert.equal(tracker.read('s4', at + 1100).live, false, 'a finished attempt is no longer live');
  assert.equal(tracker.settle('s4', { turn: 1, step: 1, outputTokens: 25 }, at + 1200), false, 'a sample needs at least 40 tokens to mean anything');
  assert.ok(tracker.pendingOf('s4'), 'a too-small sample stays pending');
  assert.equal(tracker.settle('s4', { turn: 1, step: 1, outputTokens: 50 }, at + 1200), true, '100 characters / 50 tokens calibrates the ratio to 2');
  assert.equal(tracker.settle('s4', { turn: 1, step: 1, outputTokens: 50 }, at + 1200), false, 'the same finished step is only used once');
  tracker.onFrame('s4', startFrame(1, 2));
  snap = tracker.read('s4', at + 1200);
  assert.equal(snap.charsPerToken, 2, '100 characters ÷ 50 tokens');
  assert.equal(snap.calibrated, true);
  assert.equal(snap.calibSamples, 1);

  // The next finished step blends in with an exponential moving average
  tracker.onFrame('s4', textChunk('a'.repeat(200), at + 1300), at + 1300);
  tracker.onFrame('s4', textChunk('b'.repeat(200), at + 1600), at + 1600);
  tracker.onFrame('s4', endFrame(), at + 1700);
  assert.equal(tracker.settle('s4', { turn: 1, step: 2, outputTokens: 50 }, at + 1800), true, 'ratio 8 passes the outlier bound');
  // …but it is clamped to 6 before it is blended into the moving average (α = 0.35)
  assert.ok(Math.abs(tracker.read('s4', at + 1800).charsPerToken - (2 * 0.65 + 6 * 0.35)) < 1e-9);
  // A ratio above 8 chars/token is an outlier (bad tokenisation or mixed content) and is discarded
  tracker.onFrame('s4', startFrame(1, 3));
  tracker.onFrame('s4', textChunk('c'.repeat(900), at + 1900), at + 1900);
  tracker.onFrame('s4', endFrame(), at + 2000);
  assert.equal(tracker.settle('s4', { turn: 1, step: 3, outputTokens: 50 }, at + 2100), false);
  assert.equal(tracker.read('s4', at + 2100).calibSamples, 2);
  assert.equal(tracker.pendingOf('s4'), null, 'a rejected sample is not retried');

  // Guards: wrong step, tiny samples and abandoned attempts never calibrate
  tracker.onFrame('s5', startFrame(4, 2));
  tracker.onFrame('s5', textChunk('z'.repeat(300), at + 100), at + 100);
  tracker.onFrame('s5', endFrame(), at + 200);
  assert.equal(tracker.settle('s5', { turn: 4, step: 1, outputTokens: 100 }, at + 300), false, 'another step does not match');
  assert.ok(tracker.pendingOf('s5'), 'the pending sample survives a non-matching step');
  assert.equal(tracker.settle('s5', { turn: 4, step: 2, outputTokens: 10 }, at + 300), false, 'too few tokens to be meaningful');
  tracker.onFrame('s5', startFrame(4, 3));
  tracker.onFrame('s5', textChunk('z'.repeat(300), at + 400), at + 400);
  tracker.onFrame('s5', endFrame('abandoned'), at + 500);
  assert.equal(tracker.pendingOf('s5'), null);
  assert.equal(tracker.settle('s5', { turn: 4, step: 3, outputTokens: 100 }, at + 600), false);

  // Memory is bounded and disposed sessions are forgotten
  assert.ok(tracker.size() <= 64);
  tracker.forget('s1');
  assert.equal(tracker.read('s1').live, false);
});

test('Live speed endpoint: JSON snapshot, streamed pushes while generating, and cleanup on disconnect', async () => {
  const dir = await makeTempDir('dqs-live-');
  const prevDshHome = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  try {
    let route = null;
    const listeners = new Map();
    const mockCtx = {
      logger: { info() {}, warn() {}, debug() {} },
      provide() {},
      set(k, v) { this[k] = v; },
      effect(fn) { fn(); },
      get(name) {
        if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'zai-coding-cn', model: 'GLM-5.4' }) };
        if (name === 'llm') return { listProviders: () => [] };
        return undefined;
      },
      on(event, listener, options) {
        if (!listeners.has(event)) listeners.set(event, []);
        listeners.get(event).push(listener);
        assert.equal(options?.global, true, `${event} is subscribed globally so every agent's frames arrive`);
        return () => listeners.get(event)?.splice(listeners.get(event).indexOf(listener), 1);
      },
      inject(deps, cb) {
        if (deps.includes('webServer')) {
          cb({ effect: (fn) => fn(), webServer: { register(r) { route = r; return () => {}; } } });
        }
      },
    };
    applyHost(mockCtx, {});
    assert.ok(route);
    const emit = (event, payload) => { for (const listener of listeners.get(event) || []) listener(payload); };
    const headers = { host: '127.0.0.1:59167' };
    const call = (url) => new Promise((resolve, reject) => {
      let code = 0;
      let body = '';
      const req = { method: 'GET', url, headers, once() {}, on() {} };
      const res = {
        writeHead(c, h) { code = c; this.headers = h; },
        write(chunk) { body += chunk; },
        end(chunk) { if (chunk) body += chunk; },
        once() {},
      };
      // The host admits `auth: 'required'` routes and passes the admitted Peer as the third argument
      route.handler(req, res, { admitted: true }).then(() => resolve({ code, body, headers: res.headers })).catch(reject);
    });

    // Plain JSON: idle session
    let res = await call('/quota-statusbar/api/live-speed?sessionId=session-a');
    assert.equal(res.code, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true, sessionId: 'session-a', live: false, tps: null, charsPerSecond: null, charsPerToken: DEFAULT_CHARS_PER_TOKEN, calibrated: false, calibSamples: 0, phase: null, chars: 0, sinceMs: null, stalled: false, at: JSON.parse(res.body).at });

    // A streaming attempt makes the same endpoint live, with the estimate derived from chunk timestamps
    const t0 = Date.now() - 1000;
    emit('agent/assistant-stream', { agent: { session: { id: 'session-a' } }, frame: startFrame(1, 1) });
    for (let i = 1; i <= 10; i += 1) emit('agent/assistant-stream', { agent: { session: { id: 'session-a' } }, frame: { type: 'chunk', time: t0 + i * 100, chunk: { type: 'text-delta', text: '0123456789' } } });
    res = await call('/quota-statusbar/api/live-speed?sessionId=session-a');
    const live = JSON.parse(res.body);
    assert.equal(live.live, true);
    assert.equal(live.chars, 100);
    assert.ok(Math.abs(live.charsPerSecond - 100) < 12, `chars/s ≈ 100, got ${live.charsPerSecond}`);
    assert.equal(live.tps, live.charsPerSecond / DEFAULT_CHARS_PER_TOKEN);

    // Streaming requires a session
    res = await call('/quota-statusbar/api/live-speed?stream=1');
    assert.equal(res.code, 400);

    // SSE: headers, an immediate first frame, a push when the estimate changes, and cleanup on close
    const frames = [];
    const closers = [];
    let writeHeadArgs = null;
    const req = { method: 'GET', url: '/quota-statusbar/api/live-speed?sessionId=session-a&stream=1', headers, once(ev, fn) { if (ev === 'close') closers.push(fn); } };
    const sse = {
      writeHead(code, h) { writeHeadArgs = { code, h }; },
      write(chunk) { frames.push(String(chunk)); },
      end() { throw new Error('an SSE response must stay open'); },
      once(ev, fn) { if (ev === 'close') closers.push(fn); },
    };
    await route.handler(req, sse, { admitted: true });
    assert.equal(writeHeadArgs.code, 200);
    assert.match(writeHeadArgs.h['content-type'], /text\/event-stream/);
    assert.equal(writeHeadArgs.h['x-accel-buffering'], 'no');
    assert.equal(frames.length, 1, 'the first frame is sent immediately');
    assert.equal(JSON.parse(frames[0].replace(/^data: /, '')).live, true);
    // A committed end frame changes the published state → one more frame within the 250 ms tick
    emit('agent/assistant-stream', { agent: { session: { id: 'session-a' } }, frame: endFrame() });
    await new Promise((resolve) => setTimeout(resolve, 420));
    assert.ok(frames.length >= 2, 'the change was pushed without a client request');
    assert.equal(JSON.parse(frames[frames.length - 1].replace(/^data: /, '')).live, false);
    assert.equal(closers.length, 2, 'both the request and the response can signal disconnect');
    for (const close of closers) close();
    // Disposed agents are dropped
    emit('agent/disposed', { agent: { session: { id: 'session-a' } } });
    res = await call('/quota-statusbar/api/live-speed?sessionId=session-a');
    assert.equal(JSON.parse(res.body).live, false);
    // Unknown events and payloads never throw
    emit('agent/assistant-stream', undefined);
    emit('agent/assistant-stream', { agent: undefined, frame: { type: 'chunk' } });
    emit('agent/disposed', {});
  } finally {
    if (prevDshHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevDshHome;
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('Live speed constants follow the sliding-window contract', () => {
  assert.equal(WINDOW_MS, 2000);
  assert.ok(STALL_MS >= WINDOW_MS, 'a stalled attempt stops showing a rate no later than the window length');
});
