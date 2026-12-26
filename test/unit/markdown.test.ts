import test from "node:test";
import assert from "node:assert/strict";
import { escapeHtml, renderMarkdown } from "../../src/core/markdown";

test("escapeHtml escapes the five special characters", () => {
  assert.equal(
    escapeHtml(`<img src=x onerror="alert('x')"> & more`),
    "&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt; &amp; more",
  );
});

test("renderMarkdown never passes raw HTML through", () => {
  const html = renderMarkdown(
    'Hello <script>alert("x")</script> <img src=x onerror=alert(1)>',
  );
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<img/i);
  assert.match(html, /&lt;script&gt;/);
});

test("renderMarkdown renders headings, emphasis and inline code", () => {
  const html = renderMarkdown("## Findings\n\nThis is **important** and `code`.");
  assert.match(html, /<h2>Findings<\/h2>/);
  assert.match(html, /<strong>important<\/strong>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<p>/);
});

test("renderMarkdown renders bullet and numbered lists", () => {
  const html = renderMarkdown("- one\n- two\n\n1. first\n2. second");
  assert.match(html, /<ul>\n<li>one<\/li>\n<li>two<\/li>\n<\/ul>/);
  assert.match(html, /<ol>\n<li>first<\/li>\n<li>second<\/li>\n<\/ol>/);
});

test("renderMarkdown renders fenced code blocks without formatting inside", () => {
  const html = renderMarkdown("```\nconst a = **not bold**;\n```");
  assert.match(html, /<pre><code>const a = \*\*not bold\*\*;<\/code><\/pre>/);
});

test("renderMarkdown only links http(s) URLs", () => {
  const ok = renderMarkdown("[paper](https://example.org/paper)");
  assert.match(
    ok,
    /<a href="https:\/\/example\.org\/paper" target="_blank" rel="noopener noreferrer">paper<\/a>/,
  );
  const bad = renderMarkdown("[click](javascript:alert(1))");
  assert.doesNotMatch(bad, /<a /);
  const quoted = renderMarkdown('[x](https://example.org/" onmouseover="alert(1))');
  assert.doesNotMatch(quoted, /<a /);
  assert.doesNotMatch(quoted, /onmouseover="/);
});

test("renderMarkdown renders blockquotes and horizontal rules", () => {
  const html = renderMarkdown("> quoted\n\n---");
  assert.match(html, /<blockquote>quoted<\/blockquote>/);
  assert.match(html, /<hr>/);
});

test("renderMarkdown normalises Windows line endings", () => {
  const html = renderMarkdown("line one\r\nline two\r\n\r\nparagraph two");
  assert.match(html, /<p>line one<br>line two<\/p>/);
  assert.match(html, /<p>paragraph two<\/p>/);
});

test("renderMarkdown keeps formatting markers inside inline code literal", () => {
  const html = renderMarkdown(
    "Use `**bold**`, `__under__`, and `[x](https://example.org)` with **real bold**.",
  );
  assert.match(html, /<code>\*\*bold\*\*<\/code>/);
  assert.match(html, /<code>__under__<\/code>/);
  assert.match(html, /<code>\[x\]\(https:\/\/example\.org\)<\/code>/);
  assert.match(html, /<strong>real bold<\/strong>/);
});
