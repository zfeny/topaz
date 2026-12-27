# Topaz

English | [简体中文](README_zh.md)

Topaz is a self-hosted personal double-entry ledger with strict CNY accounting, multi-currency wallets, foreign-currency card settlement, fixed-asset depreciation (Straight-Line & SYD), accrual & cashflow analytics, and print-ready annual/period financial reports.

It runs as a single Bun + Hono + SQLite + React process with built-in authentication, a bilingual (EN / 简体中文) responsive web UI, an HTTP CLI, and a guarded Streamable HTTP MCP server for AI agents.

## Highlights

- **Strict double-entry core**: Every transaction posts balanced integer minor-unit legs in SQLite (WAL mode) with foreign keys and atomic writes.
- **Multi-currency & Global CNY cards**: Track native balances in any ISO-4217 currency, lock dated FX rates on entry, handle estimated foreign card spends with markup, and reconcile actual bank statements (`Settle CNY`).
- **Fixed assets & depreciation**: Track devices and gear as capital expenditure (CapEx) instead of distorting monthly budgets, with automatic monthly Straight-Line or accelerated Sum-of-Years' Digits (SYD) depreciation strictly through completed months, disposal PnL, and interactive value curves.
- **Regular budget vs. one-off expenses**: Separate recurring monthly spending from extraordinary one-off outlays (`excludeFromBudget`) and CapEx while keeping full cashflow and accrual statements exact.
- **Annual & period financial report (`/report`)**: Net worth bridge waterfall, monthly cashflow & net worth pulse, parent/child expense breakdown, comparative balance sheet with liquidity runway, fixed-asset chronicle, one-click Markdown export, and print/PDF styling.
- **Retirement milestones (FIRE) & sinking funds (`/goals`)**: Track Lean / Standard / Coast / custom FIRE milestones from real accrual burn (regular spending + depreciation) and investable FI capital (excluding fixed-asset book value & earmarked reserves), plus consumption sinking funds with audit-ready allocation ledgers, fixed-asset replacement wear watermarks, resale proceeds nudges, and one-click `ASSET_BUY` / `EXPENSE` fulfillment.
- **Categories & accounts**: Manage liquid accounts, non-liquid savings, investments (with native mark-to-market `INVEST_REVALUE`), and parent/child expense & income categories.
- **CLI & MCP ready**: Scriptable HTTP CLI (`bin/topaz`) and Streamable HTTP MCP endpoint (`/mcp`) with dry-run previews and single-use confirmation tokens for high-value or structural writes.

## Screenshots

| Overview & Net Worth | Annual / Period Financial Report |
| --- | --- |
| ![Overview](docs/screenshots/01-overview.png) | ![Financial Report](docs/screenshots/02-report.png) |

| Ledger & Card Settlement | Fixed-Asset Value Curve & Schedule |
| --- | --- |
| ![Ledger](docs/screenshots/03-ledger.png) | ![Fixed Assets Schedule](docs/screenshots/04-fixed-assets-schedule.png) |

| Goals, FIRE Milestones & Sinking Funds | Mobile UI |
| --- | --- |
| ![Goals & FIRE](docs/screenshots/06-goals.png) | <img src="docs/screenshots/05-mobile-overview.png" alt="Mobile Overview" width="360" /> |

## Quick Start

### Option 1: Docker Compose (Recommended)

```sh
git clone https://github.com/zfeny/topaz.git
cd topaz
docker compose up -d
docker compose logs topaz
```

Open `http://127.0.0.1:10412`. On first start, Topaz creates `/data/topaz.sqlite` (`0600`), runs migrations, seeds default accounts once, and prints the generated access token once in the logs (also persisted at `/data/topaz.sqlite.auth-token` with `0600` permissions). To set your own token, uncomment `TOPAZ_AUTH_TOKEN` in `docker-compose.yml`.

### Option 2: Run locally with Bun (1.2+)

On a minimal Debian/Ubuntu server, make sure `git`, `curl`, `unzip`, and `ca-certificates` are installed before installing [Bun](https://bun.sh):

```sh
# Debian/Ubuntu prerequisites (if missing)
sudo apt-get update && sudo apt-get install -y git curl unzip ca-certificates

# Install Bun and add it to PATH
curl -fsSL https://bun.sh/install | bash
export PATH="$HOME/.bun/bin:$PATH"

# Clone, build, and start Topaz
git clone https://github.com/zfeny/topaz.git
cd topaz
bun install --frozen-lockfile
bun run build
bun start
```

Open `http://127.0.0.1:10412`. On first start, Topaz creates `topaz.sqlite` (auto-creating parent directories if `TOPAZ_DB` is nested), seeds default accounts once, and prints the generated access token once in stdout (also saved at `<db>.auth-token` with `0600` permissions). On startup (and every six hours thereafter), Topaz catches up any missing fixed-asset depreciation strictly through the latest completed month.

### Production Notes (Reverse Proxy, Systemd & Upgrades)

- **Reverse proxy**: Topaz runs over plain HTTP (`HOST=127.0.0.1`). When terminating TLS in Nginx/Caddy/Cloudflare Tunnel, forward `Host` and `X-Forwarded-Proto: https` (used for `/mcp` origin verification and `Secure` cookies).
- **Upgrading**: Stop Topaz, back up your SQLite file (or export JSON), run `git pull && bun install --frozen-lockfile && bun run build` (or `docker compose up -d --build`), and restart — Drizzle migrations apply automatically on startup.

## Configuration

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in Docker) |
| `PORT` | `10412` | HTTP listening port |
| `TOPAZ_DB` | `topaz.sqlite` | SQLite database path (parent directories auto-created) |
| `TOPAZ_TZ_OFFSET_HOURS` | `0` | UTC offset for depreciation and FX date cutoffs (supports fractional hours, e.g. `8`, `5.5`) |
| `TOPAZ_AUTH_TOKEN` | Auto-generated (`<db>.auth-token`) | Access token protecting the web UI, `/api/*`, and `/mcp` |
| `TOPAZ_DISABLE_AUTH` | `false` | Set `true` only when protected by an external Zero Trust gateway or isolated loopback |
| `TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR` | `100000` | Guard threshold in CNY minor units (`0` disables the amount threshold; structural intents still require confirmation) |
| `FX_FEED_URL` | Open ExchangeRate-API CNY feed | Override the live CNY FX feed with a compatible JSON endpoint |

