import { PowerSyncDatabase, type Authenticator } from '@powersync/react-native';

import { api } from './api';
import { AppSchema } from './schema';
import { uploadSale } from './uploader';

/** The PowerSync Service as the Android emulator sees this computer. No trailing slash. */
export const POWERSYNC_URL = 'http://10.0.2.2:8090';

export const db = new PowerSyncDatabase({ schema: AppSchema, database: { dbFilename: 'pos.db' } });

/** Gives PowerSync the API's own token. The PowerSync Service checks it against the API's JWKS. */
const authenticator: Authenticator = {
  // Cached in `api`: calls the API on first use and after invalidateCredentials().
  resolveCredentials: () => api.token(),
  // The client SDK calls this when the token is about to expire, or the PowerSync Service rejected it.
  invalidateCredentials: () => api.clearToken(),
};

export function startSync() {
  // Works offline too. The client SDK keeps retrying in the background, so don't wait for it.
  // Production: on a fresh install with no network, the catalog is empty until the first sync.
  // Await db.waitForFirstSync(), or show a syncing state until status.hasSynced is true.
  db.connect({ powerSyncEndpoint: POWERSYNC_URL, authenticator, upload: uploadSale })
    .catch((e) => console.warn('PowerSync connect', e));
}
