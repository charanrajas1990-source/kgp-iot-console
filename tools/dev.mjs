// Starts everything for local development: local infrastructure, seed, API, simulator, web.
// Development only. Ctrl+C stops all of it.
import { spawn } from 'node:child_process';
import { connect } from 'node:net';

const procs = [];
const run = (name, cmd, args, opts = {}) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...opts.env } });
  const tag = `[${name}]`.padEnd(10);
  const out = (b) => b.toString().split('\n').filter(Boolean).forEach((l) => console.log(tag, l));
  p.stdout.on('data', out);
  p.stderr.on('data', out);
  procs.push(p);
  return p;
};
const waitPort = (port) => new Promise((ok) => {
  const tryOnce = () => { const s = connect(port, '127.0.0.1'); s.on('connect', () => { s.end(); ok(); }); s.on('error', () => setTimeout(tryOnce, 300)); };
  tryOnce();
});
const once = (p) => new Promise((ok, fail) => p.on('exit', (c) => (c === 0 ? ok() : fail(new Error(`exit ${c}`)))));

const busy = (port) => new Promise((ok) => { const s = connect(port, '127.0.0.1'); s.on('connect', () => { s.end(); ok(true); }); s.on('error', () => ok(false)); });
for (const port of [Number(process.env.PORT ?? 3100), 5173, 3999, ...(process.env.LOCAL_INFRA === 'docker' ? [] : [1883, 8000])]) {
  if (await busy(port)) { console.error(`Port ${port} is already in use by another program. Stop it or change the port, then try again.`); process.exit(1); }
}
const useDocker = process.env.LOCAL_INFRA === 'docker';
if (!useDocker) run('infra', 'pnpm', ['--silent', 'infra']);
await Promise.all([waitPort(1883), waitPort(8000)]);
await once(run('seed', 'pnpm', ['--silent', 'seed']));
run('api', 'pnpm', ['--silent', 'api']);
await waitPort(Number(process.env.PORT ?? 3100));
run('sim', 'pnpm', ['--silent', 'sim']);
run('web', 'pnpm', ['--silent', 'web']);

const stop = () => { procs.forEach((p) => p.kill('SIGTERM')); setTimeout(() => process.exit(0), 500); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
