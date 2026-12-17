# POS Example: MySQL + Node.js/Express (TypeScript) + React Native (Expo)

The companion repo for the PowerSync guide *Migrating a MySQL and React Native (Expo) Point of Sale App to Offline-First*. A coffee-counter point-of-sale app: a terminal shows the catalog, builds a cart, records sales and refunds, and lists the store's recent sales from every terminal.

| Branch | State |
|---|---|
| `main` | The starting point: an **online-only** REST app. MySQL 8.4, an Express API in TypeScript (`mysql2`), an Expo app that calls the API for every read and write. See [SPEC.md](SPEC.md). |
| `powersync-backend` | Adds the PowerSync Service: MySQL binlog/GTID, a replication user, Sync Streams, the API's JWKS for auth, and an idempotent `POST /api/sales`. The `main` app still works. See [SPEC_POWERSYNC_EXISTING_API.md](SPEC_POWERSYNC_EXISTING_API.md). |
| `powersync-expo` | Makes the app offline-first: the PowerSync React Native SDK (OP-SQLite), local reads, writes through the upload queue, a sync status line, and a banner for rejected writes. |

## Prerequisites

- Docker
- Node.js 20+ with Corepack (`corepack enable`), for pnpm
- JDK 17 and the Android SDK with an emulator. The app talks to `10.0.2.2`, the emulator's address for this computer.

## Run it

```bash
cp .env.template .env               # local-development passwords; edit if you like
docker compose up -d --build        # MySQL, the API on :8081 (and on the PowerSync branches, PowerSync on :8090)
cd app && pnpm install --frozen-lockfile
pnpm android                        # expo run:android: builds the development build, installs it, starts Metro
```

It's an Expo development build, not Expo Go. Metro runs on port 8082, because the API has 8081. To build a standalone APK that doesn't need Metro:

```bash
pnpm expo prebuild --platform android
(cd android && ./gradlew assembleRelease)
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

The app makes up a terminal ID on first launch. Every terminal is in the same store.

## The back office

There's no admin UI. Change the catalog with SQL, as root (the password is in `.env`, and the container already has it):

```bash
sql() { docker compose exec -T mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" pos -e "$1"' sh "$1"; }
sql "UPDATE products SET price = 4.75 WHERE sku = 'LATTE'"
sql "UPDATE products SET active = FALSE WHERE sku = 'BAGEL'"
```

On `main` and `powersync-backend`, the app shows these after **Refresh**. On `powersync-expo`, they arrive on their own within a second or so.

To check the API: `scripts/contract-check.sh` (and on the PowerSync branches, `scripts/retry-check.sh`). To start over with an empty database: `docker compose down -v`. Switching from `main` to a PowerSync branch needs that too: `db/powersync.sql` only runs on an empty volume.
