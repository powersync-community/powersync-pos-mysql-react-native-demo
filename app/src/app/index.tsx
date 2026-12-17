import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { api, ApiError, type Product, type Sale } from '../lib/api';

const couldNotReach = "Couldn't reach the server. Check your connection and try again.";

export default function Register() {
  const [terminalId, setTerminalId] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [sales, setSales] = useState<Sale[]>([]);
  const [cart, setCart] = useState<Product[]>([]);
  const [banner, setBanner] = useState<string | null>(null);

  useEffect(() => {
    api.terminalId().then(setTerminalId);
    load();
  }, []);

  /** Loads the catalog and recent sales from the API. No cache: on error, the screen keeps what it had. */
  async function load() {
    try {
      setProducts(await api.products());
      setSales(await api.sales());
    } catch (e) {
      showError(e);
    }
  }

  /** A 4xx shows the API's error text; anything else means the request didn't get through. */
  function showError(e: unknown) {
    setBanner(e instanceof ApiError && e.status < 500 ? e.message : couldNotReach);
  }

  async function charge() {
    setBanner(null);
    const items = [...cart];
    try {
      await api.postSale({
        kind: 'sale',
        total: total(items),
        original_sale_id: null,
        lines: grouped(items).map(([p, qty]) => ({ product_id: p.id, qty, unit_price: p.price })),
      });
      setCart([]);
    } catch (e) {
      showError(e); // The cart stays, so the cashier can press Charge again.
      if (!(e instanceof ApiError && e.status < 500)) return;
    }
    await load();
  }

  async function refund(sale: Sale) {
    setBanner(null);
    try {
      await api.postSale({ kind: 'refund', total: sale.total, original_sale_id: sale.id, lines: [] });
    } catch (e) {
      showError(e);
      if (!(e instanceof ApiError && e.status < 500)) return;
    }
    await load();
  }

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <View style={styles.grow}>
          <Text style={styles.title}>Register</Text>
          <Text style={styles.small}>{terminalId}</Text>
        </View>
        <Button
          testID="refresh"
          label="Refresh"
          variant="text"
          onPress={() => {
            setBanner(null);
            load();
          }}
        />
      </View>
      <ScrollView contentContainerStyle={styles.body}>
        {banner && <Banner text={banner} onDismiss={() => setBanner(null)} />}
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
