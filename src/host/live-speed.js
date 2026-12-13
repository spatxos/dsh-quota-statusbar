/**
 * Live generation speed for dsh-quota-statusbar.
 *
 * DSH only records token counts and timings for a model step when that step
 * finishes (`assistant/message`), so a speed derived from finished steps is
 * frozen while the model is generating. While a step is in flight the host
 * publishes `agent/assistant-stream` frames: one `start`, then `chunk` frames
 * that each carry a host timestamp and the streamed text, then `end`.
 *
 * This tracker folds those frames into an instantaneous estimate:
 *
 *   characters per second = Δ(characters of this attempt) / Δ(time)
 *                           over a 2-second sliding window
 *   tokens per second      = characters per second ÷ characters per token
 *
 * "characters per token" is calibrated from each step that completes with a
 * known token count (characters of the attempt ÷ `usage.outputTokens`), with
 * outlier rejection and an exponential moving average; until the first sample
 * it falls back to DEFAULT_CHARS_PER_TOKEN. The live value is therefore an
 * estimate; the exact per-step average replaces it once the step settles.
 *
 * Everything here is pure, in-memory and read-only with respect to the session.
 */

export const DEFAULT_CHARS_PER_TOKEN = 2;
export const WINDOW_MS = 2000;
export const MIN_SPAN_MS = 200;
export const STALL_MS = 2000;
// Calibration guards: a sample needs enough material to be meaningful.
const MIN_TOKENS = 40;
const MIN_CHARS = 40;
const RATIO_MIN = 0.6;
const RATIO_MAX = 8;
const CLAMP_MIN = 1;
const CLAMP_MAX = 6;
const EMA = 0.35;
const MAX_SESSIONS = 64;

/** Code points of a string (an astral character counts once), without allocating an array. */
export function countCodePoints(text) {
  const s = String(text || '');
  let n = s.length;
  for (let i = 0, last = n - 1; i < last; i += 1) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n -= 1;
        i += 1;
      }
    }
  }
  return n;
}

function charactersOfChunk(chunk) {
  if (!chunk || typeof chunk !== 'object') return 0;
  if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') return countCodePoints(chunk.text);
  if (chunk.type === 'tool-call-delta') return countCodePoints(chunk.argumentsDelta);
  return 0;
}

function phaseOfChunk(chunk) {
  if (chunk?.type === 'reasoning-delta') return 'thinking';
  if (chunk?.type === 'tool-call-delta') return 'tool';
  if (chunk?.type === 'text-delta') return 'writing';
  return null;
}

function emptySession() {
  return {
    attemptId: null,
    turn: null,
    step: null,
    startedAt: null,
    endedAt: null,
    chars: 0,
    samples: [],
    phase: null,
    pending: null,
    charsPerToken: null,
    calibSamples: 0,
  };
}

function notLive(state, at) {
  return {
    live: false,
    tps: null,
    charsPerSecond: null,
    charsPerToken: state.charsPerToken ?? DEFAULT_CHARS_PER_TOKEN,
    calibrated: state.calibSamples > 0,
    calibSamples: state.calibSamples,
    phase: null,
    chars: 0,
    sinceMs: null,
    stalled: false,
    at,
  };
}

/**
 * @param {{ now?: () => number }} [options]
 */
