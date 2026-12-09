const SESSION_COOKIE = '__Host-onestep-session';
const NONCE_COOKIE = '__Host-onestep-google';
const SESSION_TTL = 30 * 24 * 60 * 60;
const NONCE_TTL = 10 * 60;
const GOOGLE_KEYS_URL = 'https://www.googleapis.com/oauth2/v3/certs';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const now = () => Math.floor(Date.now() / 1000);
const encode = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const decode = text => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
const randomToken = () => encode(crypto.getRandomValues(new Uint8Array(32)));
const tokenHash = async token => encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(token))));

function json(value, status = 200, cookies = []) {
  const headers = new Headers({'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'});
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return Response.json(value, {status, headers});
}

const error = (message, status) => json({error: message}, status);

function cookieValue(request, name) {
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const cookie = part.trim();
    if (cookie.startsWith(name + '=')) return cookie.slice(name.length + 1);
  }
  return '';
}

const cookie = (name, value, maxAge) =>
  `${name}=${value}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Lax`;

function sessionToken(request) {
  const value = cookieValue(request, SESSION_COOKIE);
  return /^[\w-]{43}$/.test(value) ? value : '';
}

async function session(request, db) {
  const token = sessionToken(request);
  if (!token) return null;
  return db.prepare('SELECT subject, email FROM account_sessions WHERE token_hash = ? AND expires_at > ?')
    .bind(await tokenHash(token), now()).first();
}

async function readJson(request) {
  try {
    if (!request.headers.get('Content-Type')?.startsWith('application/json')) return null;
    const raw = await request.text();
    return raw.length <= 16384 ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function verifyGoogleCredential(credential, clientId, nonce) {
  if (typeof credential !== 'string' || credential.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(credential)) return null;
  const [headerPart, payloadPart, signature] = credential.split('.');
  const header = JSON.parse(decoder.decode(decode(headerPart)));
  const claims = JSON.parse(decoder.decode(decode(payloadPart)));
  const time = now();
  if (header?.alg !== 'RS256' || typeof header.kid !== 'string') return null;
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(claims?.iss) ||
      claims.aud !== clientId || (claims.azp !== undefined && claims.azp !== clientId) ||
      !Number.isInteger(claims.exp) || claims.exp <= time ||
      !Number.isInteger(claims.iat) || claims.iat > time + 60 ||
      claims.nonce !== nonce || typeof claims.sub !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(claims.sub)) return null;

  const response = await fetch(GOOGLE_KEYS_URL, {signal: AbortSignal.timeout(7000)});
  if (!response.ok) throw new Error('Google verification keys unavailable');
  const keys = (await response.json()).keys;
  const jwk = keys?.find(key => key.kid === header.kid && key.kty === 'RSA' && (!key.alg || key.alg === 'RS256'));
  if (!jwk) return null;
  const algorithm = {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'};
  const key = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify']);
  const valid = await crypto.subtle.verify(algorithm, key, decode(signature), encoder.encode(`${headerPart}.${payloadPart}`));
  if (!valid) return null;
  const email = claims.email_verified === true && typeof claims.email === 'string' && claims.email.length <= 254 ? claims.email : '';
  return {subject: claims.sub, email};
}

async function signIn(request, env) {
  const clearNonce = cookie(NONCE_COOKIE, '', 0);
  const challengeToken = cookieValue(request, NONCE_COOKIE);
  const challenge = /^[\w-]{43}$/.test(challengeToken)
    ? await env.DB.prepare('DELETE FROM account_login_challenges WHERE token_hash = ? AND expires_at > ? RETURNING nonce')
      .bind(await tokenHash(challengeToken), now()).first()
    : null;
  if (!challenge) return json({error: '로그인 시간이 지났어요. 내 숙소를 다시 열어 주세요.'}, 400, [clearNonce]);
  const payload = await readJson(request);
  let identity;
  try {
    identity = await verifyGoogleCredential(payload?.credential, env.GOOGLE_CLIENT_ID, challenge.nonce);
  } catch (failure) {
    if (failure instanceof SyntaxError || failure.name === 'InvalidCharacterError') {
      return json({error: '구글 로그인 응답을 확인하지 못했어요.'}, 400, [clearNonce]);
    }
    return json({error: '구글 로그인에 연결하지 못했어요. 다시 시도해 주세요.'}, 502, [clearNonce]);
  }
  if (!identity) return json({error: '구글 로그인 응답을 확인하지 못했어요.'}, 401, [clearNonce]);

  const token = randomToken();
  const previous = sessionToken(request);
  const time = now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM account_sessions WHERE expires_at <= ? OR token_hash = ?')
      .bind(time, previous ? await tokenHash(previous) : ''),
    env.DB.prepare('INSERT INTO account_sessions (token_hash, subject, email, expires_at) VALUES (?, ?, ?, ?)')
      .bind(await tokenHash(token), identity.subject, identity.email, time + SESSION_TTL)
  ]);
  return json({email: identity.email}, 200, [clearNonce, cookie(SESSION_COOKIE, token, SESSION_TTL)]);
}

async function signOut(request, db) {
  const token = sessionToken(request);
  if (token) await db.prepare('DELETE FROM account_sessions WHERE token_hash = ?').bind(await tokenHash(token)).run();
  return json({}, 200, [cookie(SESSION_COOKIE, '', 0), cookie(NONCE_COOKIE, '', 0)]);
}

async function listLodgings(db, owner) {
  const result = await db.prepare('SELECT id, name, address, lat, lon FROM account_lodgings WHERE owner = ? ORDER BY added_at DESC, id')
    .bind(owner).all();
  return json({lodgings: result.results});
}

