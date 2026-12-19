/**
 * Rule-driven automatic reset-card redemption engine & persisted audit log.
 *
 * Security & safety invariants:
 *  - Disabled by default (`enabled: false`) and requires explicit secondary
 *    confirmation (`confirmedAt > 0`) set only via the UI settings route.
 *  - Never exposed to Agent tools.
 *  - Only triggers on fresh, healthy (`status === 'ok'`) non-stale snapshots
 *    where the adapter implements `redeemResetCard` and `resetCards.canRedeem`
 *    is true.
 *  - Supports threshold down to `0.1%` remaining quota (step `0.1`).
 *  - Enforces cooldown, daily cap, min-minutes-before-natural-reset guard,
 *    per-window-cycle deduplication, and single-flight concurrency locking so
 *    two concurrent refreshes can never burn two cards.
 *  - Persists the latest 100 audit records atomically to JSON.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';

export const AUTO_REDEEM_HISTORY_FILE = 'auto-redeem-history.json';
const MAX_HISTORY_ENTRIES = 100;
export const MAX_FAILURES_PER_WINDOW = 2;
export const MAX_FAILURES_PER_DAY = 5;

/**
 * Failure codes after which it is unknown whether the provider already consumed the card
 * (timeout, connection reset, 5xx, our own abort). Such a retry must reuse the previous
 * idempotency key so the server can recognise it; every other failure is an explicit
 * rejection and the next attempt starts with a fresh key.
 */
export const UNCERTAIN_REDEEM_CODES = new Set(['network_error', 'caller_aborted']);

export function isUncertainRedeemFailure(err) {
  return Boolean(err) && typeof err === 'object' && UNCERTAIN_REDEEM_CODES.has(String(err.quotaCode || ''));
}

function pad2(n) { return n < 10 ? `0${n}` : String(n); }

