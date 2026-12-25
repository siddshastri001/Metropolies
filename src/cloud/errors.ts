/** Turns Supabase errors into sentences a player can act on. */

const MESSAGES: Record<string, string> = {
  invalid_credentials: 'That email and password don’t match.',
  email_not_confirmed: 'Confirm your email first.',
  user_already_exists: 'That email already has an account. Sign in instead.',
  email_exists: 'That email already has an account. Sign in instead.',
  email_address_invalid: 'That email address can’t be used. Check the spelling.',
  email_address_not_authorized: 'The game can’t send email to this address yet: its email sender isn’t set up.',
  over_email_send_rate_limit: 'Too many emails sent. Wait a while, then try again.',
  over_request_rate_limit: 'Too many attempts. Wait a few minutes, then try again.',
  otp_expired: 'That code is wrong or has expired. Check it, or send a new one.',
  weak_password: 'Choose a stronger password.',
  same_password: 'Choose a password you haven’t used here before.',
  signup_disabled: 'New accounts are turned off right now.',
  session_expired: 'Your session ended. Sign in again.',
  session_not_found: 'Your session ended. Sign in again.',
  refresh_token_not_found: 'Your session ended. Sign in again.',
  PGRST301: 'Your session ended. Sign in again.',
  PGRST303: 'Your session ended. Sign in again.',
};

export interface CloudError {
  code: string;
  message: string;
}

export function describeError(error: unknown): CloudError {
  const e = (error ?? {}) as { code?: unknown; message?: unknown; name?: unknown; status?: unknown };
  const code = typeof e.code === 'string' ? e.code : '';
  const text = typeof e.message === 'string' ? e.message : '';
  if (MESSAGES[code]) return { code, message: MESSAGES[code] };
  if (/city_save_limit/.test(text)) return { code: 'city_save_limit', message: 'You have 10 cloud saves, the most allowed. Delete one first.' };
  if (e.name === 'AuthRetryableFetchError' || /failed to fetch|fetch failed|networkerror|load failed/i.test(text)) {
    return { code: 'offline', message: 'Can’t reach the account server. Check your connection and try again.' };
  }
  if (e.status === 429) return { code: 'rate_limited', message: MESSAGES.over_request_rate_limit };
  return { code: code || 'unknown', message: text ? `Something went wrong: ${text}` : 'Something went wrong. Try again.' };
}