async function addLodging(request, db, owner) {
  const payload = await readJson(request);
  const name = typeof payload?.name === 'string' ? payload.name.trim() : '';
  const address = typeof payload?.address === 'string' ? payload.address.trim() : '';
  const {lat, lon} = payload || {};
  if (!name || name.length > 250) return error('숙소 이름을 1~250자로 입력해 주세요.', 400);
  if (!address || address.length > 250 ||
      !Number.isFinite(lat) || lat < 33 || lat > 39 ||
      !Number.isFinite(lon) || lon < 124 || lon > 132) {
    return error('숙소 이름과 검색한 주소를 확인해 주세요.', 400);
  }
  const id = crypto.randomUUID();
  const added = await db.prepare(`INSERT INTO account_lodgings (id, owner, name, address, lat, lon)
    SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM account_lodgings WHERE owner = ?) < 50
    RETURNING id`).bind(id, owner, name, address, lat, lon, owner).first();
  return added ? json({lodging: {id, name, address, lat, lon}}, 201) : error('숙소는 계정당 50곳까지 저장할 수 있어요.', 409);
}

const detailLimits = {menu:160, price:120, hours:240, description:600, source:1024};

function placeDetailValues(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const details = {};
  for (const [key, limit] of Object.entries(detailLimits)) {
    const value = payload[key] ?? '';
    if (typeof value !== 'string' || value.length > limit) return null;
    if (value.trim()) details[key] = value.trim();
  }
  if (details.source) {
    try {
      const url = new URL(details.source);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
      details.source = url.href;
    } catch { return null; }
  }
  if (payload.rating != null) {
    if (!Number.isFinite(payload.rating) || payload.rating < 0 || payload.rating > 5 ||
        !Number.isInteger(payload.rating * 10)) return null;
    details.rating = payload.rating;
  }
  return details;
}

async function accountPlaceDetails(request, db, owner, placeId) {
  if (request.method === 'GET') {
    const entry = await db.prepare('SELECT details FROM account_place_details WHERE owner = ? AND place_id = ?')
      .bind(owner, placeId).first();
    return json({details: entry ? JSON.parse(entry.details) : {}});
  }
  if (request.method !== 'PUT') return error('지원하지 않는 요청입니다.', 405);
  const details = placeDetailValues(await readJson(request));
  if (!details) return error('입력 길이, 0~5점 평점, 웹 주소 형식을 확인해 주세요.', 400);
  if (Object.keys(details).length === 0) {
    await db.prepare('DELETE FROM account_place_details WHERE owner = ? AND place_id = ?')
      .bind(owner, placeId).run();
  } else {
    await db.prepare(`INSERT INTO account_place_details (owner, place_id, details) VALUES (?, ?, ?)
      ON CONFLICT(owner, place_id) DO UPDATE SET details = excluded.details`)
      .bind(owner, placeId, JSON.stringify(details)).run();
  }
  return json({details});
}

export async function accountApi(request, env, url, editablePlaceIds) {
  const configured = Boolean(env.DB && env.GOOGLE_CLIENT_ID && url.origin === env.GOOGLE_AUTH_ORIGIN);
  const path = url.pathname;
  const {method} = request;
  if (path === '/api/account/session' && method === 'GET') {
    const account = configured ? await session(request, env.DB) : null;
    return json({configured, signedIn: Boolean(account), email: account?.email || ''});
  }
  if (!configured) return error('구글 로그인 연결을 준비 중이에요.', 503);
  if (method !== 'GET' && request.headers.get('Origin') !== url.origin) return error('한걸음에서 다시 요청해 주세요.', 403);
  if (method === 'POST') {
    if (path === '/api/account/challenge') {
      const token = randomToken();
      const nonce = randomToken();
      const time = now();
      await env.DB.batch([
        env.DB.prepare('DELETE FROM account_login_challenges WHERE expires_at <= ?').bind(time),
        env.DB.prepare('INSERT INTO account_login_challenges (token_hash, nonce, expires_at) VALUES (?, ?, ?)')
          .bind(await tokenHash(token), nonce, time + NONCE_TTL)
      ]);
      return json({nonce, clientId: env.GOOGLE_CLIENT_ID}, 200, [cookie(NONCE_COOKIE, token, NONCE_TTL)]);
    }
    if (path === '/api/account/session') return signIn(request, env);
    if (path === '/api/account/logout') return signOut(request, env.DB);
  }
  const account = await session(request, env.DB);
  if (!account) return error('구글 계정으로 로그인해 주세요.', 401);
  const placeDetails = /^\/api\/account\/place-details\/([a-z0-9-]+)$/.exec(path);
  if (placeDetails) {
    const [, placeId] = placeDetails;
    if (!editablePlaceIds.has(placeId)) return error('편집할 수 있는 대전 장소를 찾지 못했어요.', 404);
    return accountPlaceDetails(request, env.DB, account.subject, placeId);
  }
  if (path === '/api/account/lodgings') {
    if (method === 'GET') return listLodgings(env.DB, account.subject);
    if (method === 'POST') return addLodging(request, env.DB, account.subject);
  }
  const item = /^\/api\/account\/lodgings\/([0-9a-f-]{36})$/.exec(path);
  if (method === 'DELETE' && item) {
    const deleted = await env.DB.prepare('DELETE FROM account_lodgings WHERE owner = ? AND id = ? RETURNING id')
      .bind(account.subject, item[1]).first();
    return deleted ? json({}) : error('저장한 숙소를 찾지 못했어요.', 404);
  }
  return error('찾을 수 없는 계정 요청입니다.', 404);
}
