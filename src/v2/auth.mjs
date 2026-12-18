import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const SESSION_COOKIE = 'weft_github_session';
const STATE_COOKIE = 'weft_github_oauth_state';
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const STATE_TTL_SECONDS = 10 * 60;

const clientId = () => String(process.env.LOOM_GITHUB_OAUTH_CLIENT_ID || '').trim();
const clientSecret = () => String(process.env.LOOM_GITHUB_OAUTH_CLIENT_SECRET || '');
const oauthOrigin = () => String(process.env.LOOM_PUBLIC_URL || 'https://loom.mlserver.us.ci').replace(/\/+$/, '');

export function githubOAuthConfigured() {
  return Boolean(clientId() && clientSecret());
}

export function githubOAuthRequired() {
  return process.env.LOOM_REQUIRE_GITHUB_OAUTH === '1' || Boolean(clientId() || clientSecret());
}

function cookie(req, name) {
  const raw = String(req.headers.cookie || '');
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return '';
}

function signature(value) {
  return createHmac('sha256', clientSecret()).update(value).digest();
}

function signedValue(value) {
  const encoded = Buffer.from(value).toString('base64url');
  return encoded + '.' + signature(encoded).toString('base64url');
}

function verifiedValue(token) {
  if (!token || !githubOAuthConfigured()) return null;
  const index = token.lastIndexOf('.');
  if (index < 1) return null;
  const encoded = token.slice(0, index);
  const received = Buffer.from(token.slice(index + 1), 'base64url');
  const expected = signature(encoded);
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;
  try {
    return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function githubSession(req) {
  if (!githubOAuthConfigured()) return null;
  const session = verifiedValue(cookie(req, SESSION_COOKIE));
  if (!session || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now()) return null;
  if (!Number.isSafeInteger(Number(session.id)) || !/^[a-z0-9-]{1,39}$/i.test(String(session.login || ''))) return null;
  return { id: Number(session.id), login: String(session.login), name: String(session.name || '') };
}

export function sessionStatus(req) {
  const user = githubSession(req);
  return {
    configured: githubOAuthConfigured(),
    required: githubOAuthRequired(),
    authenticated: !githubOAuthRequired() || Boolean(user),
    user,
  };
}

export function oauthStateCookie(req, next) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket.encrypted);
  const state = randomBytes(32).toString('base64url');
  return {
    state,
    cookie: STATE_COOKIE + '=' + signedValue(JSON.stringify({ state, next, expiresAt: Date.now() + STATE_TTL_SECONDS * 1000 })) + '; Path=/; Max-Age=' + STATE_TTL_SECONDS +
      '; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : ''),
  };
}

export function verifyOAuthState(req, received) {
  const expected = verifiedValue(cookie(req, STATE_COOKIE));
  const provided = String(received || '');
  if (!expected?.state || expected.expiresAt <= Date.now() || !provided) return null;
  const left = Buffer.from(expected.state);
  const right = Buffer.from(provided);
  return left.length === right.length && timingSafeEqual(left, right) ? expected : null;
}

export function githubSessionCookie(req, user) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket.encrypted);
  const payload = JSON.stringify({
    id: Number(user.id),
    login: String(user.login || ''),
    name: String(user.name || ''),
    expiresAt: Date.now() + SESSION_TTL_SECONDS * 1000,
  });
  return SESSION_COOKIE + '=' + signedValue(payload) + '; Path=/; Max-Age=' + SESSION_TTL_SECONDS +
    '; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '');
}

export function clearOAuthCookies(req) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket.encrypted);
  const suffix = '; Path=/; Max-Age=0; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '');
  return [SESSION_COOKIE + '=' + suffix, STATE_COOKIE + '=' + suffix];
}

export function githubAuthorizationUrl(state) {
  const url = new URL('https://github.com/login/oauth/authorize');
  url.searchParams.set('client_id', clientId());
  url.searchParams.set('redirect_uri', oauthOrigin() + '/api/v2/auth/github/callback');
  url.searchParams.set('scope', 'read:user');
  url.searchParams.set('state', state);
  return url.toString();
}

export async function exchangeGithubCode(code) {
  if (!githubOAuthConfigured()) throw new Error('GitHub OAuth 尚未配置 Client ID 和 Client Secret');
  const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
    signal: AbortSignal.timeout(12000),
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId(),
      client_secret: clientSecret(),
      code,
      redirect_uri: oauthOrigin() + '/api/v2/auth/github/callback',
    }),
  });
  const tokenBody = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || !tokenBody.access_token) {
    throw new Error(tokenBody.error_description || 'GitHub 授权失败');
  }
  const userResponse = await fetch('https://api.github.com/user', {
    signal: AbortSignal.timeout(12000),
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + tokenBody.access_token,
      'User-Agent': 'Weft',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  const user = await userResponse.json().catch(() => ({}));
  if (!userResponse.ok || !Number.isSafeInteger(Number(user.id)) || !user.login) {
    throw new Error('无法读取 GitHub 账号信息');
  }
  return { id: Number(user.id), login: String(user.login), name: String(user.name || '') };
}
