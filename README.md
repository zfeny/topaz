# Topaz

Topaz is a self-hosted, double-entry ledger with CNY reporting, multi-currency wallets, card settlement, fixed-asset depreciation, and cashflow and accrual reports. The English and Simplified Chinese web UI includes CSV export and JSON backup.

## Screenshots

| Statistics & Cashflow | Transactions & Postings |
| --- | --- |
| ![Statistics](docs/screenshots/04-statistics-en.png) | ![Transactions](docs/screenshots/01-transactions-en.png) |

| Fixed-Asset Depreciation Curve | Mobile UI |
| --- | --- |
| ![Fixed Assets](docs/screenshots/03-fixed-assets-schedule-en.png) | ![Mobile](docs/screenshots/08-mobile-stats-en.png) |

## Run locally

Install Bun and run these commands from the repository root.

```sh
bun install --frozen-lockfile
bun run build
bun start
```

Open `http://127.0.0.1:10412`. On startup Topaz opens or creates `topaz.sqlite`, applies migrations, seeds the account chart, and posts missing depreciation through the previous month. It repeats the depreciation check every six hours.

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `TOPAZ_DB` | `topaz.sqlite` | SQLite database path |
| `PORT` | `10412` | Loopback HTTP port |
| `TOPAZ_TZ_OFFSET_HOURS` | `0` | UTC offset for the scheduler's month boundary, including fractional hours |
| `FX_FEED_URL` | Open ExchangeRate-API CNY feed | Override the latest-rate feed with a compatible JSON endpoint |

Historical FX lookups use a dated Frankfurter quote. Amounts in the API use integer minor units. Settings exports a JSON snapshot of accounts, journal entries, postings, fixed assets, and cached exchange rates with their IDs and relationships intact.

## Access and MCP

The server binds to loopback and trusts clients that can reach it. For remote access, protect the entire origin with an authenticated Zero Trust gateway or reverse proxy, including `/api/*` and `/mcp`. Access grants permission to read and change the ledger.

Configure a Streamable HTTP MCP client to use `http://127.0.0.1:10412/mcp`. The stateless endpoint accepts POST requests. Discover tools with `tools/list`, then use `topaz_list_accounts` to find account IDs before calling `topaz_post_intent`. Other tools list entries, value assets, read reports, and run depreciation.

## Verify

```sh
bun run tsc --noEmit && bun run build && bun test
```
