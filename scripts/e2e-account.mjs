#!/usr/bin/env node
/**
 * Drives every account screen in real Chrome against a stand-in Supabase server (no real accounts or email).
 *
 *   npm run dev            # terminal 1
 *   npm run e2e:account    # terminal 2
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const BASE = (process.env.E2E_URL || 'http://127.0.0.1:5173').replace(/\/$/, '');
const OUT = path.resolve('artifacts/e2e-account');
fs.mkdirSync(OUT, { recursive: true });
const executablePath = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium']
  .find((p) => p && fs.existsSync(p));

/* ---------------- stand-in Supabase ---------------- */
const db = { users: new Map(), saves: [], offline: false, unexpected: [] };
const CODE = '48151623';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const publicUser = (u) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, user_metadata: { display_name: u.name }, app_metadata: {}, identities: [{ id: u.id }], created_at: new Date().toISOString() });
const session = (u) => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: u.id, exp, role: 'authenticated' })}.sig`, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user: publicUser(u) };
};

async function supabase(route) {
  const req = route.request();
  const url = new URL(req.url());
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  const send = (status, body) => route.fulfill({ status, headers: { ...headers, 'content-type': 'application/json' }, body: body === undefined ? '' : JSON.stringify(body) });
  const refuse = (status, code) => send(status, { code, error_code: code, msg: code, message: code });
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
  if (db.offline) return route.abort('internetdisconnected');
  const body = req.postData() ? JSON.parse(req.postData()) : {};
  const user = db.users.get(body.email);
  const bearer = (req.headers().authorization || '').split('.')[1];
  const me = bearer ? [...db.users.values()].find((u) => u.id === JSON.parse(Buffer.from(bearer, 'base64url')).sub) : null;
  switch (`${req.method()} ${url.pathname}`) {
    case 'POST /auth/v1/signup': {
      if (user) return send(200, { ...publicUser(user), identities: [] });
      const u = { id: `00000000-0000-4000-8000-00000000000${db.users.size + 1}`, email: body.email, password: body.password, name: body.data.display_name, confirmed: false };
      db.users.set(u.email, u);
      return send(200, publicUser(u));
    }
    case 'POST /auth/v1/token':
      if (!user || user.password !== body.password) return refuse(400, 'invalid_credentials');
      if (!user.confirmed) return refuse(400, 'email_not_confirmed');
      return send(200, session(user));
    case 'POST /auth/v1/verify':
      if (!user || body.token !== CODE) return refuse(403, 'otp_expired');
      user.confirmed = true;
      return send(200, session(user));
    case 'POST /auth/v1/resend':
    case 'POST /auth/v1/recover':
      return send(200, {});
    case 'PUT /auth/v1/user':
      me.password = body.password;
      return send(200, publicUser(me));
    case 'GET /auth/v1/user':
      return send(200, publicUser(me));
    case 'POST /auth/v1/logout':
      return send(204);
    case 'GET /rest/v1/profiles':
      return send(200, [{ display_name: me.name }]);
    case 'PATCH /rest/v1/profiles':
      me.name = body.display_name;
      return send(204);
    case 'GET /rest/v1/city_saves': {
      const id = url.searchParams.get('id')?.slice(3);
      const mine = db.saves.filter((s) => s.user_id === me.id && (!id || s.id === id));
      return send(200, id ? mine.map(({ data }) => ({ data })) : mine.map(({ data, ...s }) => ({ ...s, size_bytes: data.length })));
    }
    case 'POST /rest/v1/city_saves': {
      db.saves = db.saves.filter((s) => !(s.user_id === me.id && s.name === body.name));
      db.saves.push({ ...body, id: `save-${Date.now()}`, user_id: me.id, updated_at: new Date().toISOString() });
      return send(201);
    }
    case 'DELETE /rest/v1/city_saves':
      db.saves = db.saves.filter((s) => s.id !== url.searchParams.get('id').slice(3));
      return send(204);
    default:
      db.unexpected.push(`${req.method()} ${url.pathname}`);
      return refuse(404, 'not_mocked');
  }
}

/* ---------------- run ---------------- */
let failed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`  PASS ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL ${name}: ${err.message}`);
    await page.screenshot({ path: path.join(OUT, `fail-${failed}.png`) });
  }
};

const browser = await chromium.launch({ executablePath, args: ['--mute-audio', '--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.route(/\.supabase\.co\//, supabase);
const page = await context.newPage();
page.setDefaultTimeout(5000);
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));

const open = async () => {
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__METROPOLIS__ && !document.getElementById('boot-screen'), null, { timeout: 90000 });
};
const gate = page.locator('.gate');
const modal = page.locator('.modal-backdrop:not(.gate) .modal');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const heading = (scope, name) => scope.getByRole('heading', { name }).waitFor();
const field = (scope, label) => scope.getByLabel(label, { exact: true });
const twice = async (b) => {
  await b.click();
  await b.click();
};
const shot = (name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });
const city = () => page.evaluate(() => {
  const s = window.__METROPOLIS__.game.getState();
  return { name: s.cityName, paused: s.time.paused };
});
const errorText = (scope, pattern) => scope.locator('.account-error', { hasText: pattern }).waitFor();

await open();

await check('Start screen appears and pauses the city', async () => {
  await heading(gate, 'Sign in');
  assert.equal((await city()).paused, true);
  await shot('01-sign-in');
});
await check('Wrong password shows a clear message', async () => {
  await field(gate, 'Email').fill('asha@example.com');
  await field(gate, 'Password').fill('nope-nope');
  await field(gate, 'Password').press('Enter');
  await errorText(gate, 'don’t match');
});
await check('Sign-up rejects a short password, then asks for the code', async () => {
  await button(gate, 'Create an account').click();
  await field(gate, 'Mayor name').fill('Asha');
  await field(gate, 'Password').fill('short');
  await button(gate, 'Create account').click();
  assert.equal(db.users.size, 0);
  await shot('02-sign-up');
  await field(gate, 'Password').fill('first-password');
  await button(gate, 'Show password').click();
  assert.equal(await field(gate, 'Password').getAttribute('type'), 'text');
  await button(gate, 'Create account').click();
  await heading(gate, 'Check your email');
  await gate.getByText('asha@example.com').waitFor();
  await shot('03-code');
});
await check('A second email has to wait a minute', async () => {
  assert.equal(await gate.getByRole('button', { name: /Send a new code in \d+s|Send a new code/ }).isDisabled(), true);
});
await check('Signing in before confirming returns to the code screen', async () => {
  await button(gate, 'Back to sign in').click();
  await field(gate, 'Password').fill('first-password');
  await button(gate, 'Sign in').click();
  await heading(gate, 'Check your email');
});
await check('Wrong code is refused; the right one opens the game', async () => {
  await field(gate, 'Code from the email').fill('00000000');
  await button(gate, 'Confirm email').click();
  await errorText(gate, 'wrong or has expired');
  await field(gate, 'Code from the email').fill('4815 1623');
  await button(gate, 'Confirm email').click();
  await gate.waitFor({ state: 'hidden' });
  assert.equal((await city()).paused, false);
});
await check('Session survives a reload', async () => {
  await open();
  await page.locator('.account-btn.signed-in').waitFor();
  assert.equal(await gate.isVisible(), false);
});
await check('Save the city to the account', async () => {
  await page.locator('.account-btn').click();
  await modal.getByText('No cloud saves yet.').waitFor();
  await field(modal, 'Cloud save name').fill('main');
  await button(modal, 'Save to cloud').click();
  await modal.locator('.list-item', { hasText: 'Indraprastha — main' }).waitFor();
  assert.equal(db.saves.length, 1);
  await page.waitForTimeout(300);
  await shot('04-account');
});
await check('Saving over the same name asks first', async () => {
  await button(modal, 'Save to cloud').click();
  await modal.getByText('Replace saved city?').waitFor();
  const before = db.saves[0].id;
  await modal.locator('.btn.primary').click();
  await page.waitForFunction(() => !document.querySelector('.modal .btn.primary')?.textContent.includes('Replace'));
  await page.waitForTimeout(500);
  assert.equal(db.saves.length, 1);
  assert.notEqual(db.saves[0].id, before);
});
await check('Loading brings the saved city back', async () => {
  await page.evaluate(() => window.__METROPOLIS__.game.setCityName('Changed'));
  await twice(modal.locator('.list-item button').first());
  await modal.waitFor({ state: 'hidden' });
  assert.equal((await city()).name, 'Indraprastha');
});
await check('Mayor name can be changed', async () => {
  await page.locator('.account-btn').click();
  await field(modal, 'Mayor name').fill('Mayor Asha');
  await button(modal, 'Save name').click();
  await page.locator('.account-btn[aria-label="Account: Mayor Asha"]').waitFor();
});
await check('A lost connection is explained and can be retried', async () => {
  db.offline = true;
  await button(modal, 'Save & load').click();
  await button(modal, 'Account').click();
  // The client retries for about 7 seconds before giving up.
  await modal.getByText('Can’t reach the account server').waitFor({ timeout: 15000 });
  db.offline = false;
  await button(modal, 'Try again').click();
  await modal.locator('.list-item').waitFor();
});
await check('Delete a cloud save', async () => {
  await twice(modal.locator('.list-item button.danger'));
  await modal.getByText('No cloud saves yet.').waitFor();
});
await check('Sign out, then reset the password with a code', async () => {
  await twice(modal.locator('button', { hasText: /Sign out|Click to confirm/ }));
  await heading(modal, 'Sign in');
  await button(modal, 'Forgot password?').click();
  await field(modal, 'Email').fill('asha@example.com');
  await button(modal, 'Send code').click();
  await field(modal, 'Code from the email').fill(CODE);
  await button(modal, 'Continue').click();
  await heading(modal, 'Choose a new password');
  await field(modal, 'New password').fill('second-password');
  await button(modal, 'Save password').click();
  await modal.getByText('Signed in as asha@example.com').waitFor();
  assert.equal(db.users.get('asha@example.com').password, 'second-password');
});
await check('An existing email is told to sign in', async () => {
  await twice(modal.locator('button', { hasText: /Sign out|Click to confirm/ }));
  await button(modal, 'Create an account').click();
  await field(modal, 'Mayor name').fill('Other');
  await field(modal, 'Email').fill('asha@example.com');
  await field(modal, 'Password').fill('another-password');
  await button(modal, 'Create account').click();
  await errorText(modal, 'already has an account');
});
await check('Guest choice is remembered', async () => {
  await open();
  await button(gate, 'Play as guest').click();
  await open();
  await page.waitForTimeout(800);
  assert.equal(await gate.isVisible(), false);
});
await check('Start screen fits a small window', async () => {
  await page.evaluate(() => localStorage.clear());
  await page.setViewportSize({ width: 900, height: 600 });
  await open();
  await button(gate, 'Create an account').click();
  const box = await gate.locator('.gate-card').boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= 600, `card is ${Math.round(box.height)}px tall`);
  await shot('05-small');
});
await check('No page errors and no unexpected requests', async () => {
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(db.unexpected, []);
});

await browser.close();
console.log(failed ? `\n${failed} failed` : '\nAll account checks passed');
process.exit(failed ? 1 : 0);
