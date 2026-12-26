/** Shared by the app and its service worker. */
export const API_CACHE = 'kgp-saved-readings-v1';
/** Set by the service worker on a saved copy served because the network failed. */
export const OFFLINE_HEADER = 'x-kgp-offline-copy';
/** When the saved copy was received from the server. */
export const SAVED_AT_HEADER = 'x-kgp-saved-at';
