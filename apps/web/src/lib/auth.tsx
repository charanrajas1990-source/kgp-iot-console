import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Me } from '@kgp/shared';
import { api, ApiError, getMe, onSessionEnded, setCsrf } from './api.ts';
import { live } from './live.ts';
import { setOrg } from './org.ts';
import { refreshPush, turnPushOff } from './push.ts';
import { clearSavedData, connection } from './offline.ts';

type AuthState = { status: 'loading' } | { status: 'signedOut' } | { status: 'signedIn'; me: Me };

interface AuthApi {
  state: AuthState;
  /** Signs in, or returns a challenge when the authenticator code is still needed. */
  login(email: string, password: string): Promise<Me | { challenge: string }>;
  secondStep(challenge: string, code: string): Promise<Me>;
  /** Takes a fresh copy of "me" from the server, after a change on My profile. */
  refresh(me: Me): void;
  logout(): Promise<void>;
  changePassword(current: string, next: string): Promise<void>;
}

const Ctx = createContext<AuthApi | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' });

  const signedIn = useCallback((me: Me) => {
    setCsrf(me.csrfToken);
    setOrg(me.org);
    setState({ status: 'signedIn', me });
    if (me.csrfToken) void refreshPush(me.pushKey).catch(() => undefined);
  }, []);
  const signedOut = useCallback(() => {
    setCsrf('');
    live.stop();
    void clearSavedData();
    setState({ status: 'signedOut' });
  }, []);

  useEffect(() => {
    onSessionEnded(signedOut);
    getMe().then(signedIn).catch((e) => { if (e instanceof ApiError) signedOut(); else signedOut(); });
    // A saved copy of "me" has no CSRF token. When the server answers again, fetch a fresh one.
    return connection.whenBack(() => { getMe().then(signedIn).catch(() => undefined); });
  }, [signedIn, signedOut]);

  const value: AuthApi = {
    state,
    async login(email, password) {
      const r = await api<Me | { code: 'SECOND_STEP'; challenge: string }>('POST', '/auth/login', { email, password });
      if ('challenge' in r) return { challenge: r.challenge };
      await clearSavedData(); // nothing from a previous person stays on this device
      signedIn(r);
      return r;
    },
    async secondStep(challenge, code) {
      const me = await api<Me>('POST', '/auth/login/second-step', { challenge, code });
      await clearSavedData();
      signedIn(me);
      return me;
    },
    refresh(me) { signedIn(me); },
    async logout() {
      // This device must not show the next person this person's alerts.
      await turnPushOff().catch(() => undefined);
      try { await api('POST', '/auth/logout'); } finally { signedOut(); }
    },
    async changePassword(currentPassword, newPassword) {
      const me = await api<Me>('POST', '/auth/change-password', { currentPassword, newPassword });
      signedIn(me);
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}

export function useMe(): Me {
  const { state } = useAuth();
  if (state.status !== 'signedIn') throw new Error('not signed in');
  return state.me;
}
