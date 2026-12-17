# POS App: Adding PowerSync, Keeping MySQL and the Existing API

## Purpose

Take the baseline (`main`, see `SPEC.md`) and make the terminal work offline with PowerSync, while:

- keeping MySQL as the source of truth, with the same tables
- keeping the Express API as the only write path: the app's mutation uploader calls the existing `POST /api/sales`
- keeping the refund rule (a sale can only be refunded once, else `409`) on the server, unchanged
- keeping the back office as plain SQL. Its changes now reach terminals through the binlog, with no Refresh

The diff is what the article walks through, so **aim for the least code that shows the idea**. Production hardening goes in one-line `// Production:` comments, not code. No test-only code in the app or server: drive tests from outside (curl, SQL, `adb`).

Two stacked branches, so each diff stays focused:

- **`powersync-backend`** (off `main`): sections 1–3. The app is unchanged and still works.
- **`powersync-expo`** (off `powersync-backend`): section 4.

The PowerSync side follows the phase 1 recipe (the content engine's `articles/mysql-expo-reactnative/recipe.md`); this spec doesn't re-decide it.

## What changes, in one table

| | Baseline (`main`) | After |
|---|---|---|
| Reads | `GET /api/products`, `GET /api/sales` | Watched queries (`useQuery`) on local SQLite |
| Writes | `POST /api/sales`; fails offline | Local write → upload queue → mutation uploader → the same `POST` |
| Back-office changes | Seen after Refresh | Binlog → PowerSync → terminal, no action needed |
| Sale and line IDs | MySQL's `UUID()` | The device's `uuid()`; the API stores them in the same `CHAR(36)` columns |
| `sold_at` | Server time | Device time when the sale was rung up |
| Auth | RS256 + JWKS | **Unchanged.** PowerSync reads the same JWKS |
| MySQL | Plain tables | Plus GTID mode (Compose `command:`), a `powersync` user and its grants, and a heartbeat workaround (`db/powersync.sql`). App tables unchanged |
| Infra | MySQL + API | Plus the PowerSync Service and its bucket storage (a `mongo:8.0.40` replica set) |

## 1. MySQL (`powersync-backend`)

- `docker-compose.yml`: `--server-id=1 --log-bin=mysql-bin --gtid-mode=ON --enforce-gtid-consistency=ON`. `ROW` binlog format and `FULL` row images are MySQL 8.4 defaults.
- `db/powersync.sql`, the DBA's checklist (runs after `init.sql` on an empty volume; on an existing one, run it by hand as root): user `powersync` with `REPLICATION SLAVE, REPLICATION CLIENT ON *.*` and `SELECT ON pos.*`, nothing else.
- **Heartbeat workaround (D7, still needed on Service 1.31.1):** a `powersync_heartbeat` table and an `EVENT` updating it every 5 s, with a comment linking [powersync-service#926](https://github.com/powersync-ja/powersync-service/issues/926). Without it, after an upload on an idle database the device applies no more downloads until it reconnects. Remove it once the Service fix is released.
- **Deviation (the `.env` convention's listed exception):** the `powersync` user's password is the literal local-development credential `powersync` in both `db/powersync.sql` and `powersync/service.yaml`, not in `.env`. The article quotes both files; the database runs `.sql` init files as-is; and the two must match. Bucket storage (`mongo`) runs without auth and with no host port, as in the MySQL + Kotlin repo, so there's no second password. Every other password comes from `.env`.

**Acceptance criteria**
- `SELECT @@gtid_mode, @@enforce_gtid_consistency, @@log_bin, @@binlog_format, @@binlog_row_image` → `ON ON 1 ROW FULL`.
- `SHOW GRANTS FOR 'powersync'@'%'` shows exactly the two grants.

## 2. PowerSync Service (`powersync-backend`)

- `powersync`: `journeyapps/powersync-service:1.31.1` (newest stable image; no stable `1.32.0` tag yet), config in `./powersync`, published on host port **8090**. Depends on `mysql` healthy, `mongo-rs-init` done and `server` started. Liveness healthcheck.
- `mongo` + `mongo-rs-init`: `mongo:8.0.40`, a single-node replica set for bucket storage, internal to Compose.
- `powersync/service.yaml`: `type: mysql`, `uri: mysql://powersync:powersync@mysql:3306/pos`; storage `mongodb://mongo:27017/powersync`; `client_auth.jwks_uri: http://server:8081/.well-known/jwks.json`, `audience: ["pos-api"]`. **No root credentials** in the Service's config.
- `powersync/sync-config.yaml` (Sync Streams, edition 3), copied from the MySQL + Kotlin repo:
  - `catalog`: `SELECT * FROM products WHERE active = true`, auto-subscribed. Taking a product off sale removes it from terminals.
  - `store_sales`: `sales` and `sale_lines` `WHERE store_id = auth.parameter('store_id')`, auto-subscribed. `// Production:` this grows forever.
- Wire formats (edition 3): `CHAR(36)` → text as stored; `DECIMAL` → JSON number (`4.5`); `DATETIME(3)` → `YYYY-MM-DDThh:mm:ss.sssZ`; `BOOLEAN` → `1`/`0`.

**Acceptance criteria**
- `powersync` becomes healthy; its log shows the snapshot, then `Activated new replication stream`. No access-denied errors.
- An API token is accepted by `POST /sync/stream`; the raw stream (`raw_data: true`) shows the wire formats above.

## 3. Server change (`powersync-backend`)

`POST /api/sales` accepts the device's IDs and time, and is safe to repeat. Nothing else changes: no auth change, no new endpoint, `GET`s kept (the article says "your API stays"). Deploy this before any device runs the new app.

- Request gains optional `id`, `sold_at` (ISO-8601 UTC) and a line `id`. Without them it behaves exactly as on `main` (`SELECT UUID()`, the column default, `UTC_TIMESTAMP(3)`).
- Money may come as a string (`"12.50"`, the new app) or a JSON number (old app versions, curl). Both are checked against `^-?\d{1,8}(\.\d{1,2})?$` (else `400`) and bound as a decimal literal: no float on the server's money path. `mysql2` `decimalNumbers` stays off.
- `sold_at` is converted by the API to a `DATETIME(3)` literal in UTC (`2026-12-17 09:30:03.568`) and bound as a string; an unparseable time is a `400`.
- In one transaction, at **`READ COMMITTED`** (`SET TRANSACTION ISOLATION LEVEL READ COMMITTED` right before `beginTransaction()`, on the same connection):
  1. **If a sale with this `id` exists, return `200` before any business rule.** A retried refund must not get *"This sale was already refunded."* for itself.
  2. The refund rule, unchanged: `SELECT … FOR UPDATE` on the original sale (`404` if not in the store), then `409` if another refund (`id <> ?`) exists. At MySQL's default `REPEATABLE READ`, step 1's read would fix the snapshot before the lock wait, so two different concurrent refunds could both pass.
  3. Insert the sale and its lines. `ER_DUP_ENTRY` on a request with an `id` means a concurrent copy got in first → `200`.
- No `INSERT … ON DUPLICATE KEY UPDATE` (overwrites) and no `INSERT IGNORE` (hides FK and truncation errors).
- `// Production:` comments, not code: an ID that exists for another store or terminal (`400`), checking `sold_at` against a wrong device clock, validating the request.

**Acceptance criteria** (`scripts/retry-check.sh`)

```bash
cd "$(dirname "$0")/.."
source scripts/lib.sh
TOKEN=$(token t1)
P=$(curl -s $API/api/products -H "Authorization: Bearer $TOKEN" | jq -r '.[] | select(.sku == "LATTE") | .id')
uuid() { uuidgen | tr 'A-Z' 'a-z'; }
sale() { echo "{\"id\":\"$1\",\"kind\":\"sale\",\"sold_at\":\"${2:-$(date -u +%Y-%m-%dT%H:%M:%S.000Z)}\",\"total\":\"9.00\",\"lines\":[{\"id\":\"$(uuid)\",\"product_id\":\"$P\",\"qty\":2,\"unit_price\":\"4.50\"}]}"; }
refund() { echo "{\"id\":\"$1\",\"kind\":\"refund\",\"total\":\"9.00\",\"original_sale_id\":\"$2\",\"lines\":[]}"; }
count() { sql "SELECT COUNT(*) FROM $1" | tail -1; }
codes() { sort | tr '\n' ' '; }  # status codes on one line, sorted

S=$(uuid); BODY=$(sale $S)
echo "same id twice: $(post "$BODY") $(post "$BODY"), rows $(count "sales WHERE id = '$S'"), lines $(count "sale_lines WHERE sale_id = '$S'")"  # 201 200, rows 1, lines 1

S2=$(uuid); BODY=$(sale $S2)
echo "5 concurrent copies of a sale: $({ for i in 1 2 3 4 5; do post "$BODY" & done; wait; } | codes)rows $(count "sales WHERE id = '$S2'")"  # 200 200 200 200 201, rows 1

R1=$(uuid); R2=$(uuid)
echo "refund R1, retry R1, new R2: $(post "$(refund $R1 $S)") $(post "$(refund $R1 $S)") $(post "$(refund $R2 $S)")"  # 201 200 409

S3=$(uuid); post "$(sale $S3)" >/dev/null; R3=$(uuid); BODY=$(refund $R3 $S3)
echo "5 concurrent copies of one refund: $({ for i in 1 2 3 4 5; do post "$BODY" & done; wait; } | codes)refunds $(count "sales WHERE original_sale_id = '$S3'")"  # 200 200 200 200 201, refunds 1

S4=$(uuid); post "$(sale $S4)" >/dev/null
echo "5 concurrent different refunds: $({ for i in 1 2 3 4 5; do post "$(refund $(uuid) $S4)" & done; wait; } | codes)refunds $(count "sales WHERE original_sale_id = '$S4'")"  # 201 409 409 409 409, refunds 1

S5=$(uuid); THEN=$(date -u -v-3H +%Y-%m-%dT%H:%M:%S.123Z 2>/dev/null || date -u -d '-3 hours' +%Y-%m-%dT%H:%M:%S.123Z)
post "$(sale $S5 $THEN)" >/dev/null
echo "sold_at $THEN stored as: $(sql "SELECT sold_at, total FROM sales WHERE id = '$S5'" | tail -1), line $(sql "SELECT unit_price FROM sale_lines WHERE sale_id = '$S5'" | tail -1)"  # same time (UTC), 9.00, 4.50

OLD=$(jq -nc --arg p "$P" '{kind: "sale", total: 9.0, lines: [{product_id: $p, qty: 2, unit_price: 4.5}]}')
echo "no id/sold_at (main app): $(post "$OLD")"  # 201
BAD='{"kind": "sale", "total": "nine", "lines": []}'
echo "bad money: $(post "$BAD")"  # 400
```

- The contract check in `SPEC.md` still passes, and the unchanged `main` app works against this API.

## 4. App (`powersync-expo`)

- Dependencies: `@powersync/react-native` (2.4.0 or later for the `Authenticator` + `upload` connect API; the lockfile pins 2.4.4, with its `@powersync/common` peer 2.5.1) and `@op-engineering/op-sqlite@18.2.5`, pinned exactly: the SDK's peer range is `>=17.1.0 <19.0.0`, and npm's `latest` is 19.x. Installed with `pnpm expo install @powersync/react-native @op-engineering/op-sqlite@18.2.5`. No config plugin, no Babel plugin, no polyfill. Hooks (`useQuery`, `useStatus`, `PowerSyncContext`) come from `@powersync/react-native`, which re-exports `@powersync/react`.
- `POWERSYNC_URL = 'http://10.0.2.2:8090'` (no trailing slash) in `src/lib/powersync.ts`.
- **Schema** (`src/lib/schema.ts`): only the columns the app reads. `products(sku, name, price real)`, `sales(terminal_id, sold_at, total real, kind, original_sale_id)`, `sale_lines(sale_id, product_id, qty integer, unit_price real)`. `// Production:` keep money as text (or integer cents) and do the arithmetic in a decimal type.
- **Database:** one `PowerSyncDatabase` (`pos.db`, OP-SQLite by default, WAL + `synchronous=NORMAL`), provided with `PowerSyncContext.Provider` in `src/app/_layout.tsx`, connected at startup (not awaited) with:
  - `powerSyncEndpoint`: `POWERSYNC_URL`.
  - `authenticator`: `resolveCredentials()` returns the API's own token (cached in `api`, fetched on first use); `invalidateCredentials()` clears it.
  - `upload`: `uploadSale`.
  - Works offline; keeps retrying.
- **`uploadSale`** (`src/lib/uploader.ts`, the mutation uploader): `getNextCrudTransaction()`; one local transaction (a sale or refund, plus its lines) → one `POST /api/sales` with the local IDs and `sold_at`, money as strings with two decimals (`toFixed(2)`: `opData` holds JS numbers). Classification: `2xx` applied; network error, timeout, `401` (`api` already retried with a new token), `408`, `429` and `5xx`: throw, never complete; any other `4xx`: rejected and removed from the queue: remember the error for the banner and complete. `// Production:` keep rejected writes; `complete()` removes any entry that wasn't sent.
- **Reads:** `useQuery` for the catalog and the recent sales (same SQL shape as `GET /api/sales`). Remove the Refresh button, the `GET` calls and their types, the load-after-write code and the "couldn't reach the server" path.
- **Writes:** one `writeTransaction` per sale: `SELECT uuid()` for the sale's ID, `uuid()` inside each line's `INSERT`, `sold_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')` (the replicated format, so local and synced rows sort together). The cart clears after the commit. A refund is one `INSERT`. No HTTP call.
- **Status line** (`testID` `sync_status`), no count: *"Offline."* / *"Offline. Changes pending."* / *"Changes pending."* (connected but uploads failing), hidden otherwise. `useStatus().connected`; pending = `useQuery('SELECT EXISTS (SELECT 1 FROM ps_crud) AS pending')`.
- **Rejection banner** (`testID` `banner`): *"Refund not saved. This sale was already refunded."* Dismissable; only the latest kept, in a small store read with `useSyncExternalStore`. `// Production:` lost on restart.

## 5. Acceptance checks

Emulator(s), everything in Docker, starting from `docker compose down -v` and a fresh install of a release APK (JS bundle embedded, no Metro). "No network" = stop `server` and `powersync` (`docker compose stop server powersync`; start them again with `docker compose start server powersync`).

1. **Online basics.** 8 products. Ring up a sale: it shows at once, uploads, MySQL has the device's `CHAR(36)` IDs, exact `DECIMAL` money and `sold_at` in UTC, and the synced-back row replaces the local one without a duplicate. No `GET /api/*` in the server log.
2. **Server change shows without refresh.** `UPDATE products SET price = …` → the new price on screen. Time it (5 runs: min, median, max). Also `active = FALSE` removes the product.
3. **Cold start with no network.** Stop both containers, kill and relaunch: catalog and recent sales show; status *"Offline."*
4. **Record offline.** Ring up 2 sales offline: shown at once, status *"Offline. Changes pending."*, `ps_crud` holds them. Reconnect: they upload in order, the line goes away, MySQL's `sold_at` = ring-up time. Synced-back and not-yet-uploaded sales sort together in Recent sales.
5. **Restart while offline.** As 4, with a kill and relaunch before reconnecting.
6. **Retry safety.** `scripts/retry-check.sh`.
7. **Conflict while offline.** Terminal B offline refunds sale `S`; terminal A (online) refunds `S` too. B reconnects: its upload gets the `409`, the banner shows, B's local refund disappears and `S` shows A's refund.
8. **Two devices.** A sale on one terminal shows on the other without any action.
9. **Screenshots** in `docs/screenshots/` (`before-*` = `main`, `after-*` = `powersync-expo`).
10. **Schema-change rehearsal.** `ALTER TABLE sale_lines ADD discount DECIMAL(10,2) NULL` on the live system. Log what PowerSync does, what the client needs, and how long it took.

Plus: the Service connects as `powersync` only; D7: an upload on an idle database (no writes for 45 s), then a price change, arrives without a reconnect (with the heartbeat on).

## Out of scope

Upload-only mode, PowerSync Cloud (the article leads with it; the repo self-hosts), an ORM, a state-management library, attachments, multiple stores, limiting synced sales to a date window (a `// Production:` comment in the sync config), `synchronous: FULL` (the defaults are kept; the article covers power loss), Expo Go, production hardening.