Historical FX quotes use dated Frankfurter fixings. All API amounts use integer minor units. **Settings** stores server-side preferences (monthly budget, default payment account, default depreciation method) and includes full CSV export (with `One-off`, native foreign currency, account, and category columns) plus complete JSON backup & atomic restore.

## Access, Authentication, and MCP

Authentication is **enabled by default**:

- **Web UI**: prompts for the access token and sets an `HttpOnly` signed session cookie (`topaz_session`).
- **HTTP API & MCP**: pass `Authorization: Bearer <token>` on `/api/*` and `/mcp` (only `/healthz` and `/api/auth/*` are public).

Configure a Streamable HTTP MCP client at `http://127.0.0.1:10412/mcp`:

```http
POST /mcp HTTP/1.1
Authorization: Bearer <token>
Content-Type: application/json
Accept: application/json, text/event-stream
```

> **Note**: Streamable HTTP MCP requires the `Accept: application/json, text/event-stream` header on every POST request.

Available MCP tools (`tools/list`): `topaz_list_accounts`, `topaz_list_entries`, `topaz_post_intent`, `topaz_list_assets`, `topaz_run_depreciation`, `topaz_get_reports`, and `topaz_get_goals_overview`.

### Write Guardrails

- Use `dryRun: true` with `topaz_post_intent` or `topaz_run_depreciation` for a read-only preview.
- `OPENING`, `ASSET_DISPOSE`, and `INVEST_REVALUE` always require explicit confirmation; a nonzero `TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR` also guards large amounts, manual FX rates, and foreign-card actuals.
- When `requiresConfirm: true`, review the preview with the user, then resubmit the **exact same intent** with `confirm: true` and the returned single-use `confirmToken` (valid for 5 minutes) without `dryRun`.
- For expenses and asset buys, supply either `amountMinor` or the pair `spentCurrency` + `spentAmountMinor`, never both.

## CLI

With Bun on your `PATH` and the server running, use `./bin/topaz` (HTTP-only; never touches SQLite directly):

```sh
export PATH="$PWD/bin:$PATH"
export TOPAZ_AUTH_TOKEN_FILE="$PWD/topaz.sqlite.auth-token"

topaz --help
topaz post --help
topaz health --json
topaz accounts --json
topaz entries --account cash --q lunch --limit 10 --json
topaz report cashflow --from 2026-01-01 --to 2026-12-31 --json
topaz goals --json
topaz depreciate --dry-run --json
topaz export --out snapshot.json
topaz restore --in snapshot.json --confirm

# Preview and post an expense via stdin
echo '{"type":"EXPENSE","entryDate":"2026-12-27","description":"Lunch","paymentAccountId":"cash","expenseAccountId":"expense-01","amountMinor":3500}' \
  | topaz post --stdin --dry-run --json
```

If running in Docker, execute CLI commands inside the container (the auto-generated token lives at `/data/topaz.sqlite.auth-token`):

```sh
docker compose exec -e TOPAZ_AUTH_TOKEN_FILE=/data/topaz.sqlite.auth-token topaz ./bin/topaz health --json
```

URL resolves from `--url` or `TOPAZ_URL` (default `http://127.0.0.1:${PORT:-10412}`). Credentials resolve in order: `--token`, `TOPAZ_AUTH_TOKEN`, `--token-file`, `TOPAZ_AUTH_TOKEN_FILE`, and `~/.config/topaz/cli.env`.

Exit codes: `0` success (including previews), `1` config/network/API error, `2` usage error, `4` confirmation required (full preview + `confirmToken` printed on stdout).

## Backup & Restore

- **JSON Backup / Restore**: Export a complete ledger snapshot from **Settings → Export JSON Backup** or `topaz export --out snapshot.json`, and restore it atomically via **Settings → Restore JSON Backup** or `topaz restore --in snapshot.json --confirm`.
- **SQLite Cold Copy**: Stop the server and copy `topaz.sqlite` (along with `-wal` / `-shm` if present).

## Migrating from ezBookkeeping

Topaz includes a migration script for importing an existing ezBookkeeping SQLite database:

```sh
bun run scripts/migrate-ezbk.ts --source /path/to/ezbookkeeping.db --target /path/to/topaz.sqlite
```

## Development & Verification

```sh
bun run tsc --noEmit && bun run build && bun test
```

## License

[MIT](LICENSE)
