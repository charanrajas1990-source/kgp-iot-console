/** Rules for a device password a person types, used by the page and by the server. */
export const DEVICE_PASSWORD_MIN = 10;
export const DEVICE_PASSWORD_MAX = 64;

/** What is wrong with it in plain words, or null. It is pasted between quotes in the device's code, so quotes, \ and spaces are out. */
export function devicePasswordProblem(password: string, deviceId: string): string | null {
  if (password.length < DEVICE_PASSWORD_MIN) return `Use at least ${DEVICE_PASSWORD_MIN} characters for the device password.`;
  if (password.length > DEVICE_PASSWORD_MAX) return `Use at most ${DEVICE_PASSWORD_MAX} characters for the device password.`;
  if (!/^[\x21-\x7e]+$/.test(password) || /["'\\]/.test(password)) return 'Use only English letters, numbers and signs such as - _ @ # ! in the device password. No spaces, quotes or \\.';
  if (!/[a-z]/i.test(password) || !/\d/.test(password)) return 'Use at least one letter and one number in the device password.';
  if (new Set(password.toLowerCase()).size < 5) return 'Use at least 5 different characters in the device password.';
  if (deviceId.length >= 4 && password.toLowerCase().includes(deviceId.toLowerCase())) return 'Do not use the device ID in the device password.';
  return null;
}
