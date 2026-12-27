import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { setDisplayZone, type Me } from '@kgp/shared';
import { api, ApiError, getMe, setCsrf, whenSignedOut } from './api';

type State = { status: 'loading' | 'out' | 'in' | 'unreachable'; me: Me | null };
interface Session extends State { fresh: boolean; signedIn: (me: Me) => void; signOut: () => Promise<void>; check: () => void }
const Ctx = createContext<Session | null>(null);
export const useSession = () => useContext(Ctx)!;
export const useMe = () => useSession().me!;

export function SessionProvider({ children }: { children: ReactNode }) {
  const [s, setS] = useState<State>({ status: 'loading', me: null });
  /** True after typing the password now, false when the app was opened with a kept session. */
  const [fresh, setFresh] = useState(false);
  const take = useCallback((me: Me) => { setCsrf(me.csrfToken); setDisplayZone(me.org.timeZone); setS({ status: 'in', me }); }, []);
  const out = useCallback(() => { setCsrf(undefined); setFresh(false); setS({ status: 'out', me: null }); }, []);
  const check = useCallback(() => {
    setS((x) => (x.me ? x : { status: 'loading', me: null }));
    getMe().then(take).catch((e: unknown) => {
      if (e instanceof ApiError && e.status === 401) out(); else setS((x) => (x.me ? x : { status: 'unreachable', me: null }));
    });
  }, [take, out]);
  useEffect(() => { whenSignedOut(out); check(); }, [check, out]);
  // Role, locations and the session itself may have changed while the app was closed.
  useEffect(() => { const sub = AppState.addEventListener('change', (a) => { if (a === 'active') check(); }); return () => sub.remove(); }, [check]);
  const signedIn = (me: Me) => { setFresh(true); take(me); };
  const signOut = async () => { await api('POST', '/auth/logout').catch((e: unknown) => { if (!(e instanceof ApiError && e.status === 401)) throw e; }); out(); };
  return <Ctx.Provider value={{ ...s, fresh, signedIn, signOut, check }}>{children}</Ctx.Provider>;
}

/** Loads a page of data and, while its screen is in front and the app is open, loads it again every `everyMs`. */
export function useLoad<T>(path: string | null, everyMs: number, focused: boolean) {
  const [state, setState] = useState<{ path: string | null; data: T | null; at: Date | null; error: string }>({ path, data: null, at: null, error: '' });
  const turn = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const mine = ++turn.current;
    try {
      const data = await api<T>('GET', path);
      if (mine === turn.current) setState({ path, data, at: new Date(), error: '' });
    } catch (e) {
      if (mine === turn.current) setState((x) => ({ ...(x.path === path ? x : { path, data: null, at: null }), error: e instanceof ApiError ? e.message : 'Error' }));
    }
  }, [path]);
  useEffect(() => {
    if (!focused) return;
    let id: ReturnType<typeof setInterval> | undefined;
    const start = () => { stop(); void load(); if (everyMs) id = setInterval(() => void load(), everyMs); };
    const stop = () => { if (id) clearInterval(id); id = undefined; };
    start();
    const sub = AppState.addEventListener('change', (a) => (a === 'active' ? start() : stop()));
    return () => { stop(); sub.remove(); turn.current++; };
  }, [load, everyMs, focused]);
  // Data of the previous filter is never shown under the new one.
  const same = state.path === path;
  return { data: same ? state.data : null, at: same ? state.at : null, error: same ? state.error : '', reload: load };
}
