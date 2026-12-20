import AsyncStorage from '@react-native-async-storage/async-storage';

/** The API as the Android emulator sees this computer. */
export const API_URL = 'http://10.0.2.2:8081';

/** A 4xx or 5xx from the API, with its `error` text. */
export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** A sale or refund for POST /api/sales. Money as a decimal string. */
export interface NewSale {
  id: string;
  kind: 'sale' | 'refund';
  sold_at: string;
  total: string;
  original_sale_id: string | null;
  lines: { id: string; product_id: string; qty: number; unit_price: string }[];
}

/** Every call to the API. Network errors and timeouts propagate as they are. */
class Api {
  private id?: Promise<string>;
  private cachedToken?: string;

  /** The terminal makes up its ID on first launch and keeps it. */
  terminalId(): Promise<string> {
    this.id ??= (async () => {
      let id = await AsyncStorage.getItem('terminal_id');
      if (!id) {
        id = 'terminal-' + Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
        await AsyncStorage.setItem('terminal_id', id);
      }
      return id;
    })();
    return this.id;
  }

  /** The API's token, fetched on first use and kept in memory. */
  async token(): Promise<string> {
    this.cachedToken ??= await this.fetchToken();
    return this.cachedToken;
  }

  clearToken() {
    this.cachedToken = undefined;
  }

  private async fetchToken(): Promise<string> {
    const res = await this.request('POST', '/api/auth/token', { terminal_id: await this.terminalId() });
    return res.token;
  }

  async postSale(sale: NewSale): Promise<void> {
    await this.send('POST', '/api/sales', sale);
  }

  /** Sends a request with the token. On 401, fetches a new token and retries once. */
  private async send(method: string, path: string, body?: unknown) {
    try {
      return await this.request(method, path, body, await this.token());
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) throw e;
      this.clearToken();
      return this.request(method, path, body, await this.token());
    }
  }

  private async request(method: string, path: string, body?: unknown, token?: string) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(API_URL + path, {
        method,
        headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      const json = await res.json().catch(() => null); // e.g. an empty body, or a proxy's HTML error page
      if (!res.ok) throw new ApiError(res.status, json?.error ?? `HTTP ${res.status}`);
      return json;
    } finally {
      clearTimeout(timeout);
    }
  }
}

export const api = new Api();
