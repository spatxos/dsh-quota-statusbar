/**
 * Direct-connect official USD -> CNY exchange rate fetcher (no proxy required).
 *
 * Source priority:
 *  1. CFETS (China Foreign Exchange Trade System / PBoC official central parity, direct in CN)
 *  2. Sina Finance onshore USD/CNY spot feed (direct in CN, no proxy)
 *  3. Open ER-API (global CDN fallback)
 *  4. Frankfurter (European Central Bank official reference rate fallback)
 *
 * Cached for 24 hours in memory; callers can pass `fresh: true` to force a refresh.
 */

const CACHE_TTL_MS = 24 * 3600_000;
const PER_SOURCE_TIMEOUT_MS = 6_000;

function validUsdCny(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 1 || n >= 30) return null;
  return Math.round(n * 10000) / 10000;
}

export function parseCfetsUsdCny(payload) {
  const records = Array.isArray(payload?.records) ? payload.records : [];
  const hit = records.find((r) => String(r?.vrtEName || '').trim().toUpperCase() === 'USD/CNY');
  if (!hit) return null;
  const rate = validUsdCny(hit.price);
  if (rate == null) return null;
  const dateRaw = String(hit.sDate || payload?.data?.lastDate || '').trim();
  const date = dateRaw.slice(0, 10);
  return { rate, date, source: 'CFETS', sourceLabel: '中国外汇交易中心 (CFETS)' };
}

export function parseSinaUsdCny(text) {
  const match = /"([^"]+)"/.exec(String(text || ''));
  if (!match) return null;
  const parts = match[1].split(',').map((s) => s.trim());
  let rate = null;
  let date = '';
  for (const tok of parts) {
    if (!date && /^\d{4}-\d{2}-\d{2}$/.test(tok)) date = tok;
    if (rate == null && /^\d+(?:\.\d+)?$/.test(tok)) {
      const parsed = validUsdCny(tok);
      if (parsed != null) rate = parsed;
    }
  }
  if (rate == null) return null;
  return { rate, date, source: 'SinaFX', sourceLabel: '新浪外汇在岸汇率' };
}

export function parseOpenErUsdCny(payload) {
  const rate = validUsdCny(payload?.rates?.CNY);
  if (rate == null) return null;
  const rawDate = String(payload?.time_last_update_utc || '').trim();
  let date = '';
  if (rawDate) {
    const parsed = Date.parse(rawDate);
    if (Number.isFinite(parsed)) {
      date = new Date(parsed).toISOString().slice(0, 10);
    }
  }
  return { rate, date, source: 'OpenER', sourceLabel: 'Open ER-API' };
}

export function parseFrankfurterUsdCny(payload) {
  const rate = validUsdCny(payload?.rates?.CNY);
  if (rate == null) return null;
  const date = String(payload?.date || '').trim().slice(0, 10);
  return { rate, date, source: 'ECB', sourceLabel: 'European Central Bank (Frankfurter)' };
}

const SOURCES = [
  {
    id: 'cfets',
    mode: 'json',
    url: () => `https://www.chinamoney.com.cn/r/cms/www/chinamoney/data/fx/ccpr.json?t=${Date.now()}`,
    headers: {
      accept: 'application/json, text/plain, */*',
      referer: 'https://www.chinamoney.com.cn/chinese/bkccpr/',
      'user-agent': 'Mozilla/5.0 (compatible; dsh-quota-statusbar)',
    },
    parse: parseCfetsUsdCny,
  },
  {
    id: 'sina',
    mode: 'text',
    url: () => `https://hq.sinajs.cn/list=fx_susdcny&_=${Date.now()}`,
    headers: {
      referer: 'https://finance.sina.com.cn/',
      'user-agent': 'Mozilla/5.0 (compatible; dsh-quota-statusbar)',
    },
    parse: parseSinaUsdCny,
  },
  {
    id: 'ecb',
    mode: 'json',
    url: () => 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=CNY',
    headers: { accept: 'application/json' },
    parse: parseFrankfurterUsdCny,
  },
  {
    id: 'open-er',
    mode: 'json',
    url: () => 'https://open.er-api.com/v6/latest/USD',
    headers: { accept: 'application/json' },
    parse: parseOpenErUsdCny,
  },
];

export class FxRateService {
  constructor({ fetchImpl = globalThis.fetch, now = () => Date.now(), ttlMs = CACHE_TTL_MS } = {}) {
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.ttlMs = ttlMs;
    this.cached = null;
  }

  async getUsdCny({ fresh = false } = {}) {
    const now = this.now();
    if (!fresh && this.cached && now - this.cached.fetchedAt < this.ttlMs) {
      return { ...this.cached, cached: true };
    }
    if (typeof this.fetchImpl !== 'function') {
      throw Object.assign(new Error('Fetch API is unavailable'), { statusCode: 503 });
    }

    const errors = [];
    for (const src of SOURCES) {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), PER_SOURCE_TIMEOUT_MS) : null;
      try {
        const res = await this.fetchImpl(src.url(), {
          method: 'GET',
          headers: src.headers,
          signal: controller ? controller.signal : undefined,
        });
        if (!res || !res.ok) {
          errors.push(`${src.id}: HTTP ${res?.status ?? 'err'}`);
          continue;
        }
        const body = src.mode === 'text' ? await res.text() : await res.json();
        const parsed = src.parse(body);
        if (!parsed) {
          errors.push(`${src.id}: invalid payload`);
          continue;
        }
        this.cached = {
          ...parsed,
          fetchedAt: this.now(),
        };
        return { ...this.cached, cached: false };
      } catch (err) {
        errors.push(`${src.id}: ${err?.name === 'AbortError' ? 'timeout' : (err?.message || 'failed')}`);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    if (this.cached) {
      return { ...this.cached, cached: true, stale: true };
    }
    throw Object.assign(new Error(`Failed to fetch USD/CNY rate (${errors.join('; ')})`), { statusCode: 502 });
  }
}
