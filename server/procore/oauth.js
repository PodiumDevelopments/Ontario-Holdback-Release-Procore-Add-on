// Procore OAuth 2.0 Authorization Code grant (https://developers.procore.com/documentation/oauth-auth-grant-flow).
// The client secret never leaves this server.

export function authorizeUrl(config, state) {
  const u = new URL(config.loginUrl + '/oauth/authorize');
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', config.clientId);
  u.searchParams.set('redirect_uri', config.redirectUri);
  u.searchParams.set('state', state);
  return u.toString();
}

async function tokenRequest(config, params) {
  const body = new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, redirect_uri: config.redirectUri, ...params });
  const res = await fetch(config.loginUrl + '/oauth/token', { method: 'POST', body, headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Procore token request failed (${res.status})`);
  const t = await res.json();
  // Access tokens last 1.5 hours; every refresh returns a new refresh token and invalidates the old one.
  return { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: Date.now() + (Number(t.expires_in) || 5400) * 1000 };
}

export const exchangeCode = (config, code) => tokenRequest(config, { grant_type: 'authorization_code', code });
export const refreshTokens = (config, refreshToken) => tokenRequest(config, { grant_type: 'refresh_token', refresh_token: refreshToken });

export async function revokeToken(config, token) {
  const body = new URLSearchParams({ token, client_id: config.clientId, client_secret: config.clientSecret });
  await fetch(config.loginUrl + '/oauth/revoke', { method: 'POST', body }).catch(() => {});
}
