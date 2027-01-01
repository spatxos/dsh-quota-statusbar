/**
 * Incremental, read-only DSH session log analytics engine.
 *
 * Scans `$DSH_HOME/sessions/<workspace>/<session>/session.v*.jsonl.zstd` (and
 * plain `.jsonl`) using Node 24's built-in `node:zlib` zstd decompression,
 * caching each session file by `(mtimeMs, size)` so unchanged sessions cost 0ms.
 *
 * Powers the clickable ZCode-style analytics popovers in DSH:
 *  - Generation Speed dashboard (calendar heatmap + trend + model share + min/max/latest)
 *  - Token Usage dashboard (session / today / 7d / month / project / all + cache hit)
 *  - Tool Call & Latency dashboard (counts, error counts, per-tool duration ranking)
 *  - Lightweight Dock Summary for the uncluttered bottom statusbar
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { resolveDshHome } from './settings.js';
import { estimateUsageCostCny } from './pricing.js';

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const MAX_SESSION_FILE_BYTES = 64 * 1024 * 1024;
const SCAN_DEBOUNCE_MS = 3_000;

function pad2(n) { return n < 10 ? `0${n}` : String(n); }

export function localDayKey(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseDateRange(range) {
  if (typeof range !== 'string' || !range.startsWith('dates:')) return null;
  const bad = () => Object.assign(new Error('Invalid date range'), { statusCode: 400 });
  const match = /^dates:(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})$/.exec(range);
  if (!match || match[1] > match[2]) throw bad();
  const parseDay = (key) => {
    const [year, month, day] = key.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    if (localDayKey(date.getTime()) !== key) throw bad();
    return date;
  };
  const start = parseDay(match[1]);
  const end = parseDay(match[2]);
  // Next local midnight, not a fixed 24-hour offset across DST transitions.
  const until = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1);
  return { from: start.getTime(), until: until.getTime() };
}

export function localMonthKey(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

function round1(n) {
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : 0;
}

/**
 * Extract first non-empty token timestamp from DSH v4 assistant/message `stream` array.
 */
function extractFirstTokenTime(stream) {
  if (!Array.isArray(stream) || stream.length === 0) return null;
  for (const item of stream) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'text-chunks' || item.type === 'reasoning-chunks' || item.type === 'thinking-chunks') {
      if (typeof item.time0 === 'number' && Number.isFinite(item.time0)) return item.time0;
    }
    if (item.type === 'chunk' && typeof item.time === 'number' && Number.isFinite(item.time)) {
      const ck = item.chunk;
      if (ck && (ck.type === 'text-delta' || ck.type === 'reasoning-delta' || ck.type === 'thinking-delta' || ck.type === 'tool-call-delta' || ck.type === 'block-start')) {
        return item.time;
      }
    }
  }
  return null;
}

/**
 * Decode a multi-frame concatenated Zstandard session log buffer into JSONL strings.
 * Handles rare occurrences of the 4-byte Zstd magic sequence inside compressed payload
 * by extending the end boundary to subsequent magic offsets when a slice fails decompression.
 */
export function decodeZstdFrames(buf) {
  const texts = [];
  if (!buf || buf.length < 4 || typeof zlib.zstdDecompressSync !== 'function') return texts;
  const offsets = [];
  let idx = 0;
  while ((idx = buf.indexOf(ZSTD_MAGIC, idx)) !== -1) {
    offsets.push(idx);
    idx += 4;
  }
  let i = 0;
  while (i < offsets.length) {
    const start = offsets[i];
    let decoded = false;
    // Try next magic offset first (normal case), extending forward if magic appeared inside payload
    const maxLookahead = Math.min(offsets.length, i + 8);
    for (let j = i + 1; j <= maxLookahead; j++) {
      const end = j < offsets.length ? offsets[j] : buf.length;
      try {
        const out = zlib.zstdDecompressSync(buf.subarray(start, end));
        if (out && out.length > 0) texts.push(out.toString('utf8'));
        i = j;
        decoded = true;
        break;
      } catch {
        // Retry with larger slice in case ZSTD_MAGIC occurred inside frame payload
      }
    }
    if (!decoded) i += 1;
  }
  return texts;
}

/**
 * Parse lines of one DSH session log into compact step + tool telemetry records.
 */
