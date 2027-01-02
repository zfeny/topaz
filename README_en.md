# Topaz

[简体中文](README.md) | English

**Beyond transaction logs — know your true Fixed Monthly Burn and layoff survival runway.** An offline-first, self-hostable personal double-entry ledger with fixed-asset depreciation.

> **[Try Live Interactive Demo →](https://topaz-demo.pages.dev)** *(runs 100% locally in your browser via SQLite WASM — zero install or sign-up, click the Demo pill in the sidebar footer to switch `CNY` / `USD` household presets or reset)*
>
> **[Download Android APK (~2 MB) →](https://github.com/zfeny/topaz/releases)** *(no server required — works fully offline out of the box, with optional E2EE WebDAV or self-hosted sync)*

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

## Highlights

- **True living cost & Fixed Monthly Burn**: Track depreciating gear as CapEx with automatic month-start Straight-Line or SYD depreciation; calibrate market-valued assets like homes or gold (`ASSET_REVALUE`) without distorting monthly cashflow; amortize annual/quarterly subscriptions into your monthly budget bar and roll them up with asset depreciation into one **Fixed Monthly Burn** baseline.
- **Layoff runway stress test & FIRE milestones (`/goals`)**: Compute Lean / Standard / Coast FIRE from real accrual burn and investable capital; stress-test layered survival runway (liquid cash vs. bear-market discounted investments, excluded frozen assets, one-click "Cut discretionary subs", severance, side-income break-even), plus consumption sinking funds with asset wear watermarks.
- **Real-world bookkeeping friction solved**: Built-in **WeChat Pay / Alipay / generic CSV** local import wizard (UTF-8 / GB18030 detection, category guessing, dedup, inline row editing); first-class **Expense Refund** offsets original category & budget without inflating income; **one-click balance reconciliation** and reimbursable advances (`RECEIVABLE`) with one-click settlement; one-off outlays separated from regular monthly budgets.
- **Strict double-entry, multi-currency & loans**: Balanced integer minor-unit postings in SQLite (WAL mode); pick any ISO-4217 base currency on an empty ledger, track native multi-currency wallets and foreign-currency card estimates/settlements; keep mortgages and long-term loans (`LOAN`) separate from liquid runway with principal/interest split.
- **Zero-server mobile app or single-process self-hosting**: The Android app embeds the full SQLite WASM engine for offline-first use, with optional client-side **AES-256-GCM + PBKDF2-SHA256 (210k)** WebDAV sync or self-hosted server sync. Server runs as a single Bun + Hono + SQLite process with print/Markdown financial reports, an HTTP CLI, and a guarded MCP server for AI agents.

## Quick Start

### 1. Try in Browser (Zero Install)

Open **[https://topaz-demo.pages.dev](https://topaz-demo.pages.dev)**. Everything runs locally in-browser on SQLite WASM with pre-seeded household data (switch between `CNY` and `USD` presets or reset via the sidebar **Demo** pill).

### 2. Offline-First Android App (No Server Needed)

Download the signed `topaz-v*.apk` (~2 MB) from [GitHub Releases](https://github.com/zfeny/topaz/releases) (supports [Obtainium](https://github.com/ImranR98/Obtainium) auto-updates). Start tracking offline immediately; optionally enable E2EE WebDAV or self-hosted Topaz Server sync later in **Settings**.

> Note: Currently available as Web and offline-first Android APK (no native iOS app yet; iPhone users can access a self-hosted web instance from the home screen).

### 3. Self-Host with Docker (Recommended Server Setup)

Pull the multi-arch (`amd64` / `arm64`) image from GHCR:

```sh
docker run -d --name topaz \
  -p 127.0.0.1:10412:10412 \
  -v topaz-data:/data \
  -e TOPAZ_BASE_CURRENCY=USD \
  -e TOPAZ_TZ_OFFSET_HOURS=0 \
  ghcr.io/zfeny/topaz:latest

docker logs topaz
```

Or run with Docker Compose:

```sh
git clone https://github.com/zfeny/topaz.git && cd topaz
docker compose up -d && docker compose logs topaz
```

Open `http://127.0.0.1:10412`. On first launch, Topaz creates `/data/topaz.sqlite` (`0600`) and prints the auto-generated access token once in the logs (persisted at `/data/topaz.sqlite.auth-token`).

<details>
<summary><b>Option 4: Run from Source with Bun (1.2+) & Reverse Proxy Notes</b></summary>

```sh
# Debian/Ubuntu prerequisites (if missing)
sudo apt-get update && sudo apt-get install -y git curl unzip ca-certificates

# Install Bun, build, and start
curl -fsSL https://bun.sh/install | bash
export PATH="$HOME/.bun/bin:$PATH"
git clone https://github.com/zfeny/topaz.git && cd topaz
bun install --frozen-lockfile && bun run build && bun start
```

- **Reverse proxy**: Topaz serves plain HTTP on `127.0.0.1:10412`. Forward `Host` and `X-Forwarded-Proto: https` when terminating TLS in Nginx, Caddy, or Cloudflare Tunnel.
- **Upgrading**: Stop the service, back up SQLite (or export JSON), pull the latest image/code, and restart — migrations run automatically.

</details>

## Advanced Configuration & Tooling (Optional)

<details>
<summary><b>Environment Variables & FX Feeds</b></summary>

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in Docker) |
| `PORT` | `10412` | HTTP listening port |
| `TOPAZ_DB` | `topaz.sqlite` | SQLite database path (parent dirs auto-created) |
| `TOPAZ_BASE_CURRENCY` | `CNY` | Default ISO-4217 base currency for fresh ledgers (also editable in Settings before first entry) |
| `TOPAZ_TZ_OFFSET_HOURS` | `0` | UTC offset for depreciation, subscriptions, and FX date cutoffs (e.g. `8`, `5.5`) |
| `TOPAZ_AUTH_TOKEN` | Auto-generated | Access token protecting Web UI, `/api/*`, and `/mcp` |
| `TOPAZ_DISABLE_AUTH` | `false` | Set `true` only behind an external Zero Trust gateway or strict loopback isolation |
| `TOPAZ_ENABLE_MCP` | `true` | Set `false` to disable `/mcp` when AI agent integration is unused |
| `TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR` | `100000` | Confirmation threshold in base-currency minor units (`0` disables amount threshold) |
| `FX_FEED_URL` | ExchangeRate-API | Override default FX feed (or switch in Settings: Frankfurter / Currency-API / custom / manual) |

</details>

<details>
<summary><b>AI Agent Integration (Streamable HTTP MCP) & Write Guardrails</b></summary>

See [SECURITY.md](SECURITY.md) for the security model. Auth is enabled by default (`HttpOnly` cookie for Web UI; `Authorization: Bearer <token>` for `/api/*` and `/mcp`).

Endpoint: `POST http://127.0.0.1:10412/mcp` (must include `Accept: application/json, text/event-stream`).

Tools: `topaz_list_accounts`, `topaz_list_entries`, `topaz_post_intent`, `topaz_list_assets`, `topaz_run_depreciation`, `topaz_get_reports`, `topaz_get_goals_overview`.

- Pass `dryRun: true` to `topaz_post_intent` / `topaz_run_depreciation` for a read-only preview.
- Structural writes (`OPENING`, `ASSET_DISPOSE`, `ASSET_REVALUE`, `INVEST_REVALUE`) and high-value intents return `requiresConfirm: true` with a single-use `confirmToken` (valid 5 min); resubmit the identical intent with `confirm: true` and the token to commit.

</details>

<details>
<summary><b>CLI, Backup/Restore & ezBookkeeping Migration</b></summary>

**HTTP CLI (`./bin/topaz`)**:

```sh
export PATH="$PWD/bin:$PATH"
export TOPAZ_AUTH_TOKEN_FILE="$PWD/topaz.sqlite.auth-token"

topaz health --json
topaz accounts --json
topaz entries --account cash --q lunch --limit 10 --json
topaz report cashflow --from 2026-01-01 --to 2026-12-31 --json
topaz goals --json
topaz export --out snapshot.json
topaz restore --in snapshot.json --confirm

# Preview an expense via stdin
echo '{"type":"EXPENSE","entryDate":"2026-12-27","description":"Lunch","paymentAccountId":"cash","expenseAccountId":"expense-01","amountMinor":3500}' \
  | topaz post --stdin --dry-run --json
```

In Docker: `docker compose exec -e TOPAZ_AUTH_TOKEN_FILE=/data/topaz.sqlite.auth-token topaz ./bin/topaz health --json`. Exit codes: `0` ok, `1` config/network/API error, `2` usage error, `4` confirmation required.

**Backup & Restore**: Use **Settings → Export/Restore JSON Backup**, CLI `export/restore`, or cold-copy `topaz.sqlite` (plus `-wal`/`-shm`) while stopped.

**Migrate from ezBookkeeping**:

```sh
bun run scripts/migrate-ezbk.ts --source /path/to/ezbookkeeping.db --target /path/to/topaz.sqlite
```

**Development & Verification**:

```sh
bun run tsc --noEmit && bun run build && bun run build:demo && bun run build:mobile && bun test
```

</details>

## License

[MIT](LICENSE)