export function createLiveSpeedTracker({ now = () => Date.now() } = {}) {
  const sessions = new Map();

  const ensure = (sessionId) => {
    let state = sessions.get(sessionId);
    if (!state) {
      state = emptySession();
      sessions.set(sessionId, state);
      while (sessions.size > MAX_SESSIONS) {
        const oldest = sessions.keys().next().value;
        sessions.delete(oldest);
      }
    }
    return state;
  };

  /** Fold one `agent/assistant-stream` frame. */
  function onFrame(sessionId, frame, at = now()) {
    if (!sessionId || !frame || typeof frame !== 'object') return;
    const state = ensure(sessionId);
    if (frame.type === 'start') {
      state.attemptId = frame.attemptId ?? null;
      state.turn = frame.turn ?? null;
      state.step = frame.step ?? null;
      state.startedAt = at;
      state.endedAt = null;
      state.chars = 0;
      state.samples = [];
      state.phase = null;
      state.pending = null;
      return;
    }
    if (frame.type === 'chunk') {
      if (state.endedAt !== null) return; // a stray chunk after the attempt ended
      const n = charactersOfChunk(frame.chunk);
      const phase = phaseOfChunk(frame.chunk);
      if (phase) state.phase = phase;
      if (n <= 0) return;
      state.chars += n;
      const sampleAt = Number.isFinite(frame.time) && frame.time > 0 ? frame.time : at;
      state.samples.push({ at: sampleAt, chars: state.chars });
      while (state.samples.length > 2 && state.samples[1].at < sampleAt - WINDOW_MS) state.samples.shift();
      return;
    }
    if (frame.type === 'end') {
      state.endedAt = at;
      const outcome = frame.outcome;
      if (outcome && outcome.kind === 'committed' && outcome.eventType === 'assistant/message') {
        state.pending = { turn: state.turn, step: state.step, chars: state.chars };
      } else {
        state.pending = null;
      }
    }
  }

  /**
   * Calibrate from a committed `assistant/message`. Safe to call repeatedly
   * with the latest message: only the attempt waiting in `pending` is used.
   */
  function settle(sessionId, { turn, step, outputTokens }, at = now()) {
    if (!sessionId || !sessions.has(sessionId)) return false;
    const state = sessions.get(sessionId);
    const pending = state.pending;
    if (!pending) return false;
    const tokens = Number(outputTokens);
    if (!Number.isFinite(tokens) || tokens < MIN_TOKENS) return false;
    if (pending.turn !== turn || pending.step !== step) return false;
    state.pending = null;
    if (pending.chars < MIN_CHARS) return false;
    const ratio = pending.chars / tokens;
    if (!(ratio >= RATIO_MIN && ratio <= RATIO_MAX)) return false;
    const clamped = Math.min(CLAMP_MAX, Math.max(CLAMP_MIN, ratio));
    state.charsPerToken = state.charsPerToken === null ? clamped : state.charsPerToken * (1 - EMA) + clamped * EMA;
    state.calibSamples += 1;
    return true;
  }

  /** Current estimate for a session. Never throws. */
  function read(sessionId, at = now()) {
    const state = sessionId ? sessions.get(sessionId) : null;
    if (!state || state.startedAt === null || state.endedAt !== null) return notLive(state || emptySession(), at);
    const samples = state.samples;
    let charsPerSecond = null;
    if (samples.length >= 2) {
      const first = samples[0];
      const last = samples[samples.length - 1];
      const elapsed = at - first.at;
      const sinceLast = at - last.at;
      if (elapsed >= MIN_SPAN_MS && sinceLast <= STALL_MS) {
        charsPerSecond = Math.max(0, last.chars - first.chars) * 1000 / elapsed;
      }
    }
    const charsPerToken = state.charsPerToken ?? DEFAULT_CHARS_PER_TOKEN;
    const stalled = samples.length > 0 && at - samples[samples.length - 1].at > STALL_MS;
    return {
      live: true,
      tps: charsPerSecond === null ? null : charsPerSecond / charsPerToken,
      charsPerSecond,
      charsPerToken,
      calibrated: state.calibSamples > 0,
      calibSamples: state.calibSamples,
      phase: state.phase,
      chars: state.chars,
      sinceMs: at - state.startedAt,
      stalled,
      at,
    };
  }

  function forget(sessionId) {
    if (sessionId) sessions.delete(sessionId);
  }

  return { onFrame, settle, read, forget, pendingOf: (sessionId) => sessions.get(sessionId)?.pending || null, size: () => sessions.size };
}