export function parseSessionEventsText(chunks, fallbackMeta = {}) {
  let sessionId = fallbackMeta.sessionId || '';
  let cwd = fallbackMeta.cwd || '';
  let createdAt = fallbackMeta.createdAt || 0;
  let activeProvider = '';
  let activeModel = '';

  const stepStartByKey = new Map();
  const toolCallById = new Map();
  const turns = new Set();
  const steps = [];
  const tools = [];
  let latestTs = 0;

  for (const chunk of chunks) {
    const lines = chunk.split('\n');
    for (const line of lines) {
      if (!line || line[0] !== '{') continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (!ev || typeof ev !== 'object') continue;

      if (ev.type === 'session') {
        if (ev.id) sessionId = String(ev.id);
        if (ev.cwd) cwd = String(ev.cwd);
        if (typeof ev.createdAt === 'number') createdAt = ev.createdAt;
        continue;
      }

      const ts = typeof ev.time === 'number' ? ev.time : 0;
      if (ts > latestTs) latestTs = ts;

      if (ev.type === 'model/selection') {
        const d = ev.data || {};
        if (d.provider) activeProvider = String(d.provider);
        if (d.model) activeModel = String(d.model);
        continue;
      }

      if (ev.type === 'request/header') {
        const cfg = ev.data?.header?.config;
        if (cfg?.provider) activeProvider = String(cfg.provider);
        if (cfg?.model) activeModel = String(cfg.model);
        continue;
      }

      if (ev.type === 'step/start') {
        const d = ev.data || {};
        const key = `${d.turn ?? 0}:${d.step ?? 0}`;
        if (ts > 0) stepStartByKey.set(key, ts);
        continue;
      }

      if (ev.type === 'assistant/message') {
        const d = ev.data || {};
        const turn = Number(d.turn) || 0;
        const step = Number(d.step) || 0;
        if (turn > 0) turns.add(turn);
        const key = `${turn}:${step}`;
        const stepStart = stepStartByKey.get(key) ?? null;
        const firstToken = extractFirstTokenTime(d.stream);
        const usage = d.usage || {};

        const uncachedInput = Number(usage.inputTokens ?? usage.uncachedInputTokens ?? 0) || 0;
        const cacheRead = Number(usage.cacheReadTokens ?? 0) || 0;
        const cacheWrite = Number(usage.cacheWriteTokens ?? 0) || 0;
        const output = Number(usage.outputTokens ?? 0) || 0;
        const billedInput = uncachedInput + cacheRead + cacheWrite;
        const total = Number(usage.totalTokens) || (billedInput + output);

        const llmMs = stepStart && ts >= stepStart ? ts - stepStart : 0;
        const ttftMs = stepStart && firstToken && firstToken >= stepStart ? firstToken - stepStart : null;
        const decodeMs = firstToken && ts > firstToken ? ts - firstToken : 0;
        const tps = decodeMs >= 50 && output > 0 ? output / (decodeMs / 1000) : null;

        const est = estimateUsageCostCny({
          model: activeModel || 'unknown',
          uncachedInput,
          cacheRead,
          cacheWrite,
          output,
        });

        steps.push({
          ts: ts || createdAt,
          stepStartTs: stepStart || ts || createdAt,
          day: localDayKey(ts || createdAt),
          sessionId,
          cwd,
          turn,
          step,
          provider: activeProvider || 'unknown',
          model: activeModel || 'unknown',
          uncachedInput,
          cacheRead,
          cacheWrite,
          billedInput,
          output,
          total,
          llmMs,
          ttftMs,
          decodeMs,
          tps: tps !== null && Number.isFinite(tps) && tps < 2000 ? round1(tps) : null,
          estCostCny: est.costCny,
          cacheSavedCny: est.cacheSavedCny,
          isFallbackPrice: est.isFallback,
        });
        continue;
      }

      if (ev.type === 'tool/call') {
        const d = ev.data || {};
        const callId = d.callId ? String(d.callId) : '';
        const name = d.name ? String(d.name) : 'unknown';
        if (callId) toolCallById.set(callId, { ts, name });
        continue;
      }

      if (ev.type === 'tool/result') {
        const d = ev.data || {};
        const msg = d.message || {};
        const callId = String(msg.toolCallId || msg.source?.callId || d.callId || '');
        const started = callId ? toolCallById.get(callId) : null;
        const name = started?.name || String(d.name || 'unknown');
        const durationMs = started?.ts && ts >= started.ts ? ts - started.ts : 0;
        const isError = Boolean(msg.isError || d.isError);
        tools.push({
          ts: ts || createdAt,
          day: localDayKey(ts || createdAt),
          sessionId,
          cwd,
          name,
          durationMs,
          isError,
        });
      }
    }
  }

  return {
    sessionId,
    cwd,
    createdAt,
    latestTs,
    turnsCount: turns.size,
    steps,
    tools,
  };
}

function normalizeCwd(p) {
  if (!p || typeof p !== 'string') return '';
  const trimmed = p.trim();
  if (!trimmed) return '';
  const isWin = /^[A-Za-z]:/.test(trimmed) || trimmed.includes('\\');
  const unified = trimmed.replace(/\\/g, '/');
  if (unified === '/') return '/';
  const stripped = unified.replace(/\/+$/, '');
  if (!stripped) return '/';
  return isWin ? stripped.toLowerCase() : stripped;
}

export class SessionAnalyticsService {
  constructor({ sessionsDir, env = process.env, now = () => Date.now(), logger } = {}) {
    this.sessionsDir = sessionsDir || path.join(resolveDshHome(env), 'sessions');
    this.now = now;
    this.logger = logger;
    /** Map<filePath, { mtimeMs, size, parsed }> */
    this.fileCache = new Map();
    this.lastScanAt = 0;
    this.scanPromise = null;
  }

  async ensureScanned(force = false) {
    const now = this.now();
    if (!force && this.lastScanAt && now - this.lastScanAt < SCAN_DEBOUNCE_MS) {
      return;
    }
    if (this.scanPromise) return this.scanPromise;
    this.scanPromise = this._scanAll().finally(() => {
      this.lastScanAt = this.now();
      this.scanPromise = null;
    });
    return this.scanPromise;
  }

