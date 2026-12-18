import type { MutationUploader } from '@powersync/react-native';

import { api, ApiError } from './api';

/** The latest rejected write, for the banner. */
// Production: this is lost on restart.
let rejection: string | null = null;
const listeners = new Set<() => void>();
export const rejections = {
  get: () => rejection,
  set(message: string | null) {
    rejection = message;
    listeners.forEach((listener) => listener());
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

// opData holds a JS number for a `real` column: send money as an exact 2-decimal string.
const money = (v: number) => v.toFixed(2);

/** Uploads each local transaction (a sale or refund, plus its lines) through the existing POST /api/sales. */
export const uploadSale: MutationUploader = async ({ database }) => {
  const tx = await database.getNextCrudTransaction();
  if (!tx) return;
  const saleEntry = tx.crud.find((e) => e.table === 'sales')!; // the app only inserts sales
  const sale = saleEntry.opData!;
  try {
    await api.postSale({
      id: saleEntry.id,
      kind: sale.kind,
      sold_at: sale.sold_at,
      total: money(sale.total),
      original_sale_id: sale.original_sale_id ?? null,
      lines: tx.crud
        .filter((e) => e.table === 'sale_lines')
        .map((l) => ({ id: l.id, product_id: l.opData!.product_id, qty: l.opData!.qty, unit_price: money(l.opData!.unit_price) })),
    });
  } catch (e) {
    // Network errors, timeouts, 401 (api already retried with a new token), 408, 429 and 5xx: throw,
    // so the transaction stays queued and the client SDK retries it.
    if (!(e instanceof ApiError) || e.status === 401 || e.status === 408 || e.status === 429 || e.status >= 500) throw e;
    // Any other 4xx: rejected and removed from the queue. Show it, then complete.
    // Production: treat a 4xx as a rejection only if it carries the backend API's own error body. Retry any other 4xx.
    // Production: keep rejected writes (a local-only table, or a dead-letter table on the server) so none is lost silently.
    rejections.set(`${sale.kind === 'refund' ? 'Refund' : 'Sale'} not saved. ${e.message}`);
  }
  // Production: complete only when the response is the API's own (for example, it echoes the sale's ID). HTTPS removes most of this risk.
  // Production: complete() also removes any entry in the transaction that wasn't sent. Send or reject each one.
  await tx.complete();
};
