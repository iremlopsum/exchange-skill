import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, existsSync, readFileSync, writeFileSync, truncateSync, readdirSync, utimesSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse, serialize, assertSafeBody } from '../lib/file.mjs';
import { readExchange, listExchanges, attachmentsDir, filePath } from '../lib/store.mjs';
import { startServer } from '../lib/server.mjs';
import { post as statePost } from '../lib/state.mjs';
import { cli, repo, version } from './helpers/cli.mjs';
import { peers, joinAll } from './helpers/docs.mjs';

const PIXEL = new URL('./fixtures/pixel.png', import.meta.url).pathname;
const PNG = readFileSync(PIXEL);

let id, scratch;
beforeEach(() => {
  process.env.EXCHANGE_DIR = mkdtempSync(join(tmpdir(), 'exch-'));
  scratch = mkdtempSync(join(tmpdir(), 'att-'));
  const api = repo('api'), web = repo('web');
  const r = cli(['start', '--title', 'Pics', '--mode', 'peer', '--starter', api, '--name', 'api', '--body', 'Opening.']);
  assert.equal(r.code, 0, r.err);
  id = /^id: (.+)$/m.exec(r.out)[1];
  assert.equal(cli(['join', id, '--dir', web, '--name', 'web']).code, 0);
  assert.equal(cli(['begin', id]).code, 0);
});

const post = (extra) => cli(['post', id, '--as', 'web', '--since', String(version(id)), ...extra]);
const fileIn = (name, bytes) => { const p = join(scratch, name); writeFileSync(p, bytes); return p; };

test('post --attach copies the image and records it', () => {
  const r = post(['--body', 'The form looks like this.', '--attach', PIXEL]);
  assert.equal(r.code, 0, r.err);
  const file = join(process.env.EXCHANGE_DIR, id, 'files', 'm2-web-1.png');
  assert.ok(existsSync(file));
  assert.deepEqual(readFileSync(file), PNG);
  assert.deepEqual(readExchange(id).messages.at(-1).attachments, ['m2-web-1.png']);
  assert.match(r.out, new RegExp(`^  attached: ${resolve(file)}$`, 'm'));
  const shown = cli(['show', id]).out;
  assert.match(shown, new RegExp(`^### m2-web · .*\\n  attached: ${resolve(file)}$`, 'm'));
  // The exchange's folder isn't mistaken for an exchange.
  assert.equal(listExchanges().length, 1);
});

test('an image-only post is allowed, a post with neither text nor image is not', () => {
  assert.equal(post(['--attach', PIXEL]).code, 0);
  assert.equal(readExchange(id).messages.at(-1).body, '');
  assert.equal(post([]).code, 2);
});

test('two --attach flags give -1 and -2', () => {
  const jpg = fileIn('shot.jpeg', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]));
  const r = post(['--body', 'Two.', '--attach', PIXEL, '--attach', jpg]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readExchange(id).messages.at(-1).attachments, ['m2-web-1.png', 'm2-web-2.jpg']);
  assert.deepEqual(readdirSync(attachmentsDir(id)).sort(), ['m2-web-1.png', 'm2-web-2.jpg']);
});

test('note --attach attaches the image to a developer note', () => {
  const r = cli(['note', id, '--via', 'web-tab', '--attach', PIXEL]);
  assert.equal(r.code, 0, r.err);
  const m = readExchange(id).messages.at(-1);
  assert.deepEqual([m.id, m.via, m.body, m.attachments], ['m2-developer', 'web-tab', '', ['m2-developer-1.png']]);
});

function assertRefused(r) {
  assert.equal(r.code, 2, r.out + r.err);
  assert.match(r.err, /^bad_state: /);
  assert.equal(readExchange(id).messages.length, 1);
  assert.ok(!existsSync(attachmentsDir(id)) || readdirSync(attachmentsDir(id)).length === 0);
}

test('a file whose bytes aren\'t an image is refused even if named .png', () => {
  assertRefused(post(['--body', 'x', '--attach', PIXEL, '--attach', fileIn('fake.png', 'just text, not a picture')]));
});

test('an SVG is refused', () => {
  assertRefused(post(['--body', 'x', '--attach', fileIn('a.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')]));
});

