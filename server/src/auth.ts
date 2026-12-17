// Stands in for real terminal enrollment: a terminal makes up its ID and asks for a token, and
// the API issues one without questions. A real app only issues tokens to signed-in users.
import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Router, type RequestHandler } from 'express';
import { jwtVerify, SignJWT } from 'jose';

const KID = 'pos-api-1';
const ISSUER = 'pos-api';
// One store: there's no stores table, and every terminal belongs to it.
export const STORE_ID = '11111111-1111-4111-8111-111111111111';

// The signing key is generated on first start and kept in a volume, so tokens survive restarts.
const keyFile = join(process.env.KEYS_DIR ?? 'keys', 'signing-key.pem');
if (!existsSync(keyFile)) {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
}
const privateKey: KeyObject = createPrivateKey(readFileSync(keyFile));
const publicKey = createPublicKey(privateKey);

export const auth = Router();

auth.post('/api/auth/token', async (req, res) => {
  const terminalId = req.body?.terminal_id;
  if (typeof terminalId !== 'string' || terminalId.length === 0 || terminalId.length > 64) {
    res.status(400).json({ error: 'terminal_id is required, at most 64 characters.' });
    return;
  }
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const token = await new SignJWT({ store_id: STORE_ID })
    .setProtectedHeader({ alg: 'RS256', kid: KID })
    .setSubject(terminalId)
    .setIssuer(ISSUER)
    .setAudience(ISSUER)
    .setIssuedAt()
    .setExpirationTime(expiresAt)
    .sign(privateKey);
  res.json({ token, expires_at: new Date(expiresAt * 1000).toISOString(), store_id: STORE_ID });
});

// The public key, for anyone who needs to check the API's tokens.
auth.get('/.well-known/jwks.json', (_req, res) => {
  res.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' }] });
});

export interface Auth {
  terminalId: string;
  storeId: string;
}

// Every other route needs a valid token. The terminal and store come from it.
export const requireAuth: RequestHandler = async (req, res, next) => {
  const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  try {
    if (!token) throw new Error('No token');
    const { payload } = await jwtVerify(token, publicKey, { issuer: ISSUER, audience: ISSUER, algorithms: ['RS256'] });
    res.locals.auth = { terminalId: payload.sub, storeId: payload.store_id } as Auth;
    next();
  } catch {
    res.status(401).json({ error: 'Missing or invalid token.' });
  }
};