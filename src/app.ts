import { version } from "../package.json";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { serveStatic } from "hono/bun";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { attachApiErrorHandler, jsonBody, registerApiRoutes } from "./api";
import { signSession, timingSafeMatch, verifySession } from "./auth";
import type { DB } from "./db";
import { confirmThresholdMinor, postGuarded } from "./guard";
import { handleMcp } from "./mcp";
import { bumpSessionEpoch, getSessionEpoch } from "./queries";

export function createApp(db: DB, options: { authToken?: string; enableMcp?: boolean } = {}) {
  const thresholdMinor = confirmThresholdMinor();
  const enableMcp = options.enableMcp ?? true;
  const app = new Hono();
  const authToken = options.authToken?.trim() || undefined;
  const loginFailures = new Map<string, number[]>();
  const LOGIN_WINDOW_MS = 60_000;
  const LOGIN_MAX_FAILURES = 10;
  const clientKey = (c: Context) =>
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
    c.req.header("x-real-ip")?.trim() ||
    "local";
  const isHttps = (c: Context) =>
    c.req.header("x-forwarded-proto") === "https" || c.req.url.startsWith("https://");
  const isAuthorized = (c: Context) => {
    if (!authToken) return true;
    const authHeader = c.req.header("Authorization");
    if (authHeader?.startsWith("Bearer ")) {
      return timingSafeMatch(authHeader.slice(7).trim(), authToken);
    }
    return verifySession(getCookie(c, "topaz_session"), authToken, getSessionEpoch(db));
  };

  attachApiErrorHandler(app);

  app.get("/healthz", c => c.json({ ok: true, version }));
  app.get("/api/auth/status", c => c.json({ authEnabled: Boolean(authToken), authenticated: isAuthorized(c) }));
  app.post("/api/auth/login", async c => {
    if (!authToken) return c.json({ ok: true });
    const key = clientKey(c);
    const now = Date.now();
    const recent = (loginFailures.get(key) ?? []).filter(ts => now - ts < LOGIN_WINDOW_MS);
    if (recent.length >= LOGIN_MAX_FAILURES) {
      c.header("Retry-After", String(Math.ceil((LOGIN_WINDOW_MS - (now - recent[0])) / 1000)));
      return c.json({ error: "Too many failed login attempts. Try again later." }, 429);
    }
    const { token } = z.strictObject({ token: z.string().min(1) }).parse(await jsonBody(c));
    if (!timingSafeMatch(token, authToken)) {
      recent.push(now);
      loginFailures.set(key, recent);
      return c.json({ error: "Invalid access token" }, 401);
    }
    loginFailures.delete(key);
    setCookie(c, "topaz_session", signSession(authToken, getSessionEpoch(db)), {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      maxAge: 30 * 24 * 3600,
      secure: isHttps(c),
    });
    return c.json({ ok: true });
  });
  app.post("/api/auth/logout", c => {
    if (authToken && isAuthorized(c)) bumpSessionEpoch(db);
    deleteCookie(c, "topaz_session", { path: "/" });
    return c.json({ ok: true });
  });
  app.use("/api/*", async (c, next) => {
    if (c.req.path.startsWith("/api/auth/") || isAuthorized(c)) return next();
    return c.json({ error: "Authentication required" }, 401);
  });
  app.use("/mcp", async (c, next) => {
    if (!enableMcp) return c.json({ error: "MCP endpoint is disabled" }, 404);
    if (isAuthorized(c)) return next();
    return c.json({ error: "Authentication required" }, 401);
  });

  app.post("/api/intents/guarded", async c => {
    const outcome = await postGuarded(db, await jsonBody(c), thresholdMinor);
    return c.json(outcome, outcome.posted ? 201 : 200);
  });

  registerApiRoutes(app, db);

  app.all("/mcp", c => enableMcp ? handleMcp(db, c.req.raw, thresholdMinor) : c.json({ error: "MCP endpoint is disabled" }, 404));
  app.all("/api/*", c => c.json({ error: "API route not found" }, 404));
  app.all("/mcp/*", c => c.notFound());

  const root = resolve(import.meta.dir, "../web/dist");
  const indexHtml = resolve(root, "index.html");
  app.get(
    "*",
    serveStatic({
      root,
      onFound: (_path, c) => {
        if (c.req.path.startsWith("/assets/")) c.header("Cache-Control", "public, max-age=31536000, immutable");
      },
    }),
    (c, next) => (/\.[^/]+$/.test(c.req.path) ? c.notFound() : next()),
    (c, next) => (existsSync(indexHtml) ? next() : c.text("Web UI not built. Run `bun run build` and restart Topaz.", 503)),
    serveStatic({ root, path: "index.html" }),
  );
  return app;
}
