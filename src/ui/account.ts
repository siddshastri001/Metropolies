/** Account screens: sign in, create account, emailed codes, password reset, profile and cloud saves. */
import { account, cleanCode, cleanEmail, MIN_PASSWORD, type CloudSave } from '../cloud';
import type { Outcome } from '../cloud/account';
import { btn, confirmBtn, h, section, View, type Child } from './dom';
import { money, num, titleCase } from './format';
import type { Ui } from './context';

type Screen = 'signin' | 'signup' | 'code' | 'forgot' | 'resetcode';

const RESEND_SECONDS = 60;
/** When each address may be sent another email; outlives a closed panel. */
const resendAt = new Map<string, number>();
const startCooldown = (email: string) => resendAt.set(cleanEmail(email), Date.now() + RESEND_SECONDS * 1000);

export interface AccountPanelOptions {
  /** Shown on the start screen only. */
  onGuest?: () => void;
  onLoaded?: () => void;
}

interface FormSpec {
  title: string;
  intro?: Child;
  fields: HTMLElement[];
  submit: string;
  busy: string;
  /** Resolves to an error message, or nothing on success. */
  run: () => Promise<string | void>;
  footer?: Child[];
}

export function createAccountPanel(ui: Ui, options: AccountPanelOptions = {}): View {
  const v = new View('account');
  let screen: Screen = 'signin';
  let email = '';
  let wasConnected = false;
  let timer = 0;

  const go = (next: Screen) => {
    screen = next;
    render();
  };

  const link = (label: string, onClick: () => void) => btn(label, onClick, { class: 'link', kind: 'ghost' });

  function input(label: string, attrs: Record<string, unknown>, hint?: string): { el: HTMLElement; input: HTMLInputElement } {
    const field = h('input', { type: 'text', required: 'true', spellcheck: 'false', autocapitalize: 'none', ...attrs });
    return { input: field, el: h('label', 'account-field', h('span', null, label), field, hint ? h('small', null, hint) : null) };
  }

  function password(label: string, autocomplete: 'current-password' | 'new-password'): { el: HTMLElement; input: HTMLInputElement } {
    const isNew = autocomplete === 'new-password';
    const p = input(label, { type: 'password', autocomplete, minlength: isNew ? MIN_PASSWORD : null, maxlength: 72 });
    const show = btn('Show', () => {
      const hidden = p.input.type === 'password';
      p.input.type = hidden ? 'text' : 'password';
      show.querySelector('span')!.textContent = hidden ? 'Hide' : 'Show';
      show.setAttribute('aria-label', hidden ? 'Hide password' : 'Show password');
    }, { kind: 'ghost', aria: 'Show password' });
    const hint = isNew ? h('small', null, `At least ${MIN_PASSWORD} characters.`) : null;
    // The button sits outside the label so clicking it never re-focuses the field.
    return { input: p.input, el: h('div', 'account-password', p.el, show, hint) };
  }

  const emailInput = () => {
    const f = input('Email', { type: 'email', autocomplete: 'email', inputmode: 'email', maxlength: 254, value: email });
    f.input.addEventListener('input', () => (email = f.input.value));
    return f;
  };

  const codeInput = () => input('Code from the email', {
    inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 16, class: 'account-code',
  });

  function form(spec: FormSpec): void {
    const error = h('p', { class: 'account-error', role: 'alert' });
    const label = h('span', null, spec.submit);
    const submit = h('button', { type: 'submit', class: 'btn primary' }, label);
    let busy = false;
    const el = h('form', {
      class: 'account-form',
      onsubmit: (e: Event) => {
        e.preventDefault();
        if (busy) return;
        busy = submit.disabled = true;
        label.textContent = spec.busy;
        error.textContent = '';
        void spec.run().then((message) => {
          busy = submit.disabled = false;
          label.textContent = spec.submit;
          if (message) error.textContent = message;
        });
      },
    },
    h('h2', null, spec.title), spec.intro ? h('p', 'muted', spec.intro) : null, ...spec.fields, error, submit,
    spec.footer?.length ? h('div', 'account-links', ...spec.footer) : null);
    v.el.replaceChildren(el);
    const first = [...el.querySelectorAll('input')].find((x) => !x.value) ?? el.querySelector('input');
    queueMicrotask(() => first?.focus());
  }

  /** A button that sends another email, with a countdown between sends. */
  function resendButton(send: (email: string) => Promise<Outcome>): HTMLButtonElement {
    const b = link('Send a new code', () => {
      const to = email;
      b.disabled = true;
      void send(to).then((r) => {
        if (r.ok) {
          startCooldown(to);
          ui.toast('New code sent. Use the newest email.', 'success');
        } else ui.toast(r.error.message, 'error');
        tick();
      });
    });
    const text = b.querySelector('span')!;
    const tick = () => {
      const left = Math.ceil(((resendAt.get(cleanEmail(email)) ?? 0) - Date.now()) / 1000);
      b.disabled = left > 0;
      text.textContent = left > 0 ? `Send a new code in ${left}s` : 'Send a new code';
    };
    tick();
    timer = window.setInterval(() => (b.isConnected ? tick() : clearInterval(timer)), 1000);
    return b;
  }

  const guest = () => (options.onGuest ? link('Play as guest', options.onGuest) : null);

  function signIn(): void {
    const mail = emailInput();
    const pass = password('Password', 'current-password');
    form({
      title: 'Sign in',
      intro: 'Save your cities to your account and open them on any computer.',
      fields: [mail.el, pass.el],
      submit: 'Sign in', busy: 'Signing in…',
      run: async () => {
        const r = await account.signIn(email, pass.input.value);
        if (r.ok) return;
        if (r.error.code !== 'email_not_confirmed') return r.error.message;
        const sent = await account.resendSignUpCode(email);
        if (sent.ok) startCooldown(email);
        go('code');
        if (!sent.ok) ui.toast(sent.error.message, 'error');
      },
      footer: [link('Create an account', () => go('signup')), link('Forgot password?', () => go('forgot')), guest()],
    });
  }

  function signUp(): void {
    const name = input('Mayor name', { autocomplete: 'nickname', maxlength: 40 });
    const mail = emailInput();
    const pass = password('Password', 'new-password');
    form({
      title: 'Create your account',
      intro: 'We’ll email you a code to confirm the address is yours.',
      fields: [name.el, mail.el, pass.el],
      submit: 'Create account', busy: 'Creating account…',
      run: async () => {
        if (!name.input.value.trim()) return 'Enter a mayor name.';
        if (pass.input.value.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters for the password.`;
        const r = await account.signUp(email, pass.input.value, name.input.value);
        if (!r.ok) return r.error.message;
        if (r.value) {
          startCooldown(email);
          go('code');
        }
      },
      footer: [link('I already have an account', () => go('signin')), guest()],
    });
  }

  function enterCode(reset: boolean): void {
    const code = codeInput();
    form({
      title: 'Check your email',
      intro: reset
        ? `If ${cleanEmail(email)} has an account, a reset code is on its way. If the email has a link instead, open it in this browser.`
        : `We sent a code to ${cleanEmail(email)}. If the email has a link instead, open it in this browser.`,
      fields: [code.el],
      submit: reset ? 'Continue' : 'Confirm email', busy: 'Checking code…',
      run: async () => {
        const digits = cleanCode(code.input.value);
        if (digits.length < 6 || digits.length > 10) return 'Enter all the digits of the code.';
        const r = await (reset ? account.confirmReset(email, digits) : account.confirmSignUp(email, digits));
        if (!r.ok) return r.error.message;
        update();
      },
      footer: [
        resendButton((to) => (reset ? account.sendResetCode(to) : account.resendSignUpCode(to))),
        link('Use another email', () => go(reset ? 'forgot' : 'signup')),
        link('Back to sign in', () => go('signin')),
      ],
    });
  }

  function forgot(): void {
    const mail = emailInput();
    form({
      title: 'Reset your password',
      intro: 'Enter your account’s email and we’ll send a code.',
      fields: [mail.el],
      submit: 'Send code', busy: 'Sending…',
      run: async () => {
        const r = await account.sendResetCode(email);
        if (!r.ok) return r.error.message;
        startCooldown(email);
        go('resetcode');
      },
      footer: [link('Back to sign in', () => go('signin'))],
    });
  }

  function newPassword(): void {
    const pass = password('New password', 'new-password');
    form({
      title: 'Choose a new password',
      fields: [pass.el],
      submit: 'Save password', busy: 'Saving…',
      run: async () => {
        if (pass.input.value.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
        const r = await account.setPassword(pass.input.value);
        if (!r.ok) return r.error.message;
        ui.toast('Password changed. You’re signed in.', 'success');
      },
    });
  }

  function profile(): void {
    const player = account.player!;
    screen = 'signin';

    const name = h('input', { type: 'text', value: player.displayName, maxlength: 40, 'aria-label': 'Mayor name', spellcheck: 'false' });
    const rename = btn('Save name', () => {
      void account.rename(name.value).then((r) => ui.toast(r.ok ? 'Name saved' : r.error.message, r.ok ? 'success' : 'error'));
    });
    const out = confirmBtn('Sign out', () => {
      void account.signOut().then((r) => ui.toast(r.ok ? 'Signed out. This city stays open.' : r.error.message, r.ok ? 'info' : 'error'));
    });

    const slot = h('input', { type: 'text', value: ui.state().cityName.slice(0, 32), maxlength: 32, 'aria-label': 'Cloud save name' });
    const list = h('div', { class: 'list', 'aria-live': 'polite' }, h('p', 'muted', 'Loading your cities…'));
    let cities: CloudSave[] = [];
    let working = false;

    const refresh = async () => {
      const r = await account.listCities();
      if (!r.ok) {
        list.replaceChildren(h('p', 'bad', r.error.message), btn('Try again', () => void refresh()));
        return;
      }
      cities = r.value;
      list.replaceChildren(...cities.map(row));
      if (!cities.length) list.append(h('p', 'muted', 'No cloud saves yet.'));
    };

    /** One cloud action at a time, so a slow save can't race a load. */
    const once = async (fn: () => Promise<void>) => {
      if (working) return ui.toast('Still working on the last request', 'warning');
      working = true;
      try {
        await fn();
      } finally {
        working = false;
      }
    };

    const row = (c: CloudSave) => h('div', 'list-item',
      h('div', 'grow', h('strong', null, `${c.cityName} — ${c.name}`),
        h('small', null, `${new Date(c.savedAt).toLocaleString()} · ${num(c.population)} residents · ${c.funds === null ? '—' : money(c.funds)} · ${titleCase(c.mode)} · ${num(c.bytes / 1024)} KB`)),
      confirmBtn('Load', () => void once(async () => {
        const r = await account.loadCity(c.id);
        if (!r.ok) return ui.toast(r.error.message, 'error');
        if (ui.report(ui.game.importSave(r.value))) options.onLoaded?.();
      })),
      confirmBtn('Delete', () => void once(async () => {
        const r = await account.deleteCity(c.id);
        if (!r.ok) ui.toast(r.error.message, 'error');
        await refresh();
      }), { kind: 'danger' }));

    let replacing = '';
    const save = btn('Save to cloud', () => {
      const target = slot.value.trim();
      if (!target) return ui.toast('Name this save first', 'warning');
      if (cities.some((c) => c.name === target) && replacing !== target) {
        replacing = target;
        save.querySelector('span')!.textContent = 'Replace saved city?';
        return;
      }
      resetSave();
      void once(async () => {
        const s = ui.state();
        const r = await account.saveCity(target, ui.game.exportSave(), {
          cityName: s.cityName, mode: s.mode, population: s.stats.population, funds: s.municipal.finance.funds,
        });
        ui.toast(r.ok ? `City saved to your account as “${target}”` : r.error.message, r.ok ? 'success' : 'error');
        if (r.ok) await refresh();
      });
    }, { kind: 'primary', icon: 'save' });
    const resetSave = () => {
      replacing = '';
      save.querySelector('span')!.textContent = 'Save to cloud';
    };
    slot.addEventListener('input', resetSave);

    v.el.replaceChildren(
      section('Your account', h('p', 'muted', `Signed in as ${player.email}`), h('div', 'row', name, rename, out)),
      section('Save this city to your account', h('div', 'row', slot, save),
        h('p', 'muted', 'Cloud saves happen when you press the button. Autosave stays on this computer.')),
      section('Cloud saves', list),
    );
    void refresh();
  }

  function render(): void {
    clearInterval(timer);
    if (account.player && account.needsNewPassword) newPassword();
    else if (account.player) {
      // The start screen closes itself once the player is in.
      if (!options.onGuest) profile();
    }
    else if (screen === 'signup') signUp();
    else if (screen === 'code') enterCode(false);
    else if (screen === 'forgot') forgot();
    else if (screen === 'resetcode') enterCode(true);
    else signIn();
  }

  let shown = '';
  const key = () => `${account.player?.id ?? ''}|${account.needsNewPassword}`;
  function update(): void {
    if (key() === shown) return;
    shown = key();
    render();
  }
  const off = account.onChange(() => {
    if (wasConnected && !v.el.isConnected) return off();
    wasConnected ||= v.el.isConnected;
    // Name changes and token refreshes keep whatever is being typed.
    update();
  });
  shown = key();
  render();
  queueMicrotask(() => (wasConnected = v.el.isConnected));
  return v;
}
