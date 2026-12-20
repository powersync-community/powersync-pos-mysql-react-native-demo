import { column, Schema, Table } from '@powersync/react-native';

// Only the columns the app reads. `id` is implicit. MySQL's DECIMAL money syncs as a number: `real`.
// Production: PowerSync syncs DECIMAL as a number. Do money arithmetic in a decimal type or integer cents.
export const AppSchema = new Schema({
  products: new Table({ sku: column.text, name: column.text, price: column.real }),
  sales: new Table({
    terminal_id: column.text,
    sold_at: column.text,
    total: column.real,
    kind: column.text,
    original_sale_id: column.text,
  }),
  sale_lines: new Table({ sale_id: column.text, product_id: column.text, qty: column.integer, unit_price: column.real }),
});
