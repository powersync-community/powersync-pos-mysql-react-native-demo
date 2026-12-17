import { useQuery, useStatus } from '@powersync/react-native';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { api } from '../lib/api';
import { db } from '../lib/powersync';
import { rejections } from '../lib/uploader';

interface Product {
  id: string;
  sku: string;
  name: string;
  price: number;
}

interface Sale {
  id: string;
  terminal_id: string;
  sold_at: string;
  total: number;
  kind: 'sale' | 'refund';
  original_sale_id: string | null;
  items: number;
  refunded: number;
}

/** The same shape as the API's GET /api/sales: the 20 most recent sales and refunds. */
const recentSalesSql = `
SELECT s.id, s.terminal_id, s.sold_at, s.total, s.kind, s.original_sale_id,
       (SELECT COALESCE(SUM(l.qty), 0) FROM sale_lines l WHERE l.sale_id = s.id) AS items,
       EXISTS (SELECT 1 FROM sales r WHERE r.original_sale_id = s.id) AS refunded
FROM sales s ORDER BY s.sold_at DESC LIMIT 20`;

export default function Register() {
  const [terminalId, setTerminalId] = useState('');
  const [cart, setCart] = useState<Product[]>([]);
  // Watched queries: they re-run when a table they read changes, locally or from a sync.
  const { data: products } = useQuery<Product>('SELECT id, sku, name, price FROM products ORDER BY name');
  const { data: sales } = useQuery<Sale>(recentSalesSql);
  const banner = useSyncExternalStore(rejections.subscribe, rejections.get);

  useEffect(() => {
    api.terminalId().then(setTerminalId);
  }, []);

  /** Records the sale locally, in one transaction. PowerSync uploads it when it can. */
  async function charge() {
    const items = [...cart];
    await db.writeTransaction(async (tx) => {
      const { id: saleId } = await tx.get<{ id: string }>('SELECT uuid() AS id');
      await tx.execute(
        "INSERT INTO sales (id, terminal_id, sold_at, total, kind) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?, 'sale')",
        [saleId, terminalId, total(items)],
      );
      for (const [product, qty] of grouped(items)) {
        await tx.execute(
          'INSERT INTO sale_lines (id, sale_id, product_id, qty, unit_price) VALUES (uuid(), ?, ?, ?, ?)',
          [saleId, product.id, qty, product.price],
        );
      }
    });
    setCart([]); // after the commit, so a failed write keeps the cart
  }

  async function refund(sale: Sale) {
    await db.execute(
      "INSERT INTO sales (id, terminal_id, sold_at, total, kind, original_sale_id) VALUES (uuid(), ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?, 'refund', ?)",
      [terminalId, sale.total, sale.id],
    );
  }

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <View style={styles.grow}>
          <Text style={styles.title}>Register</Text>
          <Text style={styles.small}>{terminalId}</Text>
          <SyncStatusLine />
        </View>
      </View>
      <ScrollView contentContainerStyle={styles.body}>
        {banner && <Banner text={banner} onDismiss={() => rejections.set(null)} />}
        <Text style={styles.heading}>Catalog</Text>
        <View style={styles.wrap}>
          {products.map((p) => (
            <Button
              key={p.id}
              testID={`product-${p.sku}`}
              label={`${p.name} ${money(p.price)}`}
              variant="outlined"
              onPress={() => setCart((c) => [...c, p])}
            />
          ))}
        </View>
        <View testID="cart" collapsable={false} style={styles.card}>
          <Text style={styles.heading}>Cart</Text>
          {cart.length === 0 && <Text>Tap a product to add it.</Text>}
          {grouped(cart).map(([p, qty]) => (
            <Text key={p.id}>{`${qty} × ${p.name}  ${money(p.price * qty)}`}</Text>
          ))}
          <View style={styles.row}>
            <View style={styles.grow}>
              <Button testID="charge" label={`Charge ${money(total(cart))}`} disabled={cart.length === 0} onPress={charge} />
            </View>
            <Button testID="clear" label="Clear" variant="outlined" disabled={cart.length === 0} onPress={() => setCart([])} />
          </View>
        </View>
        <Text style={styles.heading}>Recent sales</Text>
        {sales.map((s) => (
          <SaleRow key={s.id} sale={s} onRefund={() => refund(s)} />
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

/** The sum of the lines that get stored (each line's current price × qty), rounded to cents. */
function total(items: Product[]) {
  return Math.round(grouped(items).reduce((sum, [p, qty]) => sum + p.price * qty, 0) * 100) / 100;
}

/** Each product with its quantity, in the order first added. */
function grouped(items: Product[]): [Product, number][] {
  const lines = new Map<string, [Product, number]>();
  for (const p of items) lines.set(p.id, [p, (lines.get(p.id)?.[1] ?? 0) + 1]);
  return [...lines.values()];
}

/** "Offline." / "Offline. Changes pending." / "Changes pending." (connected, but uploads failing), or nothing. */
function SyncStatusLine() {
  const { connected } = useStatus();
  const { data } = useQuery<{ pending: number }>('SELECT EXISTS (SELECT 1 FROM ps_crud) AS pending');
  const pending = data[0]?.pending === 1;
  const text = !connected ? (pending ? 'Offline. Changes pending.' : 'Offline.') : pending ? 'Changes pending.' : null;
  return text && <Text testID="sync_status" style={styles.small}>{text}</Text>;
}

const money = (v: number) => `$${v.toFixed(2)}`;

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour12: false });

function SaleRow({ sale, onRefund }: { sale: Sale; onRefund: () => void }) {
  const short = sale.id.slice(0, 8);
  const isRefund = sale.kind === 'refund';
  return (
    <View testID={`sale-${short}`} collapsable={false} style={styles.saleRow}>
      <View style={styles.grow}>
        <Text>{isRefund ? `Refund  -${money(sale.total)}` : `${sale.items} ${sale.items === 1 ? 'item' : 'items'}  ${money(sale.total)}`}</Text>
        <Text style={styles.small}>{`${time(sale.sold_at)}  ${sale.terminal_id}`}</Text>
      </View>
      {isRefund ? null : sale.refunded ? (
        <Text style={styles.small}>Refunded</Text>
      ) : (
        <Button testID={`refund-${short}`} label="Refund" variant="outlined" onPress={onRefund} />
      )}
    </View>
  );
}

function Banner({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return (
    <View testID="banner" collapsable={false} style={styles.banner}>
      <Text style={[styles.grow, styles.bannerText]}>{text}</Text>
      <Button label="Dismiss" variant="text" onPress={onDismiss} />
    </View>
  );
}

function Button({ label, onPress, testID, disabled, variant = 'filled' }: {
  label: string;
  onPress: () => void;
  testID?: string;
  disabled?: boolean;
  variant?: 'filled' | 'outlined' | 'text';
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, styles[variant], disabled && styles.disabled]}
    >
      <Text style={variant === 'filled' ? styles.filledLabel : styles.label}>{label}</Text>
    </Pressable>
  );
}

const brown = '#6d4c41';

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#fffbf8' },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 8, backgroundColor: '#f3e9e4' },
  title: { fontSize: 22 },
  small: { fontSize: 13, color: '#5d4037' },
  body: { padding: 12, gap: 12 },
  heading: { fontSize: 16, fontWeight: '600' },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  row: { flexDirection: 'row', gap: 8, marginTop: 8 },
  grow: { flex: 1 },
  card: { padding: 12, borderRadius: 12, backgroundColor: '#f7efeb', gap: 4 },
  saleRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 4 },
  banner: { flexDirection: 'row', alignItems: 'center', paddingLeft: 12, borderRadius: 12, backgroundColor: '#ffdad6' },
  bannerText: { color: '#410002' },
  button: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 20, alignItems: 'center' },
  filled: { backgroundColor: brown },
  outlined: { borderWidth: 1, borderColor: '#a1887f' },
  text: {},
  disabled: { opacity: 0.4 },
  label: { color: brown },
  filledLabel: { color: 'white' },
});
