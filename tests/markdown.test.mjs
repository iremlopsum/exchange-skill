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
