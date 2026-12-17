# Point-of-Sale App: MySQL + Node.js/Express (TypeScript) + React Native (Expo)

## Purpose

A small **online-only** point-of-sale (POS) app:

- **Database:** MySQL 8.4 (Docker)
- **Backend:** Node.js 24 + Express 5 REST API in TypeScript, the `mysql2` driver (no ORM), pnpm
- **App:** React Native with Expo (SDK 58, a development build, not Expo Go), TypeScript, Expo Router, one screen, running in the Android emulator

A terminal (an Android device at the counter) shows the store's catalog, builds a cart, and records a sale. It also lists the store's recent sales, from every terminal, and can refund one. The back office changes prices and takes products off sale with plain SQL against MySQL (no admin UI).

It is deliberately a plain REST app. It has no local database and no offline support. With the network down, the catalog can't load and a sale can't be recorded. A price change only shows after **Refresh**. Keep it that way: these gaps are what the PowerSync branches fix.

The app, its API contract, seed, screens and test IDs come from the shared POS app spec (the content engine's `doc/app/pos.md`); every client must work against every backend. This file is that spec mapped to this stack. It's written for a coding agent: each section ends with acceptance criteria.

### Where this goes next (context only; don't build any of it)

1. **`main` (this spec):** the online-only REST app.
2. **`powersync-backend`** (stacked on `main`): MySQL binlog/GTID and a replication user (`db/powersync.sql`), the PowerSync Service, Sync Streams, and an idempotent `POST /api/sales`. See `SPEC_POWERSYNC_EXISTING_API.md`.
3. **`powersync-expo`** (stacked on `powersync-backend`): local SQLite reads and writes through the upload queue.

Some baseline choices exist only so those branches stay small. They're marked **(for later)**. Don't add anything else in anticipation of PowerSync.

## Repository layout

```
/
├── SPEC.md, README.md
├── .env.template          # Local-development settings; copy to .env (gitignored)
├── .github/dependabot.yml # Bumps the image pins and both npm projects
├── docker-compose.yml     # MySQL + the API
├── db/init.sql            # Schema and seed data (runs on an empty volume)
├── scripts/               # contract-check.sh (the curl checks below), lib.sh (helpers for checks)
├── server/                # Express API (TypeScript), built in Docker
└── app/                   # Expo app (TypeScript); android/ and ios/ are generated, not committed
```

## 1. Database

### docker-compose.yml

- Compose project name `mysql-expo-pos`, so it runs beside other demos (host ports are fixed by the contract, so stop the other POS demos first).
- `mysql`: `mysql:8.4.13`, database `pos`, `./db/init.sql` mounted into `/docker-entrypoint-initdb.d/`, a named volume, a `mysqladmin ping -h 127.0.0.1` healthcheck (TCP, so it isn't healthy during first-run init). **No host port**: the back office uses `docker compose exec mysql mysql …`.
- Users: `root` (password `MYSQL_ROOT_PASSWORD`, for you and the back office) and `pos_api` (password `POS_API_PASSWORD`), which the image creates with all privileges on `pos` and nothing else. The API connects as `pos_api`.
- `server`: built from `server/`, port **8081**, starts once `mysql` is healthy. Its signing key lives in a named volume.
- Every password comes from `.env` (`cp .env.template .env`). Without one, `docker compose up` stops with "Set … in .env" rather than starting with an empty password.

### db/init.sql

```sql
CREATE TABLE products (id CHAR(36) PRIMARY KEY DEFAULT (UUID()), sku, name, price DECIMAL(10,2), active BOOLEAN);
CREATE TABLE sales (id CHAR(36) PRIMARY KEY DEFAULT (UUID()), store_id CHAR(36), terminal_id VARCHAR(64),
                    sold_at DATETIME(3), total DECIMAL(10,2), kind ENUM('sale','refund'), original_sale_id CHAR(36) NULL);
CREATE TABLE sale_lines (id CHAR(36) PRIMARY KEY DEFAULT (UUID()), sale_id, store_id, product_id, qty INT, unit_price DECIMAL(10,2));
```

The MySQL + Kotlin POS repo's `db/init.sql`, copied verbatim:

- `CHAR(36)` UUID keys with `DEFAULT (UUID())`, as many existing MySQL apps have. **(for later)** The device can supply its own IDs as text, and they compare equal to MySQL's.
- `DATETIME(3)` holds **UTC**. The API writes `UTC_TIMESTAMP(3)`.
- `DECIMAL(10,2)` for money, `BOOLEAN` (`TINYINT(1)`) for `active`, `ENUM('sale','refund')` for `kind`.
- Indexes on `sales (store_id, sold_at)`, `sales (original_sale_id)` and `sale_lines (sale_id)`.
- `store_id` is on `sale_lines` as well as `sales`: reporting by store doesn't need a join. **(for later)** It's also the partition key for sync.
- `unit_price` is copied onto the line at sale time. Changing a product's price never changes past sales.
- Seed: 8 products (`LATTE` Latte 4.50, `CAPP` Cappuccino 4.25, `ESP` Espresso 3.00, `DRIP` Drip coffee 2.75, `CROIS` Croissant 3.50, `MUFFIN` Blueberry muffin 3.25, `BAGEL` Bagel 2.95, `OJ` Orange juice 3.95) and one store, `11111111-1111-4111-8111-111111111111`. There's no stores table: the API puts every terminal in that store.

**Acceptance criteria**
- `cp .env.template .env && docker compose up -d --build` on an empty volume creates the three tables and 8 active products.
- `docker compose exec mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" pos -e "SELECT sku, price FROM products"'` lists them.
- Without `.env`, `docker compose up` fails with the "Set MYSQL_ROOT_PASSWORD in .env" message.

## 2. Server (`server/`)

Node.js 24, Express 5, TypeScript compiled with `tsc`, `mysql2` (promise API, a connection pool, no ORM), `jose` for JWTs. Ported from the MongoDB + Flutter POS repo's Express server (routes, auth, error shape), with `mysql2` in place of the MongoDB driver. pnpm 10 via Corepack (`packageManager` in `package.json`), with a committed lockfile installed with `--frozen-lockfile`, a `minimumReleaseAge` of 7 days and no dependency install scripts (`pnpm-workspace.yaml`). JSON is snake_case. Errors are `{ "error": "<message>" }`. One log line per request (method, path, status).

- Pool options: `dateStrings: true` (a `DATETIME(3)` comes back as the stored UTC text, no time-zone conversion), `timezone: 'Z'`, and `allowPublicKeyRetrieval: true` (MySQL 8.4's `caching_sha2_password` over the Compose network, which has no TLS; `// Production:` connect over TLS). `DECIMAL` comes back as a string (`mysql2`'s default); responses convert it with `Number()`.

### Auth

Stands in for real terminal enrollment (say so in a comment). A terminal makes up its ID and asks for a token; the server issues one without questions.

- RS256 tokens, signed with an RSA key generated on first start and kept in `/keys` (a named volume). Key ID `pos-api-1`.
- Claims: `sub` = terminal ID, `store_id` (lowercase, dashed), `iss` = `aud` = `pos-api`, expiry 1 hour.
- `GET /.well-known/jwks.json` (anonymous) publishes the public key. **(for later)** PowerSync checks the API's own tokens against it, so auth doesn't change.
- Every other route except the token route needs `Authorization: Bearer <token>`, else `401`.

### API

| Method & path | Request | Response |
|---|---|---|
| `POST /api/auth/token` | `{ "terminal_id": "…" }` | `200 { "token", "expires_at", "store_id" }`. `400` if `terminal_id` is missing or over 64 characters |
| `GET /.well-known/jwks.json` | | `200` JWKS |
| `GET /api/products` | | `200 [{ id, sku, name, price }]`, active products by name |
| `GET /api/sales` | | `200 [{ id, terminal_id, sold_at, total, kind, original_sale_id, items, refunded }]`: the store's 20 most recent sales and refunds, newest first. `items` = sum of line quantities |
| `POST /api/sales` | `{ "kind": "sale" \| "refund", "total", "original_sale_id", "lines": [{ product_id, qty, unit_price }] }` | `201 { "id" }`. Rules below |

IDs go out as dashed lowercase strings, money as JSON numbers, `sold_at` as ISO-8601 UTC with milliseconds (`2026-12-17T09:11:06.396Z`). Money comes in as JSON numbers; `mysql2` sends them as decimal literals, which MySQL stores in `DECIMAL(10,2)` exactly.

`POST /api/sales`, in one transaction on one pooled connection:

1. The ID from MySQL (`SELECT UUID()`), the store and terminal from the token, `sold_at` from `UTC_TIMESTAMP(3)`. Line IDs from the column default.
2. **A sale is always accepted.** The money has changed hands.
3. **A refund** must name a sale in the same store (`404 "Sale not found."`), locked with `SELECT … FOR UPDATE` so two refunds of the same sale queue up. If that sale already has a refund: `409 { "error": "This sale was already refunded." }`. A refund has no lines.
4. Insert the sale and its lines, and return `201`.

The refund rule must survive both branches. It's the article's example of a business rule that stays on the server.

**Acceptance criteria** (`scripts/contract-check.sh`)

```bash
API=localhost:8081
TOKEN=$(curl -s $API/api/auth/token -H 'content-type: application/json' -d '{"terminal_id":"t1"}' | jq -r .token)
AUTH="Authorization: Bearer $TOKEN"
curl -s -o /dev/null -w '%{http_code}\n' $API/api/products                         # 401
curl -s $API/.well-known/jwks.json | jq -r '.keys[0].kid'                           # pos-api-1
curl -s $API/api/products -H "$AUTH" | jq length                                    # 8
P=$(curl -s $API/api/products -H "$AUTH" | jq -r '.[0].id')
SALE=$(curl -s $API/api/sales -H "$AUTH" -H 'content-type: application/json' \
  -d "{\"kind\":\"sale\",\"total\":9.0,\"lines\":[{\"product_id\":\"$P\",\"qty\":2,\"unit_price\":4.5}]}" | jq -r .id)
curl -s $API/api/sales -H "$AUTH" | jq -c '.[0] | {items, total, refunded}'        # 2, 9.0, false
refund() { curl -s -o /dev/null -w '%{http_code}\n' $API/api/sales -H "$AUTH" -H 'content-type: application/json' \
  -d "{\"kind\":\"refund\",\"total\":9.0,\"original_sale_id\":\"$SALE\",\"lines\":[]}"; }
refund                                                                               # 201
refund                                                                               # 409
```

- The token header has `"alg":"RS256","kid":"pos-api-1"`; the payload has `sub`, `store_id`, `aud` = `pos-api`.
- Restarting the server keeps the key: old tokens still work.
- Five concurrent refunds of one sale: one `201`, four `409`, one refund row. An unknown sale: `404`.
- In MySQL, a stored sale has a `CHAR(36)` ID from `UUID()`, `sold_at` in UTC and exact `DECIMAL` money (3 × 2.95 = 8.85).

## 3. App (`app/`)

Expo SDK 58 (React Native 0.88, React 19.3), TypeScript, Expo Router with one screen (`src/app/index.tsx`). Plain hooks: `fetch` + `useState`/`useEffect`, no state or data-fetching library. `@react-native-async-storage/async-storage` for the terminal ID. No local database and no caching: the screen shows what the API last returned. Package `com.example.pos`.

- **Development build** (`pnpm android` = `expo run:android --port 8082`), not Expo Go. Metro runs on **8082** because the API holds 8081 (the contract's port). `android/` and `ios/` are generated by `expo prebuild` (Continuous Native Generation) and gitignored. For tests, a release APK (`cd app/android && ./gradlew assembleRelease`) embeds the JS bundle, so it runs without Metro.
- pnpm 10 with the server's supply-chain settings (`minimumReleaseAge`, no install scripts, committed lockfile) plus `nodeLinker: hoisted` (`app/pnpm-workspace.yaml`), as Expo's own pnpm setup does: React Native's autolinking expects a flat `node_modules`.
- `API_URL = 'http://10.0.2.2:8081'` (the emulator's address for the host) in `src/lib/api.ts`. Cleartext HTTP: Expo's debug builds allow it already; `app.json` turns it on for release builds too (`expo-build-properties`, `android.usesCleartextTraffic`). Production: HTTPS only, and drop that setting.
- **Identity:** on first launch, make up a terminal ID (`terminal-` + 4 hex characters), keep it in AsyncStorage. Fetch a token on first use, keep it in memory, and on `401` fetch a new one and retry once. Keep every API call in one object, `api` (`src/lib/api.ts`): non-2xx responses throw `ApiError(status, error text)`; network errors and the 10-second timeout propagate as they are. **(for later)** The upload code calls it.

### The screen

- **Header:** "Register", the terminal ID, and a **Refresh** button.
- **Banner** (dismissable): errors, see below.
- **Catalog:** each active product with its price. Tapping one adds it to the cart.
- **Cart:** the lines, the total, **Charge $X** and **Clear**. Charge records the sale with each line's current price; the total is the sum of the lines, rounded to cents.
- **Recent sales:** the store's sales and refunds from every terminal: time, terminal, item count and total. A sale that isn't refunded has a **Refund** button.
- Loads on start, after each write, and on Refresh. **No polling**: a back-office price change only shows after Refresh. That's the baseline's pain point, so don't fix it.
- Test IDs with `testID`, which React Native exposes as the view's `resource-id` in `uiautomator dump`: `product-<sku>`, `cart`, `charge`, `clear`, `refresh`, `sale-<first 8 of id>`, `refund-<first 8 of id>`, `banner`. Container views with a `testID` set `collapsable={false}` so React Native doesn't flatten them away.

### Errors and offline (deliberate baseline behavior)

- No network, a timeout or a 5xx: banner *"Couldn't reach the server. Check your connection and try again."* **Keep the cart**, so the cashier can press Charge again. Nothing is queued or retried.
- A 4xx: the banner shows the server's `error` text (e.g. *"This sale was already refunded."*), then the screen reloads.
- With the server stopped, launching the app shows the banner and an empty catalog.

**Acceptance criteria** (emulator, stack running; release APK installed with `adb install -r`)
- First launch shows 8 products and the terminal ID.
- Add 2 Lattes and a Croissant, Charge: the cart clears and the sale shows at the top of Recent sales with 3 items.
- Refund it: it shows as refunded, with the refund above it.
- Change a price with SQL: the app shows the old price until Refresh.
- Two emulators: a sale on one shows on the other after Refresh. Refunding the same sale on both: the second gets the 409 banner.
- Stop the server, Charge: the banner appears and the cart stays. Start it, Charge again: it works.

## 4. README.md

Short: prerequisites (Docker, Node 20+ with Corepack, JDK 17, the Android SDK and an emulator), `cp .env.template .env`, `docker compose up -d --build`, build and run the app, back-office SQL examples.

## Out of scope (deliberately)

- Offline support of any kind: local database, cache, outbox, retries, polling.
- Client-generated IDs and device timestamps.
- Real enrollment and sign-in, more than one store, a stores table, staff accounts, tax, discounts, payments, receipts, partial refunds.
- An admin UI. SQL is the back office.
- Tests, CI, production configuration (HTTPS, secrets, key rotation).
- Any MySQL feature beyond plain tables.
- iOS (the app should build for it, but only Android is tested).