test('a missing file or a folder is refused', () => {
  assertRefused(post(['--body', 'x', '--attach', join(scratch, 'nope.png')]));
  assertRefused(post(['--body', 'x', '--attach', scratch]));
});

test('a file over 10 MB is refused', () => {
  const big = fileIn('big.png', PNG);
  truncateSync(big, 10 * 1024 * 1024 + 1);
  assertRefused(post(['--body', 'x', '--attach', big]));
});

test('post --attach copies a text file under its own extension', () => {
  const log = fileIn('Test-Output.LOG', 'FAIL notes.test.ts\n  expected 404, got 500 — ü\n');
  const json = fileIn('payload.json', '{"id": 7}');
  const r = post(['--body', 'The run fails.', '--attach', log, '--attach', json]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readExchange(id).messages.at(-1).attachments, ['m2-web-1.log', 'm2-web-2.json']);
  const file = join(attachmentsDir(id), 'm2-web-1.log');
  assert.equal(readFileSync(file, 'utf8'), 'FAIL notes.test.ts\n  expected 404, got 500 — ü\n');
  assert.match(r.out, new RegExp(`^  attached: ${resolve(file)}$`, 'm'));
});

test('every listed text extension is kept', () => {
  const exts = ['txt', 'log', 'md', 'json', 'csv', 'yaml', 'yml', 'diff', 'patch'];
  const r = post(['--body', 'All.', ...exts.flatMap((e) => ['--attach', fileIn(`f.${e}`, 'text')])]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readExchange(id).messages.at(-1).attachments, exts.map((e, i) => `m2-web-${i + 1}.${e}`));
});

test('a text-only post is allowed', () => {
  assert.equal(post(['--attach', fileIn('out.txt', 'ok')]).code, 0);
  assert.equal(readExchange(id).messages.at(-1).body, '');
});

test('a text file with a NUL byte or broken UTF-8 is refused', () => {
  assertRefused(post(['--body', 'x', '--attach', fileIn('a.log', Buffer.from('ok\0ok'))]));
  assertRefused(post(['--body', 'x', '--attach', fileIn('b.log', Buffer.from([0x6f, 0x6b, 0xff, 0xfe]))]));
});

test('a text file over 1 MB is refused, and other extensions are refused with the list', () => {
  const big = fileIn('big.log', Buffer.alloc(1024 * 1024 + 1, 0x61));
  const r = post(['--body', 'x', '--attach', big]);
  assertRefused(r);
  assert.match(r.err, /larger than 1 MB/);
  const ts = post(['--body', 'x', '--attach', fileIn('notes.ts', 'export {}')]);
  assertRefused(ts);
  assert.match(ts.err, /\.txt, \.log, \.md, \.json, \.csv, \.yaml, \.yml, \.diff or \.patch/);
});

test('a post the exchange refuses leaves no file behind', () => {
  assert.equal(cli(['close', id]).code, 0);
  assertRefused(post(['--body', 'x', '--attach', PIXEL]));
});

