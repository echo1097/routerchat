import { describe, expect, it } from "vitest";

import { cacheLabel, getCacheInfo } from "../../frontend/src/modelFormatting.js";

const requestTime = "2026-12-19T12:00:00.000Z";
const requestMs = Date.parse(requestTime);

describe("cacheLabel", () => {
  it("shows cached tokens and minutes left", () => {
    const cache = getCacheInfo({ cached_tokens: 42000, created_at: requestTime }, 60);

    expect(cacheLabel(cache, requestMs + 23 * 60_000)).toBe("42k cached · 37m left");
  });

  it("says expired once the cache time has passed", () => {
    const cache = getCacheInfo({ cached_tokens: 42000, created_at: requestTime }, 5);

    expect(cacheLabel(cache, requestMs + 6 * 60_000)).toBe("42k cached · expired");
  });

  it("says the cache was not used when nothing was read from it", () => {
    const cache = getCacheInfo({ cached_tokens: 0, created_at: requestTime }, 60);

    expect(cacheLabel(cache, requestMs)).toBe("Cache not used");
  });

  it("hides the row when caching is turned off", () => {
    expect(getCacheInfo({ cached_tokens: 42000, created_at: requestTime }, 0)).toBeNull();
  });
});
