# Working on Topaz

Topaz is a Bun + Hono + SQLite double-entry ledger with a React/Vite UI, stateless HTTP MCP tools and a thin HTTP CLI.

- `src/index.ts` starts the server, opens and migrates the database, seeds accounts and schedules depreciation. **Do not import it in tests or clients.** Use `createApp(db, options)` in `src/app.ts` with an isolated database.
- `src/db/` and `drizzle/` define schema and migrations. Keep posting, settlement, depreciation and reporting in `src/engine/`. Preserve balanced entries, integer minor units and transactional updates. Resolve network FX quotes outside SQLite transactions.
- `src/inputs.ts` validates API inputs. `src/queries.ts` supplies shared reads. Keep existing HTTP contracts compatible with `web/`.
- `src/guard.ts` owns intent estimation, preview and confirmation for `src/mcp.ts` and `POST /api/intents/guarded`. Structural intents always require confirmation; zero disables only the amount threshold. Previews and blocks must not mutate anything, including the FX cache.
- `bin/topaz` launches `src/cli.ts`. Keep it HTTP-only. Never fall back to the Web UI's unguarded `POST /api/intents`, auto-confirm, or retry writes automatically. Preserve JSON stdout, stderr errors and exit 4 for confirmation blocks.
- Keep credentials, personal ledger data, exports and deployment paths out of code, logs and commits. Use synthetic fixtures, in-memory or temporary databases, ephemeral loopback servers and mocked FX feeds for tests.

From the repository root, install with `bun install --frozen-lockfile` and verify changes with:

```sh
bun run tsc --noEmit && bun run build && bun test
```