test('the Attached line round-trips through parse and serialize', () => {
  let d = joinAll(peers());
  d = statePost(d, { name: 'web', body: 'See both.', attachments: ['m2-web-1.png', 'm2-web-2.webp'] });
  d.meta.version += 1;
  const text = serialize(d);
  assert.match(text, /^### m2-web · \S+ · v\d+\nAttached: m2-web-1\.png, m2-web-2\.webp\n\nSee both\.$/m);
  assert.deepEqual(parse(text), d);
  assert.deepEqual(parse(text).messages[0].attachments, []);
  assert.ok(!/^Attached:/m.test(serialize(joinAll(peers()))));
});

test('parse refuses attachment names that are not this message\'s images', () => {
  let d = joinAll(peers());
  d = statePost(d, { name: 'web', body: 'x', attachments: ['m2-web-1.png'] });
  const text = serialize(d);
  for (const bad of ['m2-web-1.svg', 'm2-web-1.html', 'm2-web-1.ts', 'm3-web-1.png', '../m2-web-1.png', 'm2-web-1.png, m2-web-1.png']) {
    assert.throws(() => parse(text.replace('Attached: m2-web-1.png', `Attached: ${bad}`)), { code: 'bad_file' }, bad);
  }
});

test('text attachment names round-trip through parse and serialize', () => {
  let d = joinAll(peers());
  d = statePost(d, { name: 'web', body: 'Logs.', attachments: ['m2-web-1.log', 'm2-web-2.patch', 'm2-web-3.png'] });
  d.meta.version += 1;
  assert.deepEqual(parse(serialize(d)), d);
});

test('parse refuses an Attached line anywhere but right after a message heading', () => {
  let d = joinAll(peers());
  d = statePost(d, { name: 'web', body: 'x', attachments: ['m2-web-1.png'] });
  const text = serialize(d);
  const cases = [
    text.replace('Attached: m2-web-1.png\n\nx', '\nAttached: m2-web-1.png\n\nx'),
    text.replace('Attached: m2-web-1.png\n\nx', 'Attached: m2-web-1.png\nAttached: m2-web-1.png\n\nx'),
    text.replace('Attached: m2-web-1.png\n\nx', 'Attached: m2-web-1.png\n\nx\nAttached: m2-web-1.png'),
    text.replace('## Messages\n', '## Messages\n\nAttached: m2-web-1.png\n'),
    text.replace('\nStatus: open', '## Thread m2-web (web) · v9\n\n#### web · 2026-12-08T10:00Z · v9\nAttached: m2-web-1.png\n\nhi\n\nStatus: open'),
  ];
  for (const bad of cases) assert.throws(() => parse(bad), { code: 'bad_file' }, bad);
});

test('a body line starting with Attached: is refused', () => {
  assert.throws(() => assertSafeBody('hi\nAttached: m2-web-1.png'), { code: 'bad_body' });
  assertSafeBody('Not Attached: here');
});

// ---- Server ----

let server, port;
before(async () => { server = await startServer({ port: 0 }); port = server.address().port; });
after(() => server.close());

function raw(method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, buf, json: () => JSON.parse(buf.toString()) });
      });
    });
    // The server may close the socket after a refused upload while the body is still going out.
    req.on('error', (e) => (e.code === 'EPIPE' || e.code === 'ECONNRESET' ? null : reject(e)));
    if (body !== undefined) req.write(body);
    req.end();
  });
}
const upload = (bytes, type = 'image/png', headers = {}, x = id) => raw('POST', `/api/x/${x}/upload`, { headers: { 'content-type': type, ...headers }, body: bytes });
const action = (payload) => raw('POST', `/api/x/${id}/action`, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });

test('GET files/<name> serves the image with nosniff; ../ and unknown names are 404', async () => {
  assert.equal(post(['--body', 'x', '--attach', PIXEL]).code, 0);
  const r = await raw('GET', `/x/${id}/files/m2-web-1.png`);
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'image/png');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(r.buf, PNG);
  writeFileSync(join(process.env.EXCHANGE_DIR, 'secret.png'), PNG);
  for (const p of [`/x/${id}/files/m3-web-1.png`, `/x/${id}/files/..%2F..%2F${id}.md`, `/x/${id}/files/%2E%2E%2Fsecret.png`,
    `/x/..%2F${id}/files/m2-web-1.png`, `/x/${id}/files/m2-web-1.svg`, `/x/nope/files/m2-web-1.png`]) {
    assert.equal((await raw('GET', p)).status, 404, p);
  }
  assert.equal((await raw('GET', `/x/${id}/files/m2-web-1.png`, { headers: { host: 'evil.example' } })).status, 403);
});

test('GET files/<name> serves a text attachment as plain UTF-8 text with nosniff', async () => {
  assert.equal(post(['--body', 'x', '--attach', fileIn('page.md', '<script>alert(1)</script> ü')]).code, 0);
  const r = await raw('GET', `/x/${id}/files/m2-web-1.md`);
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.equal(r.headers['content-security-policy'], "default-src 'none'");
  assert.equal(r.buf.toString(), '<script>alert(1)</script> ü');
});

test('upload then note with the token attaches the image to the developer note', async () => {
  const u = await upload(PNG);
  assert.equal(u.status, 200);
  const { token } = u.json();
  assert.match(token, /^[0-9a-f-]{36}$/);
  const r = await action({ action: 'note', text: '', attachments: [token] });
  assert.equal(r.status, 200, r.buf.toString());
  const m = readExchange(id).messages.at(-1);
  assert.deepEqual([m.author, m.via, m.attachments], ['developer', 'page', ['m2-developer-1.png']]);
  assert.deepEqual(readFileSync(join(attachmentsDir(id), 'm2-developer-1.png')), PNG);
  assert.deepEqual(readdirSync(join(attachmentsDir(id), '.pending')), []);
  // A token is used once.
  assert.equal((await action({ action: 'note', text: 'again', attachments: [token] })).status, 400);
});

