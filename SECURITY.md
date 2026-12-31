# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in Topaz, please report it privately rather than opening a public issue:

- Use GitHub's **Security Advisories** ("Report a vulnerability") in this repository, or contact the maintainer directly.
- Include reproduction steps, affected version/mode (Server, CLI, MCP, or Android), and potential impact.

We will acknowledge reports promptly and work on a fix before public disclosure.

## Security Architecture & Boundaries

Topaz is designed as a single-user, self-hosted personal finance application:

1. **Authentication & Sessions**
   - Authentication is enabled by default (`TOPAZ_AUTH_TOKEN`, or an auto-generated random token persisted to `<db>.auth-token` with `0600` permissions).
   - Web UI logins issue `HttpOnly`, `SameSite=Lax` HMAC-signed session cookies (`topaz_session`) and apply brute-force rate limiting on `/api/auth/login`.
   - Never set `TOPAZ_DISABLE_AUTH=true` unless Topaz is strictly behind an external authenticating gateway (e.g., Cloudflare Zero Trust) or isolated to localhost.

2. **Database & File Permissions**
   - SQLite database files and auto-generated token files are created with `0600` permissions.
   - All writes validate inputs strictly via Zod schemas and integer minor-unit invariants inside atomic SQLite transactions.

3. **MCP Write Guardrails**
   - `/mcp` requires bearer authentication and enforces origin/TLS checks (`Host` / `X-Forwarded-Proto`).
   - Structural intents (`OPENING`, `ASSET_DISPOSE`, `INVEST_REVALUE`) and high-value or custom-FX writes require a dry-run preview and a bound, single-use, 5-minute confirmation token.
   - Set `TOPAZ_ENABLE_MCP=false` if you do not use AI agent integration.

4. **Offline-First Mobile & E2EE WebDAV Sync**
   - The Android client runs the full SQLite engine locally inside the WebView (sql.js WASM) with data stored in private app storage.
   - Optional WebDAV sync encrypts ledger snapshots client-side with **AES-256-GCM** using keys derived via **PBKDF2-SHA256 (210,000 iterations)** before upload. Your sync passphrase never leaves the device.
   - Official release APKs are signed with a pinned release keystore; tagged CI releases abort if signing credentials are missing.
