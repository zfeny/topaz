# Topaz

[简体中文](README.md) | English

**[Try Live Interactive Demo →](https://topaz-demo.pages.dev)** *(runs 100% locally in your browser via SQLite WASM — zero server required, click the Demo pill in the sidebar footer to switch `CNY` / `USD` household presets or reset)*

Topaz is a self-hosted & offline-first personal double-entry ledger with configurable base currency, multi-currency wallets, foreign-currency card settlement, month-start fixed-asset depreciation (Straight-Line & SYD), market-valued assets with price calibration, long-term loans (mortgages), recurring subscriptions with multi-month budget amortization, accrual & cashflow analytics, FIRE survival runway modeling, and print-ready financial reports.

It runs as a single Bun + Hono + SQLite + React process with built-in authentication, a bilingual (EN / 简体中文) responsive web UI, an offline-first Android APK (with optional Topaz Server or E2EE WebDAV sync), an HTTP CLI, and a guarded Streamable HTTP MCP server for AI agents.

## Highlights

- **Strict double-entry core & expense refunds**: Every transaction posts balanced integer minor-unit legs in SQLite (WAL mode) with foreign keys and atomic writes. First-class **Expense Refund (`EXPENSE_REFUND`)** offsets the original expense category and monthly budget directly without inflating income.
- **One-click balance reconciliation, reimbursements & CSV statement import**: Reconcile checking, cash, credit card, loan, or receivable accounts to their real balance anytime (booking the delta to monthly cashflow or opening equity), track reimbursable advances via `RECEIVABLE` accounts with one-click reimbursement settlement, and bulk-import **WeChat Pay, Alipay, or generic CSV statements** (auto UTF-8 / GB18030 decoding, category guessing, duplicate detection, inline row editing, and atomic batch posting).
- **Configurable base currency & multi-currency wallets**: Choose any ISO-4217 base currency (including 0-decimal currencies like `JPY`) on an empty ledger via `TOPAZ_BASE_CURRENCY` or **Settings** (locked once the first journal entry exists). Track native balances in any currency, lock dated FX rates on entry, handle estimated foreign card spends with markup, and reconcile actual bank statements (`Settle`).
- **Fixed assets, market valuation & month-start depreciation**: Track depreciating gear as CapEx with automatic Straight-Line or accelerated SYD depreciation posted on the 1st of each month (zero mid-month drift), track appreciating or market-priced assets like homes and gold as **Market-Valued** (no depreciation), and **calibrate current market price** (`ASSET_REVALUE`) on any asset anytime via unrealized PnL without distorting cashflow or daily budget.
- **Long-term liabilities (`LOAN`)**: Track mortgages and auto loans separately from revolving credit cards — excluded from liquid runway and FIRE investable capital, included in net worth and comparative balance sheets, with clean principal-transfer vs. interest-expense splitting.
- **Recurring subscriptions & Fixed Monthly Burn (`/subscriptions`)**: Manage weekly, monthly, quarterly, semiannual, yearly, or custom-month subscriptions with due/trial alerts, optional auto-posting, and essential vs. discretionary tagging. Multi-month subscriptions record full cashflow on charge date (`excludeFromBudget`) while amortizing their monthly equivalent into the monthly budget bar without double-counting, and roll up with active asset depreciation into a single **Fixed Monthly Burn** baseline.
- **Regular budget vs. one-off expenses**: Separate recurring monthly spending from extraordinary one-off outlays (`excludeFromBudget`) and CapEx while keeping full cashflow and accrual statements exact.
- **Annual & period financial report (`/report`)**: Net worth bridge waterfall, monthly cashflow & net worth pulse, parent/child expense breakdown, comparative balance sheet with liquidity runway, fixed-asset chronicle, one-click Markdown export, and print/PDF styling.
- **Retirement milestones (FIRE), survival runway & sinking funds (`/goals`)**: Track Lean / Standard / Coast / custom FIRE milestones from real accrual burn and investable FI capital, stress-test layered layoff survival runway (liquid vs. bear-market discounted investments, expense cuts, one-click "Cut discretionary subs", severance, side-income break-even), and manage consumption sinking funds with audit-ready allocation ledgers, fixed-asset wear watermarks, and one-click `ASSET_BUY` / `EXPENSE` fulfillment.
- **Offline-first Android app & E2EE sync**: Run the full SQLite engine locally on Android (signed APKs published on [GitHub Releases](https://github.com/zfeny/topaz/releases), Obtainium-friendly). Keep data local-only, sync with your self-hosted Topaz server, or sync through any WebDAV server with client-side **AES-256-GCM + PBKDF2-SHA256 (210k iterations)** encryption.
- **CLI & MCP ready**: Scriptable HTTP CLI (`bin/topaz`) and Streamable HTTP MCP endpoint (`/mcp`) with dry-run previews and single-use confirmation tokens for high-value or structural writes.

## Screenshots

| Overview & Net Worth | Annual / Period Financial Report |
| --- | --- |
| ![Overview](docs/screenshots/01-overview.png) | ![Financial Report](docs/screenshots/02-report.png) |

| Ledger, CSV Import & Card Settlement | Fixed Assets, Depreciation & Market Calibration |
| --- | --- |
| ![Ledger](docs/screenshots/03-ledger.png) | ![Fixed Assets Schedule](docs/screenshots/04-fixed-assets-schedule.png) |

| Goals, FIRE Milestones & Sinking Funds | Mobile UI |
| --- | --- |
| ![Goals & FIRE](docs/screenshots/06-goals.png) | <img src="docs/screenshots/05-mobile-overview.png" alt="Mobile Overview" width="360" /> |

## Quick Start

### Option 1: Try in Browser (Zero Install)

Open **[https://topaz-demo.pages.dev](https://topaz-demo.pages.dev)** — it runs the real Topaz ledger engine in-browser on SQLite WASM with pre-seeded household data including a primary residence, mortgage, appliances, subscriptions, and investments (click the **Demo** pill in the sidebar footer to switch between `CNY` and `USD` presets or reset anytime).

### Option 2: Docker (GHCR or Docker Compose — Recommended)

Pull the multi-arch (`amd64` / `arm64`) image directly from GitHub Container Registry:

```sh
docker run -d --name topaz \
  -p 127.0.0.1:10412:10412 \
  -v topaz-data:/data \
  -e TOPAZ_BASE_CURRENCY=USD \
  -e TOPAZ_TZ_OFFSET_HOURS=0 \
  ghcr.io/zfeny/topaz:latest

docker logs topaz
```

Or build and run with Docker Compose:

```sh
git clone https://github.com/zfeny/topaz.git
cd topaz
docker compose up -d
docker compose logs topaz
```

Open `http://127.0.0.1:10412`. On first start, Topaz creates `/data/topaz.sqlite` (`0600`), runs migrations, seeds default accounts once, and prints the generated access token once in the logs (also persisted at `/data/topaz.sqlite.auth-token` with `0600` permissions). To set your own token or base currency, uncomment `TOPAZ_AUTH_TOKEN` / `TOPAZ_BASE_CURRENCY` in `docker-compose.yml`.

### Option 3: Run locally with Bun (1.2+)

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

Open `http://127.0.0.1:10412`. On startup (and every six hours thereafter), Topaz automatically catches up any due month-start fixed-asset depreciation and due `autoPost` subscriptions.

### Option 4: Offline-First Android APK

Download the signed `topaz-v*.apk` from [GitHub Releases](https://github.com/zfeny/topaz/releases) (also works with [Obtainium](https://github.com/ImranR98/Obtainium) for automatic updates). No server is required to get started; you can optionally enable Topaz Server sync or E2EE WebDAV sync anytime in **Settings**.

### Production Notes (Reverse Proxy, Systemd & Upgrades)

- **Reverse proxy**: Topaz runs over plain HTTP (`HOST=127.0.0.1`). When terminating TLS in Nginx/Caddy/Cloudflare Tunnel, forward `Host` and `X-Forwarded-Proto: https` (used for `/mcp` origin verification and `Secure` cookies).
- **Upgrading**: Stop Topaz, back up your SQLite file (or export JSON), pull the new image or code (`git pull && bun install --frozen-lockfile && bun run build`), and restart — Drizzle migrations apply automatically on startup.

## Configuration

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in Docker) |
| `PORT` | `10412` | HTTP listening port |
| `TOPAZ_DB` | `topaz.sqlite` | SQLite database path (parent directories auto-created) |
| `TOPAZ_BASE_CURRENCY` | `CNY` | Default ISO-4217 base currency for fresh empty ledgers (e.g. `USD`, `EUR`, `JPY`, `GBP`; also configurable in Settings before first entry) |
| `TOPAZ_TZ_OFFSET_HOURS` | `0` | UTC offset for depreciation, subscriptions, and FX date cutoffs (supports fractional hours, e.g. `8`, `5.5`) |
| `TOPAZ_AUTH_TOKEN` | Auto-generated (`<db>.auth-token`) | Access token protecting the web UI, `/api/*`, and `/mcp` |
| `TOPAZ_DISABLE_AUTH` | `false` | Set `true` only when protected by an external Zero Trust gateway or isolated loopback |
| `TOPAZ_ENABLE_MCP` | `true` | Set `false` to disable the `/mcp` endpoint when AI agent integration is not needed |
| `TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR` | `100000` | Guard threshold in base-currency minor units (`0` disables the amount threshold; structural intents still require confirmation) |
| `FX_FEED_URL` | Open ExchangeRate-API base-currency feed | Override the default live FX feed URL (can also switch providers in Settings) |

Online FX rate feeds default to the free public ExchangeRate-API feed for your base currency and can be switched anytime in **Settings** between ExchangeRate-API, Frankfurter (ECB), Currency-API (jsDelivr CDN), a custom public/self-hosted URL, or Manual/Offline mode. All API amounts use integer minor units. **Settings** stores server-side preferences (base currency, monthly budget, default payment account, default depreciation method, FX provider) and includes full CSV export plus complete JSON backup & atomic restore.

## Access, Authentication, Security & MCP

See [SECURITY.md](SECURITY.md) for the security architecture and vulnerability reporting policy.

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
- `OPENING`, `ASSET_DISPOSE`, `ASSET_REVALUE`, and `INVEST_REVALUE` always require explicit confirmation; a nonzero `TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR` also guards large amounts, manual FX rates, and foreign-card actuals.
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
bun run tsc --noEmit && bun run build && bun run build:demo && bun run build:mobile && bun test
```

## License

[MIT](LICENSE)