  async _scanAll() {
    if (!fsSync.existsSync(this.sessionsDir)) return;
    const seenPaths = new Set();

    let workspaceDirs = [];
    try {
      workspaceDirs = await fs.readdir(this.sessionsDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const wsEnt of workspaceDirs) {
      if (!wsEnt.isDirectory()) continue;
      const wsPath = path.join(this.sessionsDir, wsEnt.name);
      let sessDirs = [];
      try {
        sessDirs = await fs.readdir(wsPath, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const sEnt of sessDirs) {
        if (!sEnt.isDirectory()) continue;
        const sDir = path.join(wsPath, sEnt.name);
        let files = [];
        try {
          files = await fs.readdir(sDir);
        } catch {
          continue;
        }
        const logFile = files
          .filter((f) => /^session\.v\d+\.jsonl(\.zstd)?$/.test(f))
          .sort((a, b) => {
            const va = Number(/^session\.v(\d+)/.exec(a)?.[1] || 0);
            const vb = Number(/^session\.v(\d+)/.exec(b)?.[1] || 0);
            return va !== vb ? va - vb : a.localeCompare(b);
          })
          .pop();
        if (!logFile) continue;

        if (logFile.endsWith('.zstd') && typeof zlib.zstdDecompressSync !== 'function') {
          if (!this._warnedNoZstd) {
            this._warnedNoZstd = true;
            this.logger?.warn?.('dsh-quota-statusbar: zlib.zstdDecompressSync requires Node >=22.15; .zstd session logs skipped');
          }
          continue;
        }

        const fullPath = path.join(sDir, logFile);
        seenPaths.add(fullPath);

        let st;
        try { st = await fs.stat(fullPath); } catch { continue; }
        if (!st.isFile() || st.size === 0 || st.size > MAX_SESSION_FILE_BYTES) continue;

        const cached = this.fileCache.get(fullPath);
        if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) continue;

        try {
          const buf = await fs.readFile(fullPath);
          const chunks = logFile.endsWith('.zstd')
            ? decodeZstdFrames(buf)
            : [buf.toString('utf8')];
          const parsed = parseSessionEventsText(chunks, {
            sessionId: sEnt.name,
            createdAt: st.birthtimeMs || st.mtimeMs,
          });
          this.fileCache.set(fullPath, { mtimeMs: st.mtimeMs, size: st.size, parsed });
        } catch (err) {
          this.logger?.debug?.('dsh-quota-statusbar: failed scanning %s: %s', fullPath, err?.message || err);
        }
      }
    }

    for (const key of this.fileCache.keys()) {
      if (!seenPaths.has(key)) this.fileCache.delete(key);
    }
  }

  _allSessions() {
    const list = [];
    for (const entry of this.fileCache.values()) {
      if (entry.parsed) list.push(entry.parsed);
    }
    return list;
  }

  _resolveTargetCwd(sessions, sessionId, cwd) {
    if (cwd) return normalizeCwd(cwd);
    if (sessionId) {
      const hit = sessions.find((s) => s.sessionId === sessionId);
      if (hit && hit.cwd) return normalizeCwd(hit.cwd);
    }
    return '';
  }

  /**
   * Compact per-provider DSH usage telemetry (used by pure-inference Third-Party
   * Providers & Custom Model APIs that do not expose an upstream balance API).
   */
  async getProviderTelemetry(providerId) {
    await this.ensureScanned();
    const target = String(providerId || '').trim().toLowerCase();
    const bare = target.startsWith('modlens-') ? target.slice('modlens-'.length) : target;
    const todayKey = localDayKey(this.now());

    let todayTokens = 0;
    let todayRequests = 0;
    let totalTokens = 0;
    let totalRequests = 0;
    let decodeMs = 0;
    let decodeTokens = 0;
    let ttftMs = 0;
    let ttftSteps = 0;
    let billedInput = 0;
    let cacheRead = 0;

    for (const s of this._allSessions()) {
      for (const st of s.steps) {
        const sp = String(st.provider || '').toLowerCase();
        const spBare = sp.startsWith('modlens-') ? sp.slice('modlens-'.length) : sp;
        if (target && sp !== target && spBare !== bare) continue;
        totalTokens += st.total;
        totalRequests += 1;
        billedInput += st.billedInput;
        cacheRead += st.cacheRead;
        if (st.day === todayKey) {
          todayTokens += st.total;
          todayRequests += 1;
        }
        if (st.tps !== null && st.decodeMs > 0 && st.output > 0) {
          decodeMs += st.decodeMs;
          decodeTokens += st.output;
        }
        if (st.ttftMs !== null) {
          ttftMs += st.ttftMs;
          ttftSteps += 1;
        }
      }
    }

    return {
      todayTokens,
      todayRequests,
      totalTokens,
      totalRequests,
      avgTps: decodeMs > 0 ? round1(decodeTokens / (decodeMs / 1000)) : null,
      avgTtftMs: ttftSteps > 0 ? Math.round(ttftMs / ttftSteps) : null,
      cacheHitPercent: billedInput > 0 ? Math.round((cacheRead / billedInput) * 100) : null,
    };
  }

  /**
   * Compact summary for the bottom dock bar (~500 bytes).
   */
  async getDockSummary({ sessionId = '', cwd = '', fresh = false } = {}) {
    await this.ensureScanned(Boolean(fresh));
    const sessions = this._allSessions();
    const now = this.now();
    const todayKey = localDayKey(now);
    const monthKey = localMonthKey(now);
    const targetCwd = this._resolveTargetCwd(sessions, sessionId, cwd);

    const agg = () => ({
      totalTokens: 0,
      billedInput: 0,
      cacheRead: 0,
      outputTokens: 0,
      estCostCny: 0,
      cacheSavedCny: 0,
      steps: 0,
      turns: new Set(),
      sessions: new Set(),
      decodeMs: 0,
      decodeTokens: 0,
      ttftMs: 0,
      ttftSteps: 0,
      llmMs: 0,
      toolCalls: 0,
      toolErrors: 0,
      toolMs: 0,
      latestTps: null,
      latestTs: 0,
    });

    const curSess = agg();
    const today = agg();
    const month = agg();
    const project = agg();
    const all = agg();

    const addStep = (bucket, st) => {
      bucket.totalTokens += st.total;
      bucket.billedInput += st.billedInput;
      bucket.cacheRead += st.cacheRead;
      bucket.outputTokens += st.output;
      bucket.estCostCny += st.estCostCny || 0;
      bucket.cacheSavedCny += st.cacheSavedCny || 0;
      bucket.steps += 1;
      if (st.turn > 0) bucket.turns.add(`${st.sessionId}:${st.turn}`);
      if (st.sessionId) bucket.sessions.add(st.sessionId);
      if (st.tps !== null && st.decodeMs > 0 && st.output > 0) {
        bucket.decodeMs += st.decodeMs;
        bucket.decodeTokens += st.output;
      }
      if (st.ttftMs !== null) {
        bucket.ttftMs += st.ttftMs;
        bucket.ttftSteps += 1;
      }
      bucket.llmMs += st.llmMs;
      if (st.tps !== null && st.ts >= bucket.latestTs) {
        bucket.latestTps = st.tps;
        bucket.latestTs = st.ts;
      }
    };

    const addTool = (bucket, tl) => {
      bucket.toolCalls += 1;
      if (tl.isError) bucket.toolErrors += 1;
      bucket.toolMs += tl.durationMs;
    };

    for (const s of sessions) {
      const isCur = Boolean(sessionId && s.sessionId === sessionId);
      const isProj = Boolean(targetCwd && normalizeCwd(s.cwd) === targetCwd);
      for (const st of s.steps) {
        addStep(all, st);
        if (st.day === todayKey) addStep(today, st);
        if (st.day && st.day.startsWith(monthKey)) addStep(month, st);
        if (isProj) addStep(project, st);
        if (isCur) addStep(curSess, st);
      }
      for (const tl of s.tools) {
        addTool(all, tl);
        if (tl.day === todayKey) addTool(today, tl);
        if (tl.day && tl.day.startsWith(monthKey)) addTool(month, tl);
        if (isProj) addTool(project, tl);
        if (isCur) addTool(curSess, tl);
      }
    }

    const finalize = (b) => ({
      totalTokens: b.totalTokens,
      billedInput: b.billedInput,
      cacheRead: b.cacheRead,
      cacheHitPercent: b.billedInput > 0 ? Math.round((b.cacheRead / b.billedInput) * 100) : null,
      outputTokens: b.outputTokens,
      estCostCny: Math.round((b.estCostCny || 0) * 100) / 100,
      cacheSavedCny: Math.round((b.cacheSavedCny || 0) * 100) / 100,
      steps: b.steps,
      turns: b.turns.size,
      sessions: b.sessions.size,
      avgTps: b.decodeMs > 0 ? round1(b.decodeTokens / (b.decodeMs / 1000)) : null,
      latestTps: b.latestTps,
      avgTtftMs: b.ttftSteps > 0 ? Math.round(b.ttftMs / b.ttftSteps) : null,
      llmMs: b.llmMs,
      toolCalls: b.toolCalls,
      toolErrors: b.toolErrors,
      toolMs: b.toolMs,
    });

    // Build per-turn summaries for the active session (powers the per-turn answer footer line!)
    const sessionTurns = {};
    if (sessionId) {
      const curSessionObj = sessions.find((s) => s.sessionId === sessionId);
      if (curSessionObj) {
        const turnMap = new Map();
        for (const st of curSessionObj.steps) {
          if (!st.turn) continue;
          let rec = turnMap.get(st.turn);
          if (!rec) {
            rec = {
              turn: st.turn,
              model: st.model,
              provider: st.provider,
              startTs: st.stepStartTs || st.ts,
              endTs: st.ts,
              segments: 0,
              decodeMs: 0,
              decodeTokens: 0,
              llmMs: 0,
              ttftMs: null,
              peakTps: null,
              billedInput: 0,
              cacheRead: 0,
              outputTokens: 0,
              totalTokens: 0,
              estCostCny: 0,
              isFallbackPrice: false,
            };
            turnMap.set(st.turn, rec);
          }
          rec.model = st.model || rec.model;
          rec.provider = st.provider || rec.provider;
          if ((st.stepStartTs || st.ts) < rec.startTs) rec.startTs = st.stepStartTs || st.ts;
          if (st.ts > rec.endTs) rec.endTs = st.ts;
          rec.segments += 1;
          rec.llmMs += st.llmMs;
          if (rec.ttftMs === null && st.ttftMs !== null) rec.ttftMs = st.ttftMs;
          if (st.tps !== null && st.decodeMs > 0 && st.output > 0) {
            rec.decodeMs += st.decodeMs;
            rec.decodeTokens += st.output;
            if (rec.peakTps === null || st.tps > rec.peakTps) rec.peakTps = st.tps;
          }
          rec.billedInput += st.billedInput;
          rec.cacheRead += st.cacheRead;
          rec.outputTokens += st.output;
          rec.totalTokens += st.total;
          rec.estCostCny += st.estCostCny || 0;
          if (st.isFallbackPrice) rec.isFallbackPrice = true;
        }
        for (const [tNum, rec] of turnMap.entries()) {
          sessionTurns[String(tNum)] = {
            turn: tNum,
            model: rec.model,
            provider: rec.provider,
            startTs: rec.startTs,
            endTs: rec.endTs,
            segments: rec.segments,
            decodeMs: rec.decodeMs,
            llmMs: rec.llmMs,
            ttftMs: rec.ttftMs,
            avgTps: rec.decodeMs > 0 ? round1(rec.decodeTokens / (rec.decodeMs / 1000)) : null,
            peakTps: rec.peakTps,
            billedInput: rec.billedInput,
            cacheRead: rec.cacheRead,
            outputTokens: rec.outputTokens,
            totalTokens: rec.totalTokens,
            estCostCny: Math.round(rec.estCostCny * 100) / 100,
            isFallbackPrice: rec.isFallbackPrice,
          };
        }
      }
    }

    return {
      todayKey,
      sessionId,
      cwd: targetCwd,
      session: finalize(curSess),
      today: finalize(today),
      month: finalize(month),
      project: finalize(project),
      all: finalize(all),
      sessionTurns,
      scannedSessions: sessions.length,
      updatedAt: now,
    };
  }

  /**
   * Full interactive dashboard query supporting Scope × TimeRange × Month × Model filter.
   * Mirrors `zcode-token-usage-statusbar` Speed / Token / Tool analytics popovers.
   */
  async getAnalytics({
    scope = 'all',
    range = 'month',
    sessionId = '',
    cwd = '',
    month = '',
    models = [],
    sinceMs = 0,
  } = {}) {
    await this.ensureScanned();
    const sessions = this._allSessions();
    const now = this.now();
    const targetCwd = this._resolveTargetCwd(sessions, sessionId, cwd);
    const activeMonth = /^\d{4}-\d{2}$/.test(month) ? month : localMonthKey(now);
    const todayKey = localDayKey(now);

    const startOfToday = new Date(now);
    startOfToday.setHours(0, 0, 0, 0);
    // Use local calendar arithmetic rather than fixed 24h multiples so DST transitions stay accurate.
    const startOf7d = new Date(startOfToday.getFullYear(), startOfToday.getMonth(), startOfToday.getDate() - 6).getTime();
    const startOf30d = new Date(startOfToday.getFullYear(), startOfToday.getMonth(), startOfToday.getDate() - 29).getTime();
    const explicitSince = Number(sinceMs);
    const hasExplicitSince = Number.isFinite(explicitSince) && explicitSince > 0;
    const [mYear, mMon] = activeMonth.split('-').map(Number);
    const monthStartMs = new Date(mYear, mMon - 1, 1, 0, 0, 0, 0).getTime();
    const monthEndMs = new Date(mYear, mMon, 1, 0, 0, 0, 0).getTime();

    // 1. Scope filter (fail-closed when session/project scope lacks an identifier)
    const scopedSessions = sessions.filter((s) => {
      if (scope === 'session') return Boolean(sessionId) && s.sessionId === sessionId;
      if (scope === 'project') return Boolean(targetCwd) && normalizeCwd(s.cwd) === targetCwd;
      return true; // 'all' | 'recent'
    });

    // 2. Time filter helper
    const dates = parseDateRange(range);
    const inRange = (ts) => {
      if (dates) return ts >= dates.from && ts < dates.until;
      if (hasExplicitSince) return ts >= explicitSince;
      if (range === 'today') return ts >= startOfToday.getTime();
      if (range === '7d') return ts >= startOf7d;
      if (range === '30d') return ts >= startOf30d;
      if (range === 'month') return ts >= monthStartMs && ts < monthEndMs;
      return true; // 'all' | 'recent' | '20t'
    };

    // Collect all models available in this scope+range BEFORE model-pill filtering
    let allRangeSteps = [];
    let rawTools = [];
    for (const s of scopedSessions) {
      for (const st of s.steps) {
        if (inRange(st.ts)) allRangeSteps.push(st);
      }
      for (const tl of s.tools) {
        if (inRange(tl.ts)) rawTools.push(tl);
      }
    }
    allRangeSteps.sort((a, b) => a.ts - b.ts);
    rawTools.sort((a, b) => a.ts - b.ts);

    const modelFilterSet = Array.isArray(models) && models.length > 0 ? new Set(models) : null;
    const isRecentSlice = !dates && !hasExplicitSince && (scope === 'recent' || range === 'recent' || range === '20t');
    const rawSteps = isRecentSlice ? allRangeSteps.slice(-120) : allRangeSteps;
    if (isRecentSlice) {
      rawTools = rawTools.slice(-160);
    }

    const availableModelsMap = new Map();
    for (const st of (isRecentSlice ? allRangeSteps : rawSteps)) {
      availableModelsMap.set(st.model, (availableModelsMap.get(st.model) || 0) + 1);
    }
    const availableModels = [...availableModelsMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([model, count]) => ({ model, count }));

    // In "recent" mode, filter by model BEFORE taking the last slice so selecting a single
    // model shows its own recent window rather than an empty slice of global steps.
    const filteredSteps = modelFilterSet
      ? (isRecentSlice ? allRangeSteps.filter((st) => modelFilterSet.has(st.model)).slice(-120) : rawSteps.filter((st) => modelFilterSet.has(st.model)))
      : rawSteps;

    // 3. Aggregate Speed + Token metrics over filteredSteps
    let totalDecodeMs = 0;
    let totalDecodeTokens = 0;
    let totalTtftMs = 0;
    let totalTtftSteps = 0;
    let totalLlmMs = 0;
    let totalTokens = 0;
    let totalBilledInput = 0;
    let totalCacheRead = 0;
    let totalCacheWrite = 0;
    let totalOutput = 0;
    let totalEstCostCny = 0;
    let totalCacheSavedCny = 0;
    let hasFallbackPrice = false;
    const turnSet = new Set();
    const sessionSet = new Set();

    const byModel = new Map();
    const byDay = new Map();
    const byProject = new Map();

    for (const st of filteredSteps) {
      totalTokens += st.total;
      totalBilledInput += st.billedInput;
      totalCacheRead += st.cacheRead;
      totalCacheWrite += st.cacheWrite;
      totalOutput += st.output;
      totalLlmMs += st.llmMs;
      totalEstCostCny += st.estCostCny || 0;
      totalCacheSavedCny += st.cacheSavedCny || 0;
      if (st.isFallbackPrice) hasFallbackPrice = true;
      if (st.turn > 0) turnSet.add(`${st.sessionId}:${st.turn}`);
      if (st.sessionId) sessionSet.add(st.sessionId);

      if (st.tps !== null && st.decodeMs > 0 && st.output > 0) {
        totalDecodeMs += st.decodeMs;
        totalDecodeTokens += st.output;
      }
      if (st.ttftMs !== null) {
        totalTtftMs += st.ttftMs;
        totalTtftSteps += 1;
      }

      // Per-project (cwd) aggregation
      const projKey = normalizeCwd(st.cwd) || '(unknown)';
      let proj = byProject.get(projKey);
      if (!proj) {
        const rawCwd = String(st.cwd || '').trim();
        const parts = rawCwd.replace(/[/\\]+$/, '').split(/[/\\]/).filter(Boolean);
        proj = {
          cwd: rawCwd || '(unknown)',
          label: rawCwd === '/' ? '/' : (parts.length ? parts[parts.length - 1] : '(unknown)'),
          sessions: new Set(),
          requests: 0,
          totalTokens: 0,
          billedInput: 0,
          cacheRead: 0,
          outputTokens: 0,
          decodeMs: 0,
          decodeTokens: 0,
          estCostCny: 0,
          cacheSavedCny: 0,
        };
        byProject.set(projKey, proj);
      }
      if (st.sessionId) proj.sessions.add(st.sessionId);
      proj.requests += 1;
      proj.totalTokens += st.total;
      proj.billedInput += st.billedInput;
      proj.cacheRead += st.cacheRead;
      proj.outputTokens += st.output;
      proj.estCostCny += st.estCostCny || 0;
      proj.cacheSavedCny += st.cacheSavedCny || 0;
      if (st.tps !== null && st.decodeMs > 0 && st.output > 0) {
        proj.decodeMs += st.decodeMs;
        proj.decodeTokens += st.output;
      }

      // Per-model aggregation
      let m = byModel.get(st.model);
      if (!m) {
        m = {
          model: st.model,
          provider: st.provider,
          requests: 0,
          decodeMs: 0,
          decodeTokens: 0,
          totalTokens: 0,
          billedInput: 0,
          cacheRead: 0,
          outputTokens: 0,
          estCostCny: 0,
          cacheSavedCny: 0,
        };
        byModel.set(st.model, m);
      }
      m.requests += 1;
      m.totalTokens += st.total;
      m.billedInput += st.billedInput;
      m.cacheRead += st.cacheRead;
      m.outputTokens += st.output;
      m.estCostCny += st.estCostCny || 0;
      m.cacheSavedCny += st.cacheSavedCny || 0;
      if (st.tps !== null && st.decodeMs > 0 && st.output > 0) {
        m.decodeMs += st.decodeMs;
        m.decodeTokens += st.output;
      }

      // Per-day aggregation
      let day = byDay.get(st.day);
      if (!day) {
        day = {
          day: st.day,
          requests: 0,
          decodeMs: 0,
          decodeTokens: 0,
          totalTokens: 0,
          outputTokens: 0,
          models: new Set(),
          byModel: new Map(),
        };
        byDay.set(st.day, day);
      }
      day.requests += 1;
      day.totalTokens += st.total;
      day.outputTokens += st.output;
      day.models.add(st.model);
      // Tokens per model for this day, so the daily chart can be split by model.
      let dayModel = day.byModel.get(st.model);
      if (!dayModel) {
        dayModel = { model: st.model, totalTokens: 0, requests: 0 };
        day.byModel.set(st.model, dayModel);
      }
      dayModel.totalTokens += st.total;
      dayModel.requests += 1;
      if (st.tps !== null && st.decodeMs > 0 && st.output > 0) {
        day.decodeMs += st.decodeMs;
        day.decodeTokens += st.output;
      }
    }

    const totalReqs = filteredSteps.length;
    const modelsBreakdown = [...byModel.values()]
      .sort((a, b) => b.requests - a.requests)
      .map((m) => ({
        model: m.model,
        provider: m.provider,
        requests: m.requests,
        sharePercent: totalReqs > 0 ? round1((m.requests / totalReqs) * 100) : 0,
        avgTps: m.decodeMs > 0 ? round1(m.decodeTokens / (m.decodeMs / 1000)) : null,
        totalTokens: m.totalTokens,
        outputTokens: m.outputTokens,
        cacheHitPercent: m.billedInput > 0 ? Math.round((m.cacheRead / m.billedInput) * 100) : null,
        cacheHitPercentExact: m.billedInput > 0 ? Math.round((m.cacheRead / m.billedInput) * 10000) / 100 : null,
        estCostCny: Math.round((m.estCostCny || 0) * 100) / 100,
        cacheSavedCny: Math.round((m.cacheSavedCny || 0) * 100) / 100,
      }));

    const projectBreakdown = [...byProject.values()]
      .sort((a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests)
      .slice(0, 20)
      .map((p) => ({
        cwd: p.cwd,
        label: p.label,
        sessions: p.sessions.size,
        requests: p.requests,
        totalTokens: p.totalTokens,
        billedInput: p.billedInput,
        cacheRead: p.cacheRead,
        outputTokens: p.outputTokens,
        sharePercent: totalTokens > 0 ? round1((p.totalTokens / totalTokens) * 100) : 0,
        cacheHitPercent: p.billedInput > 0 ? Math.round((p.cacheRead / p.billedInput) * 100) : null,
        avgTps: p.decodeMs > 0 ? round1(p.decodeTokens / (p.decodeMs / 1000)) : null,
        estCostCny: Math.round((p.estCostCny || 0) * 100) / 100,
        cacheSavedCny: Math.round((p.cacheSavedCny || 0) * 100) / 100,
      }));

    // Calendar days for activeMonth (also aggregate scoped steps in activeMonth if range != month!)
    const calendarMap = new Map();
    for (const s of scopedSessions) {
      for (const st of s.steps) {
        if (st.ts < monthStartMs || st.ts >= monthEndMs) continue;
        if (dates && !inRange(st.ts)) continue;
        if (modelFilterSet && !modelFilterSet.has(st.model)) continue;
        let d = calendarMap.get(st.day);
        if (!d) {
          d = { day: st.day, requests: 0, decodeMs: 0, decodeTokens: 0, totalTokens: 0, models: new Set() };
          calendarMap.set(st.day, d);
        }
        d.requests += 1;
        d.totalTokens += st.total;
        d.models.add(st.model);
        if (st.tps !== null && st.decodeMs > 0 && st.output > 0) {
          d.decodeMs += st.decodeMs;
          d.decodeTokens += st.output;
        }
      }
    }

    const calendarDays = [...calendarMap.values()]
      .sort((a, b) => a.day.localeCompare(b.day))
      .map((d) => ({
        day: d.day,
        dayNum: Number(d.day.slice(8, 10)),
        requests: d.requests,
        totalTokens: d.totalTokens,
        avgTps: d.decodeMs > 0 ? round1(d.decodeTokens / (d.decodeMs / 1000)) : null,
        models: [...d.models],
      }));

    const dailySeries = [...byDay.values()]
      .sort((a, b) => a.day.localeCompare(b.day))
      .map((d) => ({
        day: d.day,
        requests: d.requests,
        totalTokens: d.totalTokens,
        outputTokens: d.outputTokens,
        avgTps: d.decodeMs > 0 ? round1(d.decodeTokens / (d.decodeMs / 1000)) : null,
        // Largest contributor first; the sum equals totalTokens.
        byModel: [...d.byModel.values()]
          .sort((a, b) => b.totalTokens - a.totalTokens || a.model.localeCompare(b.model))
          .map((m) => ({ model: m.model, totalTokens: m.totalTokens, requests: m.requests })),
      }));

    const validDailyTps = dailySeries.filter((d) => d.avgTps !== null);
    const maxDailyTps = validDailyTps.length ? Math.max(...validDailyTps.map((d) => d.avgTps)) : null;
    const minDailyTps = validDailyTps.length ? Math.min(...validDailyTps.map((d) => d.avgTps)) : null;
    const latestDailyTps = validDailyTps.length ? validDailyTps[validDailyTps.length - 1].avgTps : null;

    // Build recent per-turn bars (last 10 turns, matching ZCode "最近 10 轮 · 生成速度" bar chart + hover detail!)
    const turnGroups = new Map();
    for (const st of filteredSteps) {
      const tKey = `${st.sessionId || 's'}::${st.turn || st.ts}`;
      let grp = turnGroups.get(tKey);
      if (!grp) {
        grp = {
          key: tKey,
          sessionId: st.sessionId,
          turn: st.turn,
          model: st.model,
          provider: st.provider,
          startTs: st.stepStartTs || st.ts,
          endTs: st.ts,
          segments: 0,
          decodeMs: 0,
          decodeTokens: 0,
          llmMs: 0,
          ttftMs: null,
          peakTps: null,
          billedInput: 0,
          cacheRead: 0,
          outputTokens: 0,
          totalTokens: 0,
          estCostCny: 0,
          isFallbackPrice: false,
        };
        turnGroups.set(tKey, grp);
      }
      grp.model = st.model || grp.model;
      grp.provider = st.provider || grp.provider;
      if ((st.stepStartTs || st.ts) < grp.startTs) grp.startTs = st.stepStartTs || st.ts;
      if (st.ts > grp.endTs) grp.endTs = st.ts;
      grp.segments += 1;
      grp.llmMs += st.llmMs;
      if (grp.ttftMs === null && st.ttftMs !== null) grp.ttftMs = st.ttftMs;
      if (st.tps !== null && st.decodeMs > 0 && st.output > 0) {
        grp.decodeMs += st.decodeMs;
        grp.decodeTokens += st.output;
        if (grp.peakTps === null || st.tps > grp.peakTps) grp.peakTps = st.tps;
      }
      grp.billedInput += st.billedInput;
      grp.cacheRead += st.cacheRead;
      grp.outputTokens += st.output;
      grp.totalTokens += st.total;
      grp.estCostCny += st.estCostCny || 0;
      if (st.isFallbackPrice) grp.isFallbackPrice = true;
    }

    const recentTurns = [...turnGroups.values()]
      .filter((g) => g.decodeMs > 0 && g.decodeTokens > 0)
      .sort((a, b) => a.endTs - b.endTs)
      .slice(-20)
      .map((g) => ({
        key: g.key,
        turn: g.turn,
        model: g.model,
        provider: g.provider,
        startTs: g.startTs,
        endTs: g.endTs,
        segments: g.segments,
        decodeMs: g.decodeMs,
        llmMs: g.llmMs,
        ttftMs: g.ttftMs,
        tps: round1(g.decodeTokens / (g.decodeMs / 1000)),
        peakTps: g.peakTps,
        billedInput: g.billedInput,
        cacheRead: g.cacheRead,
        outputTokens: g.outputTokens,
        totalTokens: g.totalTokens,
        estCostCny: Math.round(g.estCostCny * 100) / 100,
        isFallbackPrice: g.isFallbackPrice,
      }));

    const turnTpsVals = recentTurns.map((t) => t.tps);
    const peakTurnTps = turnTpsVals.length ? Math.max(...turnTpsVals) : null;
    const minTurnTps = turnTpsVals.length ? Math.min(...turnTpsVals) : null;
    const latestTurnTps = turnTpsVals.length ? turnTpsVals[turnTpsVals.length - 1] : null;
    const spanStartTs = recentTurns.length ? recentTurns[0].startTs : null;
    const spanEndTs = recentTurns.length ? recentTurns[recentTurns.length - 1].endTs : null;

    const recentSteps = filteredSteps
      .filter((st) => st.tps !== null)
      .slice(-24)
      .map((st) => ({
        ts: st.ts,
        startTs: st.stepStartTs || st.ts,
        model: st.model,
        tps: st.tps,
        ttftMs: st.ttftMs,
        decodeMs: st.decodeMs,
        billedInput: st.billedInput,
        outputTokens: st.output,
        totalTokens: st.total,
        estCostCny: Math.round((st.estCostCny || 0) * 100) / 100,
        isFallbackPrice: Boolean(st.isFallbackPrice),
      }));

    // 4. Tool breakdown
    let totalToolMs = 0;
    let totalToolErrors = 0;
    const byTool = new Map();
    for (const tl of rawTools) {
      totalToolMs += tl.durationMs;
      if (tl.isError) totalToolErrors += 1;
      let tItem = byTool.get(tl.name);
      if (!tItem) {
        tItem = { name: tl.name, calls: 0, errors: 0, totalMs: 0 };
        byTool.set(tl.name, tItem);
      }
      tItem.calls += 1;
      if (tl.isError) tItem.errors += 1;
      tItem.totalMs += tl.durationMs;
    }

    const toolBreakdown = [...byTool.values()]
      .sort((a, b) => b.calls - a.calls)
      .slice(0, 20)
      .map((x) => ({
        name: x.name,
        calls: x.calls,
        errors: x.errors,
        totalMs: x.totalMs,
        avgMs: x.calls > 0 ? Math.round(x.totalMs / x.calls) : 0,
        sharePercent: rawTools.length > 0 ? round1((x.calls / rawTools.length) * 100) : 0,
      }));

    return {
      scope,
      range,
      appliedDates: dates ? range : undefined,
      month: activeMonth,
      todayKey,
      availableModels,
      summary: {
        avgTps: totalDecodeMs > 0 ? round1(totalDecodeTokens / (totalDecodeMs / 1000)) : null,
        maxDailyTps,
        minDailyTps,
        latestDailyTps,
        peakTurnTps,
        minTurnTps,
        latestTurnTps,
        spanStartTs,
        spanEndTs,
        avgTtftMs: totalTtftSteps > 0 ? Math.round(totalTtftMs / totalTtftSteps) : null,
        totalTokens,
        billedInput: totalBilledInput,
        cacheRead: totalCacheRead,
        cacheWrite: totalCacheWrite,
        outputTokens: totalOutput,
        cacheHitPercent: totalBilledInput > 0 ? Math.round((totalCacheRead / totalBilledInput) * 100) : null,
        cacheHitPercentExact: totalBilledInput > 0 ? Math.round((totalCacheRead / totalBilledInput) * 10000) / 100 : null,
        estCostCny: Math.round(totalEstCostCny * 100) / 100,
        cacheSavedCny: Math.round(totalCacheSavedCny * 100) / 100,
        hasFallbackPrice,
        turns: turnSet.size,
        requests: totalReqs,
        sessions: sessionSet.size,
        llmMs: totalLlmMs,
        toolCalls: rawTools.length,
        toolErrors: totalToolErrors,
        toolMs: totalToolMs,
      },
      modelsBreakdown,
      projectBreakdown,
      calendarDays,
      dailySeries,
      recentTurns,
      recentSteps,
      toolBreakdown,
      updatedAt: now,
    };
  }
}
