export function stripClaude(name) {
  return String(name || "").replace(/^(Anthropic:\s*)?Claude\s+/i, "$1");
}

function modelName(models, id) {
  return models.find((model) => model.id === id)?.name || id || "No model";
}

export function promptModelName(models, id) {
  return stripClaude(
    modelName(models, id)
      .replace(/^[^:]+:\s*/, "")
      .replace(/^[^/]+\//, ""),
  );
}

export function modelDisplayName(model) {
  const name = String(model.name || model.id || "");
  return stripClaude(name.includes(": ") ? name.slice(name.indexOf(": ") + 2) : name);
}

export function modelMaker(model) {
  const name = String(model.name || "");
  if (name.includes(": ")) return name.slice(0, name.indexOf(": "));
  return String(model.id || "").split("/")[0];
}

export function toFiniteNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function formatTokens(tokens) {
  if (!Number.isFinite(tokens)) return "Unavailable";
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}k`;
  }
  return `${tokens}`;
}

export function getModelContextLimit(model) {
  const providerLimit = toFiniteNumber(model?.top_provider?.context_length);
  const modelLimit = toFiniteNumber(model?.context_length);
  return providerLimit > 0 ? providerLimit : modelLimit > 0 ? modelLimit : null;
}

export function getContextWindowInfo(contextTokens, contextLimit) {
  if (!Number.isFinite(contextTokens) || !Number.isFinite(contextLimit) || contextLimit <= 0) {
    return null;
  }
  const percentFull = (contextTokens / contextLimit) * 100;
  const remainingTokens = Math.max(contextLimit - contextTokens, 0);

  return {
    contextTokens,
    contextLimit,
    remainingTokens,
    percentFull,
    displayPercent: `${Math.round(percentFull)}% full`,
    displayUsage: `${formatTokens(contextTokens)} / ${formatTokens(contextLimit)} tokens used`,
  };
}

export function withUsageTime(usage) {
  if (!usage) return null;
  return { ...usage, created_at: usage.created_at ?? new Date().toISOString() };
}

export function getCacheInfo(usage, cacheMinutes) {
  if (!usage || !cacheMinutes) return null;

  const cachedTokens = toFiniteNumber(usage.cached_tokens) ?? 0;
  const requestTime = Date.parse(usage.created_at);
  const expiresAt = Number.isFinite(requestTime) ? requestTime + cacheMinutes * 60_000 : null;

  return { cachedTokens, expiresAt };
}

export function cacheLabel(cache, now) {
  if (!cache.cachedTokens) return "Cache not used";

  const cachedText = `${formatTokens(cache.cachedTokens)} cached`;
  if (cache.expiresAt === null) return cachedText;

  const minutesLeft = Math.ceil((cache.expiresAt - now) / 60_000);
  return minutesLeft > 0 ? `${cachedText} · ${minutesLeft}m left` : `${cachedText} · expired`;
}

export function priceLabel(model) {
  const prompt = Number(model.pricing?.prompt || 0) * 1000000;
  const completion = Number(model.pricing?.completion || 0) * 1000000;
  if ((!prompt && !completion) || prompt < 0 || completion < 0) return "";
  return `$${prompt.toFixed(prompt >= 1 ? 0 : 2)} / $${completion.toFixed(
    completion >= 1 ? 0 : 2,
  )}`;
}

export function cachedPriceLabel(model) {
  const cacheRead = Number((Number(model.pricing?.input_cache_read) * 1000000).toPrecision(12));
  if (!Number.isFinite(cacheRead) || cacheRead <= 0) return "";
  if (cacheRead >= 0.1) return `$${cacheRead.toFixed(2).replace(/\.00$/, "")}`;
  return `$${Number(cacheRead.toPrecision(2))}`;
}

export function isBatchModel(model) {
  return String(model.id || "").endsWith(":batch");
}

export function isFreeModel(model) {
  if (String(model.id || "").endsWith(":free")) return true;
  if (model.pricing?.prompt == null && model.pricing?.completion == null) return false;
  const prompt = Number(model.pricing?.prompt || 0);
  const completion = Number(model.pricing?.completion || 0);
  return prompt === 0 && completion === 0;
}
