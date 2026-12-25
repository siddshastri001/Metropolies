import { describe, expect, it, vi } from 'vitest';
import { Account, cleanCode } from '../src/cloud/account';
import { packSave, unpackSave } from '../src/cloud/codec';
import { describeError } from '../src/cloud/errors';

type Reply = { data?: unknown; error?: unknown };
const user = (id = 'u1') => ({ id, email: 'asha@example.com', user_metadata: { display_name: 'Asha' }, identities: [{}] });

function setup(auth: Record<string, () => Reply> = {}, rest: Reply = { data: null, error: null }) {
  let listener: (event: string, session: unknown) => void = () => undefined;
  const calls: [string, unknown][] = [];
  const query: Record<string, unknown> = {};
  for (const m of ['select', 'order', 'eq', 'update', 'delete', 'maybeSingle', 'upsert']) {
    query[m] = (...args: unknown[]) => {
      calls.push([m, args[0]]);
      return query;
    };
  }
  query.then = (resolve: (r: Reply) => unknown) => resolve({ data: null, error: null, ...rest });
  const client = {
    from: () => query,
    auth: new Proxy({}, {
      get: (_, name: string) => name === 'onAuthStateChange'
        ? (fn: typeof listener) => { listener = fn; }
        : async (arg: unknown) => {
          calls.push([name, arg]);
          return { data: {}, error: null, ...auth[name]?.() };
        },
    }),
  };
  const account = new Account(() => client as never);
  return { account, calls, event: (e: string, s: unknown) => listener(e, s) };
}

describe('account sign-up', () => {
  it('asks for a code, then signs in with it', async () => {
    const { account, calls } = setup({
      signUp: () => ({ data: { user: user(), session: null } }),
      verifyOtp: () => ({ data: { user: user() } }),
    });
    expect(await account.signUp(' Asha@Example.com ', 'long-enough', ' Asha ')).toEqual({ ok: true, value: true });
    expect(account.player).toBeNull();
    expect(calls[0][1]).toMatchObject({ email: 'asha@example.com', options: { data: { display_name: 'Asha' } } });
    expect((await account.confirmSignUp('asha@example.com', '12 34-56')).ok).toBe(true);
    expect(calls.find((c) => c[0] === 'verifyOtp')?.[1]).toEqual({ email: 'asha@example.com', token: '123456', type: 'email' });
    expect(account.player?.displayName).toBe('Asha');
  });

  it('spots an address that already has an account', async () => {
    const { account } = setup({ signUp: () => ({ data: { user: { ...user(), identities: [] }, session: null } }) });
    const r = await account.signUp('asha@example.com', 'long-enough', 'Asha');
    expect(r).toMatchObject({ ok: false, error: { code: 'user_already_exists' } });
  });

  it('keeps the player signed out after a wrong code', async () => {
    const { account } = setup({ verifyOtp: () => ({ error: { code: 'otp_expired', message: 'x' } }) });
    expect(await account.confirmSignUp('a@b.co', '000000')).toMatchObject({ ok: false, error: { code: 'otp_expired' } });
    expect(account.player).toBeNull();
  });
});

describe('password reset', () => {
  it('holds the player at the new-password step until it is saved', async () => {
    let weak = true;
    const { account, calls } = setup({
      verifyOtp: () => ({ data: { user: user() } }),
      updateUser: () => (weak ? { error: { code: 'weak_password', message: 'x' } } : {}),
    });
    await account.confirmReset('asha@example.com', '123456');
    expect(calls.find((c) => c[0] === 'verifyOtp')?.[1]).toMatchObject({ type: 'recovery' });
    expect(account.needsNewPassword).toBe(true);
    expect((await account.setPassword('weak')).ok).toBe(false);
    expect(account.needsNewPassword).toBe(true);
    weak = false;
    expect((await account.setPassword('much-stronger')).ok).toBe(true);
    expect(account.needsNewPassword).toBe(false);
  });

  it('leaves the reset step when the code is wrong', async () => {
    const { account } = setup({ verifyOtp: () => ({ error: { code: 'otp_expired' } }) });
    await account.confirmReset('asha@example.com', '123456');
    expect(account.needsNewPassword).toBe(false);
  });

  it('also accepts an emailed reset link', async () => {
    const { account, event } = setup({ getSession: () => ({ data: { session: null } }) });
    await account.start();
    event('PASSWORD_RECOVERY', { user: user() });
    expect(account.player?.id).toBe('u1');
    expect(account.needsNewPassword).toBe(true);
  });
});

describe('session changes', () => {
  it('tells listeners about sign-in and sign-out, not token refreshes', async () => {
    const { account, event } = setup({ getSession: () => ({ data: { session: { user: user() } } }) });
    const seen = vi.fn();
    account.onChange(seen);
    await account.start();
    event('TOKEN_REFRESHED', { user: user() });
    expect(seen).toHaveBeenCalledTimes(1);
    event('SIGNED_OUT', null);
    expect(seen).toHaveBeenCalledTimes(2);
    expect(account.player).toBeNull();
  });

  it('still lets the game start when the account server is down', async () => {
    const account = new Account(() => { throw new Error('offline'); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(account.start()).resolves.toBeUndefined();
    expect((await account.signIn('a@b.co', 'x')).ok).toBe(false);
    warn.mockRestore();
  });
});

describe('cloud saves', () => {
  it('round-trips a save exactly, including non-Latin text', async () => {
    const json = JSON.stringify({ city: 'इन्द्रप्रस्थ 🏙️', cells: Array.from({ length: 60000 }, (_, i) => i % 7) });
    const packed = await packSave(json);
    expect(packed.length).toBeLessThan(json.length / 4);
    expect(await unpackSave(packed)).toBe(json);
  });

  it('stores unlimited funds as empty and never sends an owner id', async () => {
    const { account, calls } = setup();
    expect((await account.saveCity(' main ', '{}', { cityName: 'A', mode: 'sandbox', population: 12.4, funds: Infinity })).ok).toBe(true);
    const row = calls.find((c) => c[0] === 'upsert')?.[1] as Record<string, unknown>;
    expect(row).toMatchObject({ name: 'main', population: 12, funds: null });
    expect(row).not.toHaveProperty('user_id');
  });

  it('explains the save limit and a missing save', async () => {
    const full = setup({}, { error: { code: 'P0001', message: 'city_save_limit' } });
    expect(await full.account.saveCity('x', '{}', { cityName: 'A', mode: 'career', population: 0, funds: 0 }))
      .toMatchObject({ ok: false, error: { code: 'city_save_limit' } });
    expect(await setup().account.loadCity('gone')).toMatchObject({ ok: false, error: { code: 'missing' } });
  });
});

describe('messages', () => {
  it('turns failures into plain sentences', () => {
    expect(describeError({ code: 'invalid_credentials', message: 'Invalid login credentials' }).message).toMatch(/don’t match/);
    expect(describeError(new TypeError('Failed to fetch')).code).toBe('offline');
    expect(describeError({ status: 429, message: 'x' }).code).toBe('rate_limited');
    expect(describeError(null).message).toBe('Something went wrong. Try again.');
  });

  it('reads codes pasted with spaces', () => {
    expect(cleanCode(' 1234 5678\n')).toBe('12345678');
  });
});
