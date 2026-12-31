import { describe, expect, it } from "vitest";
import { bearerKey, generateApiKey, hashApiKey } from "./keys";

describe("API keys", () => {
  it("generates a prefixed key whose hash is stable", () => {
    const { key, hash, prefix } = generateApiKey();
    expect(key).toMatch(/^lck_[A-Za-z0-9_-]{43}$/);
    expect(prefix).toBe(key.slice(0, 12));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashApiKey(key)).toBe(hash);
    expect(generateApiKey().key).not.toBe(key);
  });

  it("reads only well-formed Bearer keys", () => {
    const { key } = generateApiKey();
    expect(bearerKey(`Bearer ${key}`)).toBe(key);
    expect(bearerKey(`bearer   ${key}  `)).toBe(key);
    expect(bearerKey(key)).toBeNull();
    expect(bearerKey(`Bearer lci_${key.slice(4)}`)).toBeNull();
    expect(bearerKey("Bearer lck_short")).toBeNull();
    expect(bearerKey(`Bearer ${key.slice(0, -1)}!`)).toBeNull();
    expect(bearerKey(null)).toBeNull();
  });
});