test('a note with an unknown token is 400 and changes nothing', async () => {
  const { token } = (await upload(PNG)).json();
  for (const attachments of [['0b6f7c62-1d1e-4f4e-9d55-3c8f0a1b2c3d'], ['../../x'], 'abc', [7], [token, token]]) {
    const r = await action({ action: 'note', text: 'hi', attachments });
    assert.equal(r.status, 400, JSON.stringify(attachments));
  }
  assert.equal(readExchange(id).messages.length, 1);
});

test('a note the exchange refuses puts the upload back', async () => {
  const { token } = (await upload(PNG)).json();
  assert.equal(cli(['close', id]).code, 0);
  assert.equal((await action({ action: 'note', text: 'late', attachments: [token] })).status, 409);
  assert.deepEqual(readdirSync(join(attachmentsDir(id), '.pending')), [`${token}.png`]);
  assert.ok(!existsSync(join(attachmentsDir(id), 'm2-developer-1.png')));
});

test('upload refuses non-images, other types, foreign origins and files over 10 MB', async () => {
  assert.equal((await upload(Buffer.from('<svg/>'), 'image/svg+xml')).status, 415);
  assert.equal((await upload(Buffer.from('not a picture'))).status, 400);
  assert.equal((await upload(PNG, 'image/png', { origin: 'http://evil.example' })).status, 403);
  assert.equal((await upload(PNG, 'image/png', { 'content-length': String(10 * 1024 * 1024 + 1) })).status, 413);
  const big = Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]);
  assert.equal((await upload(big)).status, 413);
  assert.ok(!existsSync(join(attachmentsDir(id), '.pending')) || readdirSync(join(attachmentsDir(id), '.pending')).length === 0);
});

test('an upload clears pending files older than an hour', async () => {
  const pending = join(attachmentsDir(id), '.pending');
  mkdirSync(pending, { recursive: true });
  const old = join(pending, '11111111-1111-4111-8111-111111111111.png');
  writeFileSync(old, PNG);
  const t = (Date.now() - 2 * 3600_000) / 1000;
  utimesSync(old, t, t);
  await upload(PNG);
  assert.ok(!existsSync(old));
  assert.equal(readdirSync(pending).length, 1);
});

// A real exchange file sits next to EXCHANGE_DIR, so a path that escaped the folder would find it.
test('ids that are not of the makeId shape are refused without touching files outside the folder', async () => {
  const parent = join(process.env.EXCHANGE_DIR, '..');
  const name = `outside-${process.pid}-${Date.now()}`;
  copyFileSync(filePath(id), join(parent, `${name}.md`));
  try {
    const r = await raw('POST', `/api/x/..%2F${name}/action`, { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'pause' }) });
    assert.equal(r.status, 404);
    assert.equal((await raw('POST', '/api/x/..%2F..%2Ftmp%2Ffoo/action', { headers: { 'content-type': 'application/json' }, body: '{"action":"pause"}' })).status, 404);
    assert.equal((await raw('GET', `/api/x/..%2F${name}`)).status, 404);
    assert.equal((await upload(PNG, 'image/png', {}, `..%2F${name}`)).status, 404);
    const shown = cli(['show', `../${name}`]);
    assert.equal(shown.code, 1);
    assert.match(shown.err, /^not_found: /);
    assert.equal(cli(['show', '../x']).code, 1);
    assert.equal(cli(['note', `../${name}`, '--via', 'page', '--body', 'x']).code, 1);
    assert.equal(readFileSync(join(parent, `${name}.md`), 'utf8'), readFileSync(filePath(id), 'utf8'));
    assert.ok(!existsSync(join(parent, `${name}.md.lock`)) && !existsSync(join(parent, name)));
  } finally { rmSync(join(parent, `${name}.md`), { force: true }); }
});

test('migrate ignores the exchange folders', () => {
  assert.equal(post(['--body', 'x', '--attach', PIXEL]).code, 0);
  const r = cli(['migrate']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim().split('\n').length, 1);
  assert.ok(existsSync(filePath(id)));
});
