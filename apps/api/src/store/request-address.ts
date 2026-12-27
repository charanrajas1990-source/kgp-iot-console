import { AsyncLocalStorage } from 'node:async_hooks';

/** The address the present request came from, so that every audit entry it causes can show it (scope 5.2). */
export const requestAddress = new AsyncLocalStorage<string>();
