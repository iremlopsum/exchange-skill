import { spawnSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

export const BIN = new URL('../../exchange.mjs', import.meta.url).pathname;
export const env = () => ({ ...process.env, EXCHANGE_NO_SERVE: '1' });

export function cli(args, opts = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], { env: env(), encoding: 'utf8', ...opts });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

export function cliAsync(args) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BIN, ...args], { env: env() });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('exit', (code) => resolve({ code, out, err }));
  });
}

export function repo(name) {
  const root = mkdtempSync(join(tmpdir(), 'repos-'));
  const p = join(root, name);
  mkdirSync(join(p, 'src'), { recursive: true });
  execFileSync('git', ['init', '-q', p]);
  return p;
}

export const version = (id) => JSON.parse(cli(['show', id, '--json']).out).doc.meta.version;
