// Procore REST client for one signed-in user: refreshes tokens, follows pagination, respects rate limits.
// Rate-limit handling follows https://developers.procore.com/documentation/rate-limit-handling.
import { refreshTokens } from './oauth.js';

const SPIKE_WINDOW_SECONDS = 10;
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class ProcoreError extends Error {
  constructor(status, path, detail = '') {
    super(`Procore returned ${status} for ${path}${detail ? ': ' + detail : ''}`);
    this.status = status; this.detail = detail;
  }
}

/** Procore's own error text from a failed response ({ message } / { error } / { errors }), shortened. */
async function errorDetail(res) {
  const text = await res.text().catch(() => '');
  let msg = text;
  try { const j = JSON.parse(text); msg = j.message || j.error || j.errors || j.reason || ''; } catch {}
  if (typeof msg !== 'string') msg = JSON.stringify(msg);
  return msg.replace(/\s+/g, ' ').trim().slice(0, 300);
}

// Procore counts requests per user, so pauses are shared per user across requests.
const pausedUntil = new Map();

export class ProcoreClient {
  /**
   * @param {object} config            server config (apiUrl, clientId, …)
   * @param {object} tokens            { accessToken, refreshToken, expiresAt }
   * @param {(tokens) => void} onTokens called whenever tokens are refreshed, so they can be saved
   * @param {string|number} userKey    identifies the user for rate-limit pauses
   */
  constructor(config, tokens, onTokens, userKey) {
    Object.assign(this, { config, tokens, onTokens, userKey: String(userKey) });
    this.refreshing = null;
  }

  async accessToken(force = false) {
    if (!force && this.tokens.expiresAt - Date.now() > 60_000) return this.tokens.accessToken;
    // One refresh at a time: the old refresh token stops working as soon as it is used.
    this.refreshing ||= refreshTokens(this.config, this.tokens.refreshToken)
      .then(t => { this.tokens = t; this.onTokens(t); return t.accessToken; })
      .finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  /** GET a Procore path. Returns { body, headers }. */
  async get(path, params = {}, companyId) {
    const url = new URL(path, this.config.apiUrl);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
    for (let attempt = 0; ; attempt++) {
      await sleep(Math.max(0, (pausedUntil.get(this.userKey) || 0) - Date.now()));
      const headers = { Authorization: 'Bearer ' + await this.accessToken(), Accept: 'application/json' };
      if (companyId) headers['Procore-Company-Id'] = String(companyId);
      const res = await fetch(url, { headers });

      if (res.status === 401 && attempt === 0) { await this.accessToken(true); continue; }   // expired early: refresh once
      if (res.status === 503 && attempt < 3) { await sleep((Number(res.headers.get('Retry-After')) || 1) * 1000); continue; }
      const limit = readRateLimit(res);
      if (res.status === 429 || (limit && limit.remaining === 0)) {
        const wait = ((limit ? limit.secondsToReset : SPIKE_WINDOW_SECONDS) + Math.random()) * 1000;
        pausedUntil.set(this.userKey, Math.max(pausedUntil.get(this.userKey) || 0, Date.now() + wait));
        if (res.status === 429 && attempt < 3) continue;
      }
      if (!res.ok) throw new ProcoreError(res.status, url.pathname, await errorDetail(res));
      return { body: await res.json(), headers: res.headers };
    }
  }

  /** GET every page of a list endpoint. Handles plain arrays (v1) and { data: [...] } (v2). */
  async getAll(path, params = {}, companyId, perPage = 100) {
    const all = [];
    for (let page = 1; page < 1000; page++) {
      const { body, headers } = await this.get(path, { ...params, page, per_page: perPage }, companyId);
      const rows = Array.isArray(body) ? body : (body && body.data) || [];
      all.push(...rows);
      const total = Number(headers.get('Total'));
      if (rows.length < perPage || (total && all.length >= total)) break;
    }
    return all;
  }
}

function readRateLimit(res) {
  const remaining = res.headers.get('X-Rate-Limit-Remaining');
  const reset = res.headers.get('X-Rate-Limit-Reset');
  if (remaining === null || reset === null) return null;
  const now = Date.parse(res.headers.get('Date')) / 1000 || Date.now() / 1000;
  return { remaining: Number(remaining), secondsToReset: Math.max(0, Number(reset) - now) };
}
