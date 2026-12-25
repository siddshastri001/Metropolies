import { Account } from './account';

export { MIN_PASSWORD, cleanCode, cleanEmail } from './account';
export type { CloudSave } from './account';

/** The player's account. Connects to Supabase on first use. */
export const account = new Account();
