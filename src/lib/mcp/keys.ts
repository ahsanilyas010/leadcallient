import { createHash, randomBytes } from "node:crypto";

// LeadCallient API keys (migration 126). Only the SHA-256 hash is stored;
// the plaintext is shown once, when a manager creates the key.
export const API_KEY_PREFIX = "lck_";

// The roles that may create, list and revoke keys. A key reads the whole
// company's data, so only full managers hold one (not data_manager).
export const API_KEY_ROLES = ["super_admin", "ops_manager"] as const;

export function generateApiKey(): { key: string; hash: string; prefix: string } {
  const key = API_KEY_PREFIX + randomBytes(32).toString("base64url");
  return { key, hash: hashApiKey(key), prefix: key.slice(0, 12) };
}

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

// Pulls a key out of an Authorization header. Only "Bearer lck_..." counts;
// anything else is treated as no key at all.
export function bearerKey(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  if (!m) return null;
  const key = m[1];
  if (!key.startsWith(API_KEY_PREFIX)) return null;
  // 32 random bytes in base64url is 43 characters.
  if (key.length !== API_KEY_PREFIX.length + 43) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(key.slice(API_KEY_PREFIX.length))) return null;
  return key;
}
