import { log } from '../log.ts';

/**
 * Client for Garmin's Personal API (GET only). The long-lived API key is exchanged for a bearer
 * token that lasts up to 24 hours; there are no refresh tokens, so we just exchange the key again.
 * Spec: https://developer.garmin.com/gc-developer-program/personal/swagger-docs/
 */
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
/** Where the user creates a Personal API key. */
export const GARMIN_KEY_PAGE = 'https://connect.garmin.com/app/settings/personalApiToken';
/** Same margin as Garmin's own Python client. */
const REFRESH_MARGIN_MS = 60 * 60 * 1000;
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 200;
const TIMEOUT_MS = 30_000;

/** An error whose message is safe and useful to show to the agent. */
export class GarminError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export interface GarminOptions {
  apiKey: string;
  baseUrl: string;
  fetch?: typeof fetch;
  now?: () => number;
}

export class GarminClient {
  private readonly opts: GarminOptions;
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  private token: { value: string; expires: number } | undefined;
  private exchanging: Promise<string> | undefined;
  /** In memory only: health data is never written to disk. */
  private readonly cache = new Map<string, { value: unknown; expires: number }>();

  constructor(opts: GarminOptions) {
    this.opts = opts;
    this.fetch = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  /** GET a Personal API path. Returns null when Garmin has no data (204 or an empty body). */
  async get(path: string, query: Record<string, string | number | undefined> = {}): Promise<unknown> {
    const url = new URL(path, this.opts.baseUrl);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
    const hit = this.cache.get(url.href);
    if (hit && hit.expires > this.now()) return hit.value;

    let token = await this.bearer();
    let res = await this.request(url, { headers: { accept: 'application/json', authorization: `Bearer ${token}` } });
    if (res.status === 401) {
      // Revoked early. Another request may already have replaced the token.
      if (this.token?.value === token) this.token = undefined;
      token = await this.bearer();
      res = await this.request(url, { headers: { accept: 'application/json', authorization: `Bearer ${token}` } });
    }
    if (!res.ok) throw this.httpError(res, path);
    const body = await res.text();
    let value: unknown = null;
    try {
      if (body.trim()) value = JSON.parse(body);
    } catch {
      throw new GarminError('Garmin returned a response that is not JSON. Try again later.');
    }
    this.cache.delete(url.href);
    if (this.cache.size >= CACHE_MAX) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(url.href, { value, expires: this.now() + CACHE_TTL_MS });
    return value;
  }

  private async bearer(): Promise<string> {
    if (this.token && this.token.expires - this.now() > REFRESH_MARGIN_MS) return this.token.value;
    this.exchanging ??= this.exchange().finally(() => (this.exchanging = undefined));
    return this.exchanging;
  }

  private async exchange(): Promise<string> {
    const res = await this.request(new URL(TOKEN_PATH, this.opts.baseUrl), {
      method: 'POST',
      headers: { accept: '*/*', authorization: `ApiKey ${this.opts.apiKey}` },
    });
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      log.error({ status: res.status }, 'garmin rejected the API key');
      throw new GarminError(
        'Garmin rejected the API key; it has probably expired or been deleted. The user needs to create a new one at ' +
          `${GARMIN_KEY_PAGE}, save it as the server's garmin_api_key setting, and restart the server.`,
        res.status,
      );
    }
    if (!res.ok) throw this.httpError(res, TOKEN_PATH);
    const value = (await res.text()).trim(); // the body is the bare JWT
    this.token = { value, expires: jwtExpiry(value) };
    log.info('garmin access token issued');
    return value;
  }

  private async request(url: URL, init: RequestInit): Promise<Response> {
    try {
      return await this.fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      log.warn({ err, path: url.pathname }, 'garmin request failed');
      throw new GarminError('Could not reach Garmin. Try again in a few minutes.');
    }
  }

  /** Garmin's error bodies are deliberately not passed on. */
  private httpError(res: Response, path: string): GarminError {
    log.warn({ status: res.status, path }, 'garmin returned an error');
    if (res.status === 429) {
      const after = res.headers.get('retry-after');
      return new GarminError(`Garmin is rate limiting requests. Try again ${after ? `after ${after}` : 'later'}; don't retry automatically.`, 429);
    }
    if (res.status === 404) return new GarminError('Garmin has nothing at that id or date.', 404);
    return new GarminError(`Garmin returned HTTP ${res.status}.`, res.status);
  }
}

function jwtExpiry(token: string): number {
  try {
    const { exp } = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as { exp?: unknown };
    if (typeof exp === 'number') return exp * 1000;
  } catch {
    // fall through
  }
  throw new GarminError('Garmin returned an access token in an unexpected format.');
}
