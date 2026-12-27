/**
 * Prepares the real console's database: makes the tables and the first Admin, then puts the database
 * address on the clipboard for Vercel's DATABASE_URL setting.
 *   pnpm live-setup
 *   pnpm live-setup 'postgresql://...:[YOUR-PASSWORD]@...'   (then only the password is asked)
 *
 * Asks for everything. The address and the password are not shown while typed and are written to no file.
 * Safe to run again: it only adds what is missing.
 */
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { createAdmin, looksLikeEmail } from '../domain/first-admin.ts';
import { hostedConfig } from '../hosted/runtime.ts';
import { createStores } from '../store/index.ts';
import { ensureTables } from '../store/tables.ts';
import { withPassword } from './database-address.ts';

let hidden = false;
const out = new Writable({ write(chunk, _enc, next) { if (!hidden) process.stdout.write(chunk as Buffer); next(); } });
const rl = createInterface({ input: process.stdin, output: out, terminal: Boolean(process.stdin.isTTY) });
const lines = rl[Symbol.asyncIterator]();
async function ask(question: string, secret = false): Promise<string> {
  process.stdout.write(question);
  hidden = secret;
  const line = await lines.next();
  hidden = false;
  if (secret || !process.stdin.isTTY) process.stdout.write('\n');
  if (line.done) throw new Error('Stopped before the end. Nothing more was changed.');
  return line.value.trim();
}

async function main() {
  console.log('\nKGP Inovation console: set up the real database\n');
  if (!process.argv[2]) console.log('In Supabase: open the project, press Connect, choose "Transaction pooler" (port 6543) and copy the address.');
  // The address with YOUR-PASSWORD still in it is not secret and may be given with the command.
  const given = process.argv[2];
  if (given && !/YOUR-PASSWORD/i.test(given)) throw new Error('Do not put a password on the command line. Leave [YOUR-PASSWORD] in the address.');
  let url: string;
  for (;;) {
    const pasted = given ?? await ask('Paste the address here (it stays hidden), then press Enter: ', true);
    const needsPassword = /\[?YOUR-PASSWORD\]?/i.test(pasted);
    const password = needsPassword ? await ask('Database password (it stays hidden): ', true) : undefined;
    const r = withPassword(pasted, password);
    if ('url' in r) { url = r.url; console.log(`Using ${r.shown}`); break; }
    console.log(r.problem);
    if (given && !needsPassword) throw new Error('The address given with the command cannot be used.');
  }
  const stores = createStores(hostedConfig({ DATABASE_URL: url, WEB_ORIGIN: 'https://console.example.invalid' }));
  try {
    await ensureTables(stores.db);
    console.log('The tables are ready.');
    const users = await stores.users.list();
    if (users.length) {
      console.log(`There ${users.length === 1 ? 'is 1 user' : `are ${users.length} users`} already, so no Admin was added.`);
    } else {
      console.log('\nNow the first Admin, the person who signs in first.');
      let name = '';
      while (name.length < 2) name = await ask('Full name: ');
      let email = '';
      while (!looksLikeEmail(email)) email = await ask('Email address: ');
      const oneTime = await createAdmin(stores, email, name);
      console.log(`\nAdmin created: ${email}`);
      console.log(`One-time password (shown only now): ${oneTime}`);
      console.log('Write it down. The console asks for a new password at the first sign-in.');
    }
  } finally {
    await stores.db.sql?.end();
  }
  const copied = process.platform === 'darwin' && process.stdin.isTTY && spawnSync('pbcopy', { input: url }).status === 0;
  console.log(copied
    ? '\nThe complete database address is on your clipboard. Paste it in Vercel as DATABASE_URL (Production only, Sensitive), and nowhere else.\n'
    : '\nIn Vercel, add the same address with the password in it as DATABASE_URL (Production only, Sensitive).\n');
}

try {
  await main();
} catch (err) {
  const m = (err as Error).message;
  console.error(`\n${/password authentication failed/i.test(m) ? 'Supabase refused the password. Check it, or set a new one under Database, Settings, "Reset database password", then run this again.' : `It did not work: ${m}`}`);
  process.exitCode = 1;
}
rl.close();
process.stdin.unref?.();
