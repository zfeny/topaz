import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const SESSION_TTL_MS = 30 * 24 * 3600_000;

export function timingSafeMatch(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function resolveAuthToken(dbPath: string, env: NodeJS.ProcessEnv = process.env): {
  token?: string;
  source: "disabled" | "env" | "file" | "generated";
  tokenFile?: string;
} {
  const disable = env.TOPAZ_DISABLE_AUTH?.trim().toLowerCase();
  if (disable === "true" || disable === "1" || disable === "yes") {
    return { source: "disabled" };
  }
  const explicit = env.TOPAZ_AUTH_TOKEN?.trim() || env.TOPAZ_PASSWORD?.trim();
  if (explicit) {
    return { token: explicit, source: "env" };
  }
  const tokenFile = `${dbPath}.auth-token`;
  if (existsSync(tokenFile)) {
    const existing = readFileSync(tokenFile, "utf8").trim();
    if (existing) return { token: existing, source: "file", tokenFile };
  }
  const generated = randomBytes(24).toString("base64url");
  writeFileSync(tokenFile, `${generated}\n`, { mode: 0o600 });
  chmodSync(tokenFile, 0o600);
  return { token: generated, source: "generated", tokenFile };
}

export function signSession(secret: string, epoch = "1", now = Date.now()): string {
  const exp = String(now + SESSION_TTL_MS);
  const payload = `${epoch}.${exp}`;
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySession(cookieValue: string | undefined, secret: string, expectedEpoch = "1", now = Date.now()): boolean {
  if (!cookieValue) return false;
  const parts = cookieValue.split(".");
  if (parts.length !== 3) return false;
  const [epoch, exp, sig] = parts;
  if (!epoch || epoch !== expectedEpoch) return false;
  if (!/^\d+$/.test(exp) || Number(exp) <= now) return false;
  const expectedSig = createHmac("sha256", secret).update(`${epoch}.${exp}`).digest("base64url");
  return timingSafeMatch(sig, expectedSig);
}
