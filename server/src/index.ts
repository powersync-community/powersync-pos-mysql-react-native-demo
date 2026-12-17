import express, { type ErrorRequestHandler } from 'express';
import mysql, { type RowDataPacket } from 'mysql2/promise';
import { auth, requireAuth, type Auth } from './auth.js';

const pool = mysql.createPool({
  host: process.env.MYSQL_HOST ?? 'localhost',
  user: process.env.MYSQL_USER,
  password: process.env.MYSQL_PASSWORD,
  database: process.env.MYSQL_DATABASE ?? 'pos',
  dateStrings: true, // DATETIME(3) comes back as the stored UTC text, with no time-zone conversion
  timezone: 'Z',
  // Local development: the Compose network has no TLS. Production: connect over TLS (the ssl option) instead.
  allowPublicKeyRetrieval: true,
});

// '2026-12-16 10:34:39.254' (UTC in MySQL) → '2026-12-16T10:34:39.254Z'
const iso = (datetime: string) => datetime.replace(' ', 'T') + 'Z';

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  res.on('finish', () => console.log(`${req.method} ${req.originalUrl} ${res.statusCode}`));
  next();
});
app.use(auth);

app.get('/api/products', requireAuth, async (_req, res) => {
  const [rows] = await pool.query<RowDataPacket[]>('SELECT id, sku, name, price FROM products WHERE active ORDER BY name');
  res.json(rows.map((p) => ({ id: p.id, sku: p.sku, name: p.name, price: Number(p.price) })));
});

app.get('/api/sales', requireAuth, async (_req, res) => {
  const { storeId } = res.locals.auth as Auth;
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT s.id, s.terminal_id, s.sold_at, s.total, s.kind, s.original_sale_id,
            (SELECT COALESCE(SUM(l.qty), 0) FROM sale_lines l WHERE l.sale_id = s.id) AS items,
            EXISTS (SELECT 1 FROM sales r WHERE r.original_sale_id = s.id) AS refunded
     FROM sales s WHERE s.store_id = ? ORDER BY s.sold_at DESC LIMIT 20`,
    [storeId],
  );
  res.json(rows.map((s) => ({
    id: s.id,
    terminal_id: s.terminal_id,
    sold_at: iso(s.sold_at),
    total: Number(s.total),
    kind: s.kind,
    original_sale_id: s.original_sale_id,
    items: Number(s.items),
    refunded: s.refunded === 1,
  })));
});

app.post('/api/sales', requireAuth, async (req, res) => {
  const { kind = 'sale', total, original_sale_id, lines = [] } = req.body;
  const { terminalId, storeId } = res.locals.auth as Auth;
  // Production: validate the request (kind, lines, quantities, and a refund's total against the sale).
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    if (kind === 'refund') {
      // FOR UPDATE locks the original sale, so two refunds of it queue here instead of both passing the check.
      const [orig] = await conn.query<RowDataPacket[]>(
        'SELECT id FROM sales WHERE id = ? AND store_id = ? FOR UPDATE', [original_sale_id, storeId]);
      if (!orig.length) {
        await conn.rollback();
        res.status(404).json({ error: 'Sale not found.' });
        return;
      }
      const [refunds] = await conn.query<RowDataPacket[]>(
        'SELECT 1 FROM sales WHERE original_sale_id = ? LIMIT 1', [original_sale_id]);
      if (refunds.length) {
        await conn.rollback();
        res.status(409).json({ error: 'This sale was already refunded.' });
        return;
      }
    }
    const [[{ id }]] = await conn.query<RowDataPacket[]>('SELECT UUID() AS id');
    await conn.query(
      'INSERT INTO sales (id, store_id, terminal_id, sold_at, total, kind, original_sale_id) VALUES (?, ?, ?, UTC_TIMESTAMP(3), ?, ?, ?)',
      [id, storeId, terminalId, total, kind, original_sale_id ?? null],
    );
    for (const l of lines) {
      await conn.query(
        'INSERT INTO sale_lines (sale_id, store_id, product_id, qty, unit_price) VALUES (?, ?, ?, ?, ?)',
        [id, storeId, l.product_id, l.qty, l.unit_price],
      );
    }
    await conn.commit();
    res.status(201).json({ id });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
});

const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err.status && err.status < 500) { // e.g. a malformed JSON body
    res.status(err.status).json({ error: err.message });
    return;
  }
  console.error(err);
  res.status(500).json({ error: 'Something went wrong.' });
};
app.use(onError);

app.listen(8081, () => console.log('POS API listening on :8081'));
