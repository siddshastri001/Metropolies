/** Player account: sign-up with an emailed code, sign-in, password reset and cloud-saved cities. */
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { MAX_CLOUD_BYTES, packSave, unpackSave } from './codec';
import { AUTH_STORAGE_KEY, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './config';
import type { Database } from './database.types';
import { describeError, type CloudError } from './errors';

export type Outcome<T = undefined> = { ok: true; value: T } | { ok: false; error: CloudError };

export interface Player {
  id: string;
  email: string;
  displayName: string;
}

export interface CloudSave {
  id: string;
  name: string;
  cityName: string;
  mode: string;
  population: number;
  funds: number | null;
  bytes: number;
  savedAt: number;
}

export interface CityMeta {
  cityName: string;
  mode: string;
  population: number;
  funds: number;
}

type Client = SupabaseClient<Database>;

export const MIN_PASSWORD = 8;

const done = <T>(value: T): Outcome<T> => ({ ok: true, value });
const fail = (error: unknown): { ok: false; error: CloudError } => ({ ok: false, error: describeError(error) });
const refuse = (code: string, message: string): { ok: false; error: CloudError } => ({ ok: false, error: { code, message } });

export const cleanEmail = (email: string): string => email.trim().toLowerCase();
/** Codes are often pasted with spaces or dashes. */
export const cleanCode = (code: string): string => code.replace(/\D/g, '');

export class Account {
  private client: Client | null = null;
  private listeners = new Set<() => void>();
  private current: Player | null = null;
  private resetting = false;

  constructor(private readonly makeClient: () => Client = defaultClient) {}

  get player(): Player | null {
    return this.current;
  }

  /** True between proving a reset code (or opening a reset link) and choosing the new password. */
  get needsNewPassword(): boolean {
    return this.resetting;
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Restores the last session, including one that arrives through an emailed link. */
  async start(): Promise<void> {
    try {
      const { data } = await this.supabase().auth.getSession();
      this.adopt(data.session?.user ?? null);
    } catch (err) {
      console.warn('[METROPOLIS] Could not restore the account session', err);
    }
  }

  /** `value` is true when an emailed code is still needed. */
  signUp(email: string, password: string, displayName: string): Promise<Outcome<boolean>> {
    return this.run(async (c) => {
      const { data, error } = await c.auth.signUp({
        email: cleanEmail(email),
        password,
        options: { data: { display_name: displayName.trim() }, emailRedirectTo: returnUrl() },
      });
      if (error) return fail(error);
      // Supabase hides existing accounts behind a user with no identities and sends no email.
      if (data.user && data.user.identities?.length === 0) return fail({ code: 'user_already_exists' });
      if (data.session) this.adopt(data.session.user);
      return done(!data.session);
    });
  }

  confirmSignUp(email: string, code: string): Promise<Outcome> {
    return this.verify(email, code, 'email');
  }

  resendSignUpCode(email: string): Promise<Outcome> {
    return this.run(async (c) => {
      const { error } = await c.auth.resend({ type: 'signup', email: cleanEmail(email), options: { emailRedirectTo: returnUrl() } });
      return error ? fail(error) : done(undefined);
    });
  }

  signIn(email: string, password: string): Promise<Outcome> {
    return this.run(async (c) => {
      const { data, error } = await c.auth.signInWithPassword({ email: cleanEmail(email), password });
      if (error) return fail(error);
      this.adopt(data.user);
      return done(undefined);
    });
  }

  /** Succeeds for unknown emails too, so nobody can probe who has an account. */
  sendResetCode(email: string): Promise<Outcome> {
    return this.run(async (c) => {
      const { error } = await c.auth.resetPasswordForEmail(cleanEmail(email), { redirectTo: returnUrl() });
      return error ? fail(error) : done(undefined);
    });
  }

  async confirmReset(email: string, code: string): Promise<Outcome> {
    this.resetting = true;
    const result = await this.verify(email, code, 'recovery');
    if (!result.ok) this.resetting = false;
    return result;
  }

  setPassword(password: string): Promise<Outcome> {
    return this.run(async (c) => {
      const { error } = await c.auth.updateUser({ password });
      if (error) return fail(error);
      this.resetting = false;
      this.emit();
      return done(undefined);
    });
  }

  /** Signs out on this device only. */
  signOut(): Promise<Outcome> {
    return this.run(async (c) => {
      const { error } = await c.auth.signOut({ scope: 'local' });
      if (error) return fail(error);
      this.resetting = false;
      this.adopt(null);
      return done(undefined);
    });
  }

  rename(displayName: string): Promise<Outcome> {
    return this.run(async (c) => {
      const player = this.current;
      const name = displayName.trim().slice(0, 40);
      if (!player) return fail({ code: 'session_expired' });
      if (!name) return refuse('name_required', 'Enter a name.');
      const { error } = await c.from('profiles').update({ display_name: name }).eq('id', player.id);
      if (error) return fail(error);
      if (this.current?.id === player.id) this.current = { ...this.current, displayName: name };
      this.emit();
      return done(undefined);
    });
  }

  /* --------------------------- cloud saves -------------------------- */

  listCities(): Promise<Outcome<CloudSave[]>> {
    return this.run(async (c) => {
      const { data, error } = await c.from('city_saves')
        .select('id, name, city_name, mode, population, funds, size_bytes, updated_at')
        .order('updated_at', { ascending: false });
      if (error) return fail(error);
      return done(data.map((r) => ({
        id: r.id, name: r.name, cityName: r.city_name, mode: r.mode, population: r.population,
        funds: r.funds, bytes: r.size_bytes ?? 0, savedAt: Date.parse(r.updated_at),
      })));
    });
  }

  /** Creates the save, or replaces the player's save with the same name. */
  saveCity(name: string, json: string, meta: CityMeta): Promise<Outcome> {
    return this.run(async (c) => {
      const slot = name.trim().slice(0, 32);
      if (!slot) return refuse('name_required', 'Name this save first.');
      const data = await packSave(json);
      if (data.length > MAX_CLOUD_BYTES) return refuse('too_large', 'This city is too large for a cloud save. Export it to a file instead.');
      const { error } = await c.from('city_saves').upsert({
        name: slot,
        city_name: meta.cityName.slice(0, 80) || 'Unnamed city',
        mode: meta.mode,
        population: Math.max(0, Math.round(meta.population) || 0),
        funds: Number.isFinite(meta.funds) ? meta.funds : null,
        data,
      }, { onConflict: 'user_id,name' });
      return error ? fail(error) : done(undefined);
    });
  }

  /** `value` is the exported save JSON. */
  loadCity(id: string): Promise<Outcome<string>> {
    return this.run(async (c) => {
      const { data, error } = await c.from('city_saves').select('data').eq('id', id).maybeSingle();
      if (error) return fail(error);
      if (!data) return refuse('missing', 'That cloud save no longer exists.');
      return done(await unpackSave(data.data));
    });
  }

  deleteCity(id: string): Promise<Outcome> {
    return this.run(async (c) => {
      const { error } = await c.from('city_saves').delete().eq('id', id);
      return error ? fail(error) : done(undefined);
    });
  }

  /* ----------------------------- internals -------------------------- */

  private supabase(): Client {
    if (this.client) return this.client;
    this.client = this.makeClient();
    this.client.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') this.resetting = true;
      this.adopt(session?.user ?? null);
      if (event === 'PASSWORD_RECOVERY') this.emit();
    });
    return this.client;
  }

  private async run<T>(fn: (client: Client) => Promise<Outcome<T>>): Promise<Outcome<T>> {
    try {
      return await fn(this.supabase());
    } catch (err) {
      return fail(err);
    }
  }

  private verify(email: string, code: string, type: 'email' | 'recovery'): Promise<Outcome> {
    return this.run(async (c) => {
      const { data, error } = await c.auth.verifyOtp({ email: cleanEmail(email), token: cleanCode(code), type });
      if (error) return fail(error);
      this.adopt(data.user);
      return done(undefined);
    });
  }

  private adopt(user: User | null): void {
    if (!user) {
      if (!this.current) return;
      this.current = null;
      this.resetting = false;
      this.emit();
      return;
    }
    if (this.current?.id === user.id) return;
    const fromSignUp = user.user_metadata?.display_name;
    this.current = {
      id: user.id,
      email: user.email ?? '',
      displayName: typeof fromSignUp === 'string' && fromSignUp.trim() ? fromSignUp.trim().slice(0, 40) : 'Mayor',
    };
    this.emit();
    // Supabase calls made inside an auth callback deadlock, so read the profile afterwards.
    setTimeout(() => void this.refreshName(user.id), 0);
  }

  private async refreshName(id: string): Promise<void> {
    await this.run(async (c) => {
      const { data } = await c.from('profiles').select('display_name').eq('id', id).maybeSingle();
      if (data && this.current?.id === id && this.current.displayName !== data.display_name) {
        this.current = { ...this.current, displayName: data.display_name };
        this.emit();
      }
      return done(undefined);
    });
  }

  private emit(): void {
    for (const fn of [...this.listeners]) fn();
  }
}

function returnUrl(): string | undefined {
  return typeof location === 'undefined' ? undefined : `${location.origin}${location.pathname}`;
}

function defaultClient(): Client {
  return createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { storageKey: AUTH_STORAGE_KEY } });
}