export function dayKeyLocal(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function makeAutoRequestId(adapterId, winId, cardId, nowMs) {
  const rand = crypto.randomBytes(6).toString('hex');
  return `auto-${adapterId}-${winId}-${nowMs.toString(36)}-${rand}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
}

/**
 * Pick the best matching redeemable reset card for a triggered window.
 * Prefers the card expiring soonest so nothing is wasted.
 */
export function selectAutoRedeemCard(resetCards, windowId) {
  if (!resetCards || !resetCards.canRedeem || !Array.isArray(resetCards.cards)) return null;
  const usable = resetCards.cards
    .filter((c) => c && c.available && (c.recordId || c.id))
    .slice()
    .sort((a, b) => (Number(a.expireAt || a.expiresAt || Infinity) - Number(b.expireAt || b.expiresAt || Infinity)));
  if (usable.length === 0) return null;

  const matchesWindow = (card) => {
    const kind = String(card.kind || '').toLowerCase();
    const rt = String(card.resetType || '').toUpperCase();
    if (windowId === 'fiveHour') {
      return kind === 'fivehour' || rt === 'FIVE_HOUR' || rt === 'FULL';
    }
    if (windowId === 'weekly') {
      return kind === 'weekly' || rt === 'WEEK' || rt === 'FULL';
    }
    return true;
  };
  return usable.find(matchesWindow) || null;
}

/**
 * Pure rule evaluation. Returns `{ shouldRedeem: true, window, card, windowKey }`
 * or `{ shouldRedeem: false, reason }`.
 */
export function evaluateAutoRedeemRule({
  rule,
  adapterId,
  adapterSupportsRedeem,
  snapshot,
  nowMs,
  history = [],
  attemptedWindowKeys = new Set(),
  lastKnownAttemptByWindow = new Map(),
}) {
  if (!rule || rule.enabled !== true) return { shouldRedeem: false, reason: 'disabled' };
  if (!(Number(rule.confirmedAt) > 0)) return { shouldRedeem: false, reason: 'unconfirmed' };
  if (!adapterSupportsRedeem) return { shouldRedeem: false, reason: 'unsupported' };
  if (!snapshot || snapshot.status !== 'ok' || snapshot.stale || snapshot.cached) {
    return { shouldRedeem: false, reason: 'not_fresh_ok' };
  }
  if (Array.isArray(rule.adapterIds) && rule.adapterIds.length > 0 && !rule.adapterIds.includes(adapterId)) {
    return { shouldRedeem: false, reason: 'adapter_excluded' };
  }
  if (!snapshot.resetCards || !snapshot.resetCards.canRedeem) {
    return { shouldRedeem: false, reason: 'no_redeemable_card' };
  }
  if (!Array.isArray(snapshot.windows) || snapshot.windows.length === 0) {
    return { shouldRedeem: false, reason: 'no_windows' };
  }

  const threshold = Number(rule.thresholdRemainingPct);
  if (!Number.isFinite(threshold) || threshold < 0.1 || threshold > 99.9) {
    return { shouldRedeem: false, reason: 'invalid_threshold' };
  }

  const today = dayKeyLocal(nowMs);
  let todaySuccessCount = 0;
  let todayFailureCount = 0;
  let lastSuccessAt = 0;
  const failuresByWindow = new Map();
  const lastFailureByWindow = new Map();
  for (const h of history) {
    if (!h) continue;
    if (h.ok) {
      if (h.day === today) todaySuccessCount += 1;
      if (typeof h.ts === 'number' && h.ts > lastSuccessAt) lastSuccessAt = h.ts;
    } else {
      if (h.day === today) todayFailureCount += 1;
      if (h.windowKey) {
        failuresByWindow.set(h.windowKey, (failuresByWindow.get(h.windowKey) || 0) + 1);
        const prev = lastFailureByWindow.get(h.windowKey) || 0;
        if (typeof h.ts === 'number' && h.ts > prev) lastFailureByWindow.set(h.windowKey, h.ts);
      }
    }
  }

  if (todaySuccessCount >= (rule.maxPerDay || 3)) {
    return { shouldRedeem: false, reason: 'daily_cap_reached' };
  }
  if (todayFailureCount >= MAX_FAILURES_PER_DAY) {
    return { shouldRedeem: false, reason: 'daily_failure_limit' };
  }

  const cooldownMs = Math.max(60, Number(rule.cooldownSec) || 300) * 1000;
  if (lastSuccessAt > 0 && nowMs - lastSuccessAt < cooldownMs) {
    return { shouldRedeem: false, reason: 'cooldown' };
  }

  const scope = rule.windowScope === 'weekly' || rule.windowScope === 'both' ? rule.windowScope : 'fiveHour';
  const eligibleIds = scope === 'both' ? ['fiveHour', 'weekly'] : [scope];
  const minResetMs = Math.max(0, Number(rule.minMinutesBeforeReset) || 0) * 60_000;

  let lastReason = 'above_threshold';
  for (const winId of eligibleIds) {
    const win = snapshot.windows.find((w) => w && w.id === winId);
    if (!win) continue;
    const remain = Number(win.remainingPercent);
    if (!Number.isFinite(remain)) continue;
    // Small epsilon guards IEEE-754 float edge cases (e.g. 0.1 <= 0.1)
    if (remain > threshold + 1e-6) {
      lastReason = 'above_threshold';
      continue;
    }
    if (minResetMs > 0 && typeof win.resetsAt === 'number' && win.resetsAt > 0) {
      if (win.resetsAt - nowMs < minResetMs) {
        lastReason = 'near_natural_reset';
        continue;
      }
    }
    const windowKey = `${adapterId}:${win.id}:${win.resetsAt || 'none'}`;
    if (attemptedWindowKeys.has(windowKey)) {
      lastReason = 'already_redeemed_window';
      continue;
    }
    const winFailCount = failuresByWindow.get(windowKey) || 0;
    if (winFailCount >= MAX_FAILURES_PER_WINDOW) {
      lastReason = 'window_failure_limit';
      continue;
    }
    const prevFailureAt = Math.max(
      lastKnownAttemptByWindow.get(windowKey) || 0,
      lastFailureByWindow.get(windowKey) || 0,
    );
    const backoffMs = Math.max(60_000, cooldownMs) * Math.pow(2, Math.max(0, winFailCount - 1));
    if (prevFailureAt > 0 && nowMs - prevFailureAt < backoffMs) {
      lastReason = 'window_retry_backoff';
      continue;
    }
    const card = selectAutoRedeemCard(snapshot.resetCards, win.id);
    if (!card) {
      lastReason = 'no_matching_card';
      continue;
    }
    return { shouldRedeem: true, window: win, card, windowKey };
  }

  return { shouldRedeem: false, reason: lastReason };
}

export class AutoRedeemHistoryStore {
  constructor({ filePath, now = () => Date.now(), logger } = {}) {
    this.filePath = filePath;
    this.now = now;
    this.logger = logger;
    this.entries = this.loadSync();
    this.writeChain = Promise.resolve();
    this.attemptedWindowKeys = new Set();
    this.failedWindowAt = new Map();
    for (const e of this.entries) {
      if (e && e.ok && e.windowKey) this.attemptedWindowKeys.add(e.windowKey);
    }
  }

  loadSync() {
    if (!this.filePath) return [];
    try {
      if (!fsSync.existsSync(this.filePath)) return [];
      const raw = JSON.parse(fsSync.readFileSync(this.filePath, 'utf8'));
      if (!Array.isArray(raw)) return [];
      return raw.filter((x) => x && typeof x === 'object').slice(0, MAX_HISTORY_ENTRIES);
    } catch {
      return [];
    }
  }

  list() {
    return this.entries.slice();
  }

  /** The newest record of one window cycle, or null. Entries are stored newest first. */
  lastAttemptFor(windowKey) {
    const key = String(windowKey || '');
    if (!key) return null;
    return this.entries.find((e) => e && e.windowKey === key) || null;
  }

  async record(entry) {
    const clean = {
      id: String(entry.id || crypto.randomBytes(6).toString('hex')),
      ts: Number(entry.ts) || this.now(),
      day: entry.day || dayKeyLocal(entry.ts || this.now()),
      adapterId: String(entry.adapterId || ''),
      adapterName: String(entry.adapterName || entry.adapterId || ''),
      windowId: String(entry.windowId || ''),
      windowLabel: String(entry.windowLabel || entry.windowId || ''),
      windowKey: String(entry.windowKey || ''),
      remainingPercent: Number.isFinite(Number(entry.remainingPercent)) ? Number(entry.remainingPercent) : null,
      usedPercent: Number.isFinite(Number(entry.usedPercent)) ? Number(entry.usedPercent) : null,
      thresholdRemainingPct: Number.isFinite(Number(entry.thresholdRemainingPct)) ? Number(entry.thresholdRemainingPct) : null,
      cardId: String(entry.cardId || ''),
      resetType: String(entry.resetType || ''),
      requestId: String(entry.requestId || ''),
      ok: Boolean(entry.ok),
      uncertain: !entry.ok && entry.uncertain === true,
      message: String(entry.message || '').slice(0, 200),
    };
    if (clean.ok && clean.windowKey) {
      this.attemptedWindowKeys.add(clean.windowKey);
      this.failedWindowAt.delete(clean.windowKey);
    } else if (!clean.ok && clean.windowKey) {
      this.failedWindowAt.set(clean.windowKey, clean.ts);
    }
    this.entries = [clean, ...this.entries].slice(0, MAX_HISTORY_ENTRIES);
    await this.persist(this.entries);
    return clean;
  }

  async clear() {
    this.entries = [];
    await this.persist(this.entries);
    return { removed: true };
  }

  async persist(snapshot) {
    if (!this.filePath) return;
    const task = this.writeChain.then(async () => {
      const dir = path.dirname(this.filePath);
      await fs.mkdir(dir, { recursive: true });
      const tmp = `${this.filePath}.tmp.${process.pid}.${Date.now()}`;
      try {
        await fs.writeFile(tmp, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
        await fs.rename(tmp, this.filePath);
      } catch (err) {
        try { await fs.unlink(tmp); } catch {}
        this.logger?.warn?.('dsh-quota-statusbar: failed persisting auto-redeem history: %s', err?.message || err);
      }
    });
    this.writeChain = task.catch(() => {});
    return task;
  }
}
