import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { startServer } from '../lib/server.mjs';
import { createExchange } from '../lib/store.mjs';
import * as S from '../lib/state.mjs';
import { repo } from './helpers/cli.mjs';

const id = '2026-12-08-api-refs';
const lines = (n, word) => Array.from({ length: n }, (_, i) => `${word} ${i + 1}`).join('\n') + '\n';
let server, port, api, sha;

before(async () => {
  process.env.EXCHANGE_DIR = mkdtempSync(join(tmpdir(), 'exch-'));
  api = repo('api');
  const git = (...args) => execFileSync('git', ['-C', api, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim();
  writeFileSync(join(api, 'src', 'notes.ts'), lines(40, 'committed'));
  git('add', '.');
  git('commit', '-q', '-m', 'one');
  sha = git('rev-parse', '--short', 'HEAD');
  writeFileSync(join(api, 'src', 'notes.ts'), lines(3, 'working'));
  writeFileSync(join(api, 'src', 'bin.dat'), Buffer.from([1, 0, 2]));
  const outside = mkdtempSync(join(tmpdir(), 'outside-'));
  writeFileSync(join(outside, 'secret.txt'), 'secret');
  symlinkSync(join(outside, 'secret.txt'), join(api, 'src', 'link.txt'));
  mkdirSync(join(api, 'docs'));
  createExchange(S.newDoc({ id, title: 'Refs', mode: 'peer', starter: { name: 'api', path: api }, body: 'Hi.' }));
  server = await startServer({ port: 0 });
  port = server.address().port;
});
after(() => server.close());

function get(path, host = `127.0.0.1:${port}`) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path, headers: { host } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}
const code = (query) => get(`/x/${id}/code/api?${query}`);

test('a pinned reference shows the file at that commit, numbered, with the lines marked', async () => {
  const r = await code(`path=src%2Fnotes.ts&at=${sha}&lines=20-21`);
  assert.equal(r.status, 200, r.body);
  assert.equal(r.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.equal(r.headers['content-security-policy'], "default-src 'none'");
  const out = r.body.split('\n');
  assert.equal(out[0], `api@${sha}:src/notes.ts, lines 20-21 of 40`);
  assert.equal(out[1], '');
  assert.equal(out[2], '  10  committed 10');
  assert.ok(out.includes('> 20  committed 20') && out.includes('> 21  committed 21'));
  assert.equal(out.at(-1), '  31  committed 31');
});

test('a reference without a commit shows the file as it is now', async () => {
  const r = await code('path=src%2Fnotes.ts');
  assert.equal(r.status, 200, r.body);
  assert.equal(r.body, 'api:src/notes.ts, 3 lines, as it is now in the working tree\n\n  1  working 1\n  2  working 2\n  3  working 3');
});

test('a reference past the end of the file shows the end', async () => {
  const r = await code('path=src%2Fnotes.ts&lines=7');
  assert.equal(r.status, 200, r.body);
  assert.match(r.body, /^api:src\/notes\.ts, line 7 of 3, as it is now in the working tree\n\n {2}1 {2}working 1\n/);
});

test('references outside the repo, to .git, to binary files or to unknown files and participants are 404', async () => {
  for (const q of ['path=..%2F..%2Fetc%2Fpasswd', 'path=%2Fetc%2Fpasswd', 'path=src%2F..%2F..%2Fx.ts', 'path=.git%2Fconfig',
    'path=src%2Flink.txt', 'path=src%2Fbin.dat', 'path=src%2Fnope.ts', 'path=docs', `path=src%2Fnope.ts&at=${sha}`,
    'path=src%2Fnotes.ts&at=0000000', 'path=src%2Fnotes.ts&at=HEAD', 'path=src%2Fnotes.ts&lines=x', '']) {
    const r = await code(q);
    assert.equal(r.status, 404, `${q}: ${r.body}`);
    assert.equal(r.headers['content-type'], 'text/plain; charset=utf-8');
  }
  assert.equal((await get(`/x/${id}/code/web?path=src%2Fnotes.ts`)).status, 404);
  assert.equal((await get('/x/2026-12-08-api-nope/code/api?path=src%2Fnotes.ts')).status, 404);
  assert.equal((await get(`/x/${id}/code/api?path=src%2Fnotes.ts`, 'evil.example')).status, 403);
});
