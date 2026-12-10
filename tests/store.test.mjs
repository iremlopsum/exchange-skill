import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, symlinkSync, realpathSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { parse } from '../lib/file.mjs';
import { makeId, nameFor, readExchange, createExchange, mutate, findForRepo, filePath, listExchanges } from '../lib/store.mjs';

const fixture = readFileSync(new URL('./fixtures/library2.md', import.meta.url), 'utf8');
let dir;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'exch-')); process.env.EXCHANGE_DIR = dir; });

// The fixture's second participant (kit) is marked rejoin.
function seed({ id = 'x1', libraryPath = '/tmp/exchange-fixture/kit', status = 'open', state = 'joined' } = {}) {
  const d = parse(fixture);
  d.meta.id = id; d.meta.status = status;
  d.participants[1].path = libraryPath;
  d.participants[1].state = state;
  createExchange(d);
  return d;
}

test('makeId gives date-starter-slug', () => {
  assert.equal(makeId({ starter: 'bff', title: 'Cover images', now: new Date('2026-12-08T10:00:00Z') }), '2026-12-08-bff-cover-images');
});

test('nameFor gives shelf-web, and shelf-web-2 when taken', () => {
  assert.equal(nameFor('/a/Shelf_Web', []), 'shelf-web');
  assert.equal(nameFor('/a/shelf-web', ['shelf-web']), 'shelf-web-2');
});

test('mutate bumps version by 1', async () => {
  seed();
  const d = await mutate('x1', (x) => x);
  assert.equal(d.meta.version, 13);
  assert.equal(readExchange('x1').meta.version, 13);
});

test('mutate with a stale expectVersion throws stale and leaves the file unchanged', async () => {
  seed();
  const before = readFileSync(filePath('x1'), 'utf8');
  await assert.rejects(mutate('x1', (x) => x, { expectVersion: 7 }), { code: 'stale' });
  assert.equal(readFileSync(filePath('x1'), 'utf8'), before);
});

test('two concurrent mutate calls from separate processes both apply, version +2', async () => {
  seed();
  const helper = new URL('./helpers/mutate-child.mjs', import.meta.url).pathname;
  const run = (tag) => new Promise((res, rej) => spawn(process.execPath, [helper, 'x1', tag], { env: process.env, stdio: 'inherit' })
    .on('exit', (c) => (c === 0 ? res() : rej(new Error(`exit ${c}`)))));
  await Promise.all([run('A'), run('B')]);
  const d = readExchange('x1');
  assert.equal(d.meta.version, 14);
  assert.match(d.howItWorks, /A/);
  assert.match(d.howItWorks, /B/);
});

test('findForRepo matches the second participant from a subfolder and through a symlink', () => {
  const repo = mkdtempSync(join(tmpdir(), 'repo-'));
  execFileSync('git', ['init', '-q', repo]);
  mkdirSync(join(repo, 'src', 'deep'), { recursive: true });
  const link = join(tmpdir(), `link-${Date.now()}`);
  symlinkSync(repo, link);
  seed({ libraryPath: link });
  for (const d of [join(repo, 'src', 'deep'), repo, link]) {
    const found = findForRepo(d);
    assert.equal(found.length, 1, d);
    assert.equal(found[0].name, 'kit');
    assert.equal(found[0].state, 'joined');
    assert.equal(found[0].doc.meta.id, 'x1');
  }
  assert.ok(realpathSync(link));
});

test('findForRepo ignores closed exchanges and repos that left, and includes a rejoin', () => {
  const repo = mkdtempSync(join(tmpdir(), 'repo-'));
  seed({ id: 'a', libraryPath: repo, status: 'closed' });
  seed({ id: 'b', libraryPath: repo, state: 'left' });
  assert.deepEqual(findForRepo(repo), []);
  seed({ id: 'c', libraryPath: repo, state: 'rejoin' });
  assert.deepEqual(findForRepo(repo).map((f) => [f.doc.meta.id, f.name, f.state]), [['c', 'kit', 'rejoin']]);
});

test('mutate on a broken file throws bad_file and does not overwrite it', async () => {
  seed();
  const broken = readFileSync(filePath('x1'), 'utf8').replace(/Status: open\n$/, '');
  writeFileSync(filePath('x1'), broken);
  await assert.rejects(mutate('x1', (x) => x), { code: 'bad_file' });
  assert.equal(readFileSync(filePath('x1'), 'utf8'), broken);
});

test('readExchange of a missing id throws not_found; listExchanges lists open first, closed last', () => {
  assert.throws(() => readExchange('nope'), { code: 'not_found' });
  seed({ id: 'c', status: 'closed' });
  seed({ id: 'o' });
  const rows = listExchanges();
  assert.deepEqual(rows.map((x) => x.id), ['o', 'c']);
  assert.ok(!('waitingOn' in rows[0]));
});

test('listExchanges shows a v4 file as old with the old_format message', () => {
  copyFileSync(new URL('./fixtures/v4-peer3.md', import.meta.url), join(dir, 'v4.md'));
  const [row] = listExchanges();
  assert.equal(row.id, 'v4');
  assert.equal(row.status, 'old');
  assert.match(row.error, /exchange\.mjs migrate/);
});

test('listExchanges skips the <id>.v4.md backups that migrate keeps', () => {
  seed({ id: 'm1' });
  copyFileSync(new URL('./fixtures/v4-peer3.md', import.meta.url), join(dir, 'm1.v4.md'));
  assert.deepEqual(listExchanges().map((r) => [r.id, r.status]), [['m1', 'open']]);
});
