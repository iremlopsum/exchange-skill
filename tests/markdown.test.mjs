import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from '../ui/markdown.js';

test('render escapes a script tag to text', () => {
  const html = render('<script>alert(1)</script>', []);
  assert.ok(!html.includes('<script>'));
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('render drops javascript: links and keeps https links', () => {
  assert.ok(!render('[x](javascript:alert(1))', []).includes('href'));
  assert.match(render('[docs](https://example.com/a?b=1&c=2)', []), /<a href="https:\/\/example\.com\/a\?b=1&amp;c=2" rel="noopener noreferrer" target="_blank">docs<\/a>/);
});

test('render handles inline code, bold and a fenced block', () => {
  assert.equal(render('Use `a<b` and **bold** and *it*', []), '<p>Use <code>a&lt;b</code> and <strong>bold</strong> and <em>it</em></p>');
  assert.equal(render('```js\nconst x = "<y>";\n```', []), '<pre><code>const x = &quot;&lt;y&gt;&quot;;</code></pre>');
});

test('render builds lists and paragraphs', () => {
  assert.equal(render('one\ntwo\n\n- a\n- b\n\n1. c', []), '<p>one<br>two</p><ul><li>a</li><li>b</li></ul><ol><li>c</li></ol>');
});

test('render marks @images as a mention when images is a participant, and leaves @someone alone', () => {
  const html = render('@images and @someone', ['bff', 'web', 'images']);
  assert.match(html, /<span class="mention" data-p="2">@images<\/span>/);
  assert.match(html, /@someone/);
  assert.ok(!html.includes('data-p="undefined"'));
});

test('render links a code reference to a participant\'s file, pinned or not', () => {
  const opts = { base: '/x/2026-12-08-api-t' };
  assert.equal(render('See `api@a1b2c3d:src/x.ts:4-6`.', ['api'], opts),
    '<p>See <a class="code-ref" href="/x/2026-12-08-api-t/code/api?path=src%2Fx.ts&amp;at=a1b2c3d&amp;lines=4-6" target="_blank" rel="noopener"><code>api@a1b2c3d:src/x.ts:4-6</code></a>.</p>');
  assert.match(render('`web:README.md`', ['api', 'web'], opts), /href="\/x\/2026-12-08-api-t\/code\/web\?path=README\.md"/);
  assert.match(render('`web:src/a_b/@types/c.d.ts:12`', ['web'], opts), /path=src%2Fa_b%2F%40types%2Fc\.d\.ts&amp;lines=12"/);
});

test('render leaves code alone that is not a reference to a participant\'s file', () => {
  const opts = { base: '/x/2026-12-08-api-t' };
  for (const code of ['localhost:3001', 'api:hover', 'other:src/x.ts', 'api:/etc/passwd', 'api:../web/x.ts', 'api:src/../../x.ts', 'api@xyz1234:src/x.ts', 'api:src/x.ts:0', 'api:src/x.ts:9-3']) {
    assert.equal(render(`\`${code}\``, ['api'], opts), `<p><code>${code}</code></p>`, code);
  }
  assert.equal(render('`api:src/x.ts`', ['api']), '<p><code>api:src/x.ts</code></p>');
});
