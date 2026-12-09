import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../dist/server/index.js';

const db = new DatabaseSync(':memory:');
for (const file of fs.readdirSync('drizzle').filter(path => path.endsWith('.sql'))) {
  db.exec(fs.readFileSync('drizzle/' + file, 'utf8'));
}
const origin = 'https://onestep.test';
const clientId = 'test.apps.googleusercontent.com';
const env = {
  GOOGLE_AUTH_ORIGIN: origin,
  GOOGLE_CLIENT_ID: clientId,
  DB: {
    prepare(sql) {
      return {bind(...args) {
        const stmt = db.prepare(sql);
        return {
          async first() { return stmt.get(...args) || null; },
          async all() { return {results: stmt.all(...args)}; },
          async run() { return stmt.run(...args); }
        };
      }};
    },
    async batch(statements) {
      for (const statement of statements) await statement.run();
    }
  }
};

const call = (path, {method = 'GET', cookie, body, source = origin} = {}) =>
  worker.fetch(new Request(origin + '/api/account/' + path, {
    method,
    headers: {
      Origin: source,
      ...(cookie ? {Cookie:cookie} : {}),
      ...(body ? {'Content-Type':'application/json'} : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  }), env);
const getCookie = (response, name) => response.headers.getSetCookie().find(value => value.startsWith(name + '='))?.split(';')[0];
const b64 = data => Buffer.from(data).toString('base64url');
const keyAlgorithm = {name:'RSASSA-PKCS1-v1_5', modulusLength:2048, publicExponent:new Uint8Array([1,0,1]), hash:'SHA-256'};
const testKey = await crypto.subtle.generateKey(keyAlgorithm, true, ['sign','verify']);
const jwk = {...await crypto.subtle.exportKey('jwk', testKey.publicKey), kid:'test', alg:'RS256'};
const upstream = globalThis.fetch;
globalThis.fetch = async url => {
  assert.equal(url,'https://www.googleapis.com/oauth2/v3/certs');
  return Response.json({keys:[jwk]});
};
async function token(subject, nonce, updates = {}) {
  const t = Math.floor(Date.now() / 1000);
  const claims = {iss:'https://accounts.google.com', aud:clientId, sub:subject, nonce, iat:t, exp:t+3600,
    email:subject + '@example.test', email_verified:true, ...updates};
  const body = b64(JSON.stringify({alg:'RS256',kid:'test'})) + '.' + b64(JSON.stringify(claims));
  const signature = await crypto.subtle.sign(keyAlgorithm.name, testKey.privateKey, Buffer.from(body));
  return body + '.' + b64(signature);
}
async function start() {
  const response = await call('challenge', {method:'POST'});
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Set-Cookie'), /Secure; HttpOnly; SameSite=Lax/);
  return {cookie:getCookie(response,'__Host-onestep-google'), ...(await response.json())};
}
async function login(subject, updates) {
  const {cookie,nonce} = await start();
  return call('session', {method:'POST',cookie,body:{credential:await token(subject,nonce,updates)}});
}
try {
  const anonymous = await call('session');
  assert.deepEqual(await anonymous.json(), {configured:true, signedIn:false, email:''});
  assert.equal(anonymous.headers.get('Cache-Control'),'private, no-store');
  assert.equal((await call('lodgings')).status,401);
  assert.equal((await call('challenge',{method:'POST',source:'https://other.test'})).status,403);
  assert.equal((await login('alpha',{aud:'wrong-client'})).status,401);
  assert.equal((await login('alpha',{exp:1})).status,401);
  const forged = await start();
  const [jwtHeader, jwtPayload, jwtSignature] = (await token('alpha',forged.nonce)).split('.');
  const invalid = `${jwtHeader}.${jwtPayload}.${jwtSignature[0] === 'A' ? 'B' : 'A'}${jwtSignature.slice(1)}`;
  assert.equal((await call('session',{method:'POST',cookie:forged.cookie,body:{credential:invalid}})).status,401);
  const {cookie:attempt,nonce} = await start();
  const credential = await token('alpha',nonce);
  const spoofed = '__Host-onestep-google=' + nonce;
  assert.equal((await call('session',{method:'POST',cookie:spoofed,body:{credential}})).status,400);
  const signedIn = await call('session',{method:'POST',cookie:attempt,body:{credential}});
  assert.equal(signedIn.status,200);
  assert.equal((await call('session',{method:'POST',cookie:attempt,body:{credential}})).status,400);
  const alpha = getCookie(signedIn,'__Host-onestep-session');
  const beta = getCookie(await login('beta'),'__Host-onestep-session');
  assert.equal((await (await call('session',{cookie:alpha})).json()).email,'alpha@example.test');

  const lodging = {name:'대전 테스트 숙소 이름 '.repeat(20).slice(0,249)+'점', address:'대전 테스트 주소', lat:36.33, lon:127.43, owner:'beta'};
  assert.equal(lodging.name.length,250);
  assert.equal((await call('lodgings',{method:'POST',cookie:alpha,body:{...lodging,lat:0}})).status,400);
  assert.equal((await call('lodgings',{method:'POST',cookie:alpha,body:{...lodging,name:lodging.name+'동'}})).status,400);
  assert.equal((await call('lodgings',{method:'POST',cookie:alpha,body:lodging,source:'https://other.test'})).status,403);
  const created = await call('lodgings',{method:'POST',cookie:alpha,body:lodging});
  assert.equal(created.status,201);
  const {lodging:{id,name}} = await created.json();
  assert.equal(name,lodging.name);
  const savedLodgings = (await (await call('lodgings',{cookie:alpha})).json()).lodgings;
  assert.equal(savedLodgings[0].id,id);
  assert.equal(savedLodgings[0].name,lodging.name);
  assert.deepEqual((await (await call('lodgings',{cookie:beta})).json()).lodgings,[]);
  assert.equal((await call('lodgings/'+id,{method:'DELETE',cookie:beta})).status,404);

  const placePath = 'place-details/djf01';
  const initialDetails = {menu:'손칼국수', price:'9,000원', hours:'11시 방문 예정', description:'내 방문 메모', rating:4.5, source:'https://example.test/menu'};
  assert.equal((await call(placePath)).status,401);
  assert.equal((await call(placePath,{method:'PUT',body:initialDetails})).status,401);
  assert.equal((await call(placePath,{method:'PUT',cookie:alpha,body:initialDetails,source:'https://other.test'})).status,403);
  assert.equal((await call('place-details/djmissing',{method:'PUT',cookie:alpha,body:initialDetails})).status,404);
  assert.equal((await call('place-details/ph01',{cookie:alpha})).status,404);
  assert.equal((await call(placePath,{method:'PUT',cookie:alpha,body:{rating:6}})).status,400);
  assert.equal((await call(placePath,{method:'PUT',cookie:alpha,body:{description:'가'.repeat(601)}})).status,400);
  assert.equal((await call(placePath,{method:'PUT',cookie:alpha,body:{source:'javascript:void(0)'}})).status,400);
  const setDetails = await call(placePath,{method:'PUT',cookie:alpha,body:{...initialDetails,owner:'beta'}});
  assert.equal(setDetails.status,200);
  assert.deepEqual(await setDetails.json(), {details:initialDetails});
  const firstDetails = await call(placePath,{cookie:alpha});
  assert.equal(firstDetails.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(await firstDetails.json(), {details:initialDetails});
  assert.deepEqual(await (await call(placePath,{cookie:beta})).json(), {details:{}});
  const betaDetails = {description:'다른 사람의 메모'};
  assert.equal((await call(placePath,{method:'PUT',cookie:beta,body:betaDetails})).status,200);
  assert.deepEqual(await (await call(placePath,{cookie:alpha})).json(), {details:initialDetails});


  assert.equal((await call('logout',{method:'POST',cookie:alpha})).status,200);
  assert.equal((await call('lodgings',{cookie:alpha})).status,401);
  assert.equal((await call(placePath,{cookie:alpha})).status,401);
  const nextAlpha = getCookie(await login('alpha',{email:'changed@example.test'}),'__Host-onestep-session');
  assert.equal((await (await call('lodgings',{cookie:nextAlpha})).json()).lodgings[0].id,id);
  assert.deepEqual(await (await call(placePath,{cookie:nextAlpha})).json(), {details:initialDetails});
  const edited = {menu:'물총탕',rating:0};
  assert.deepEqual(await (await call(placePath,{method:'PUT',cookie:nextAlpha,body:edited})).json(), {details:edited});
  assert.deepEqual(await (await call(placePath,{method:'PUT',cookie:nextAlpha,body:{menu:'  '}})).json(), {details:{}});
  assert.deepEqual(await (await call(placePath,{cookie:beta})).json(), {details:betaDetails});

  assert.equal((await call('lodgings/'+id,{method:'DELETE',cookie:nextAlpha})).status,200);
  assert.deepEqual((await (await call('lodgings',{cookie:nextAlpha})).json()).lodgings,[]);
  console.log('PASS: Google credential validation, single-use challenge, session/logout, account-isolated lodging and place details, update, clear and input validation.');
} finally {
  globalThis.fetch = upstream;
  db.close();
}
