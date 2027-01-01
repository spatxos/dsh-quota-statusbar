/**
 * Transparent per-model token cost estimator (CNY per 1M tokens).
 *
 * Used strictly for local informational estimates in the Speed Bar Chart hover
 * card and per-turn footer line. Models not explicitly matched fall back to a
 * conservative default rate and are clearly tagged `isFallback: true` ("含兜底估价").
 */

// Approximate public API rates converted to CNY per 1,000,000 tokens
// (USD -> CNY approx 7.25). Keep purely informational and deterministic.
const PRICING_RULES = [
  // Zhipu GLM family
  { match: /glm-?5\.3-?flash|glm-?4\.?5?-?flash/i, input: 0.5, cacheRead: 0.1, cacheWrite: 0.5, output: 1.5 },
  { match: /glm-?5\.4/i, input: 5.0, cacheRead: 1.0, cacheWrite: 5.0, output: 20.0 },
  { match: /glm-?5(\.3)?/i, input: 4.0, cacheRead: 0.8, cacheWrite: 4.0, output: 16.0 },
  { match: /glm-?4/i, input: 3.0, cacheRead: 0.6, cacheWrite: 3.0, output: 12.0 },
  // DeepSeek family
  { match: /deepseek-?flash/i, input: 1.0, cacheRead: 0.1, cacheWrite: 1.0, output: 3.0 },
  { match: /deepseek-?(reasoner|r1)/i, input: 4.0, cacheRead: 1.0, cacheWrite: 4.0, output: 16.0 },
  { match: /deepseek/i, input: 2.0, cacheRead: 0.2, cacheWrite: 2.0, output: 8.0 },
  // Anthropic Claude family
  { match: /claude.*opus/i, input: 108.0, cacheRead: 10.8, cacheWrite: 135.0, output: 540.0 },
  { match: /claude.*haiku/i, input: 5.8, cacheRead: 0.58, cacheWrite: 7.25, output: 29.0 },
  { match: /claude/i, input: 21.75, cacheRead: 2.18, cacheWrite: 27.2, output: 108.75 },
  // OpenAI / Codex family
  { match: /gpt-?5.*mini|o4-?mini|o3-?mini|gpt-?4o-?mini/i, input: 1.8, cacheRead: 0.45, cacheWrite: 1.8, output: 7.2 },
  { match: /gpt-?5|codex|o3|o1/i, input: 14.5, cacheRead: 3.6, cacheWrite: 14.5, output: 72.5 },
  { match: /gpt-?4/i, input: 18.0, cacheRead: 9.0, cacheWrite: 18.0, output: 72.5 },
  // Google Gemini family
  { match: /gemini.*flash/i, input: 1.1, cacheRead: 0.27, cacheWrite: 1.1, output: 4.4 },
  { match: /gemini/i, input: 9.0, cacheRead: 2.25, cacheWrite: 9.0, output: 72.5 },
  // Kimi / MiniMax / Qwen / Grok
  { match: /kimi|moonshot/i, input: 4.0, cacheRead: 1.0, cacheWrite: 4.0, output: 16.0 },
  { match: /minimax/i, input: 2.0, cacheRead: 0.4, cacheWrite: 2.0, output: 8.0 },
  { match: /qwen/i, input: 2.0, cacheRead: 0.4, cacheWrite: 2.0, output: 8.0 },
  { match: /grok/i, input: 21.75, cacheRead: 5.4, cacheWrite: 21.75, output: 108.75 },
];

const FALLBACK_RATE = Object.freeze({
  input: 3.0,
  cacheRead: 0.3,
  cacheWrite: 3.0,
  output: 12.0,
  isFallback: true,
});

export function lookupModelPricing(modelId) {
  const s = String(modelId || '').trim();
  if (s) {
    for (const rule of PRICING_RULES) {
      if (rule.match.test(s)) {
        return {
          input: rule.input,
          cacheRead: rule.cacheRead,
          cacheWrite: rule.cacheWrite,
          output: rule.output,
          isFallback: false,
        };
      }
    }
  }
  return FALLBACK_RATE;
}

function safePositiveTokens(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Estimate how much Prompt Cache saved in CNY compared to uncached input tokens.
 * @returns {number}
 */
export function estimateCacheSavingsCny({ model = '', cacheRead = 0 } = {}) {
  const tokens = safePositiveTokens(cacheRead);
  if (tokens <= 0) return 0;
  const rate = lookupModelPricing(model);
  const diff = Math.max(0, rate.input - rate.cacheRead);
  const saved = (tokens * diff) / 1_000_000;
  return Number.isFinite(saved) ? Math.round(saved * 1000) / 1000 : 0;
}

/**
 * Estimate cost in CNY for one step or aggregated turn.
 * @returns {{ costCny: number, cacheSavedCny: number, isFallback: boolean }}
 */
export function estimateUsageCostCny({ model = '', uncachedInput = 0, cacheRead = 0, cacheWrite = 0, output = 0 } = {}) {
  const rate = lookupModelPricing(model);
  const cRead = safePositiveTokens(cacheRead);
  const cny = (
    (safePositiveTokens(uncachedInput) * rate.input)
    + (cRead * rate.cacheRead)
    + (safePositiveTokens(cacheWrite) * rate.cacheWrite)
    + (safePositiveTokens(output) * rate.output)
  ) / 1_000_000;
  const savedCny = (cRead * Math.max(0, rate.input - rate.cacheRead)) / 1_000_000;
  return {
    costCny: Number.isFinite(cny) ? Math.round(cny * 1000) / 1000 : 0,
    cacheSavedCny: Number.isFinite(savedCny) ? Math.round(savedCny * 1000) / 1000 : 0,
    isFallback: rate.isFallback,
  };
}
