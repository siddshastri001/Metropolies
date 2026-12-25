# Player accounts

Email and password accounts with an emailed code, password reset and cloud-saved cities, on Supabase.
Playing as a guest needs no account and no connection.

## Supabase settings (dashboard, once)

1. **Authentication → SMTP**: connect an email sender. Without one, Supabase only emails members of your
   Supabase team, a few times an hour. Free-plan projects created since 3 June 2026 also can't edit
   email templates until a sender is connected, so their emails contain a link and no code.
2. **Authentication → Email Templates**: paste `supabase/templates/confirm-sign-up.html` into **Confirm sign up**
   and `supabase/templates/reset-password.html` into **Reset password**. `{{ .Token }}` is the code.
3. **Authentication → URL Configuration**: set the Site URL to the game's address and add it to the redirect URLs.
   Emailed links need this; codes don't.

## Code

- `src/cloud/config.ts`: project URL and publishable key (safe in the browser). Override in `.env.local` with
  `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Never use a secret key here.
- `src/cloud/account.ts`: sign-up, codes, sign-in, reset, cloud saves. `src/ui/account.ts`: the screens.
- `supabase/migrations/`: `profiles` and `city_saves`. Row level security limits players to their own rows.
  Limits: 10 saves per player, 4 MB each, compressed.

Cloud saves are manual. Autosave stays in the browser, so a new computer can't overwrite a cloud save.

## Tests

`npm test` covers the account logic. `npm run e2e:account` drives every screen in Chrome against a stand-in
server; it creates no accounts and sends no email.
