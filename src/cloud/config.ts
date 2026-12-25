/**
 * Supabase connection. The publishable key is meant to ship in browser code: row level security
 * decides what each player can reach. Never put a secret or service_role key here.
 * Override with VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in .env.local.
 */
const env = import.meta.env ?? {};

export const SUPABASE_URL: string = env.VITE_SUPABASE_URL || 'https://exwmwqujczwoihqbzkxz.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY: string = env.VITE_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_huYsrvCiADe3-Ei67wL6Lg_hR9hpEo_';
/** localStorage key of the signed-in session. */
export const AUTH_STORAGE_KEY = 'metropolis.auth.v1';
