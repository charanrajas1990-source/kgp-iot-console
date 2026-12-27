/** Puts the password in the address Supabase shows. `shown` has no password in it. */
export function withPassword(pasted: string, password?: string): { url: string; shown: string } | { problem: string } {
  let s = pasted.trim().replace(/^["']|["']$/g, '');
  if (!/^postgres(ql)?:\/\//.test(s)) return { problem: 'That is not a database address. It starts with postgresql://' };
  const mark = /\[?YOUR-PASSWORD\]?/i;
  if (mark.test(s)) {
    if (!password) return { problem: 'The password is missing.' };
    s = s.replace(mark, () => encodeURIComponent(password)); // a function: "$" in a password has no special meaning
  }
  // People often type over YOUR-PASSWORD and leave its square brackets: they are not part of the password.
  s = s.replace(/^(postgres(?:ql)?:\/\/[^:@/]+:)\[([^\]]+)\]@/, '$1$2@');
  let u: URL;
  try { u = new URL(s); } catch { return { problem: 'The address could not be read. Copy it again with the copy button.' }; }
  if (/[^\x21-\x7e]|%E2%80%A6/i.test(u.hostname)) return { problem: 'This address is shortened with "…". Copy the complete one with the copy button in Supabase.' };
  if (!u.password) return { problem: 'The address has no password in it.' };
  if (/^db\..+\.supabase\.co$/.test(u.hostname)) return { problem: 'This is the direct address, which Vercel cannot reach. Choose "Transaction pooler" (port 6543).' };
  if (/pooler\.supabase\.com$/.test(u.hostname) && u.port !== '6543') return { problem: 'This is the session pooler. Choose "Transaction pooler" (port 6543).' };
  return { url: u.toString(), shown: `${u.hostname}:${u.port || 5432}${u.pathname}` };
}
