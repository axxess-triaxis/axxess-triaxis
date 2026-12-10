import { test } from "node:test";
import assert from "node:assert/strict";
import { absolutize, groupRepos, renderPage, renderSummary, rewriteReadme, slug, stripHtmlComments } from "./gitbook-docs.mjs";

const ctx = { owner: "o", repo: "r", branch: "main" };

test("slug lowercases and dashes", () => {
  assert.equal(slug("GALL-e-LEO"), "gall-e-leo");
  assert.equal(slug("AXXESSTRIAXIS"), "axxesstriaxis");
});

test("absolutize leaves absolute URLs and anchors alone", () => {
  for (const u of ["https://x.y/z", "mailto:a@b.c", "#section", "//cdn.example/x.png"]) {
    assert.equal(absolutize(u, { ...ctx, image: false }), u);
  }
});

test("absolutize maps relative paths to blob and raw URLs", () => {
  assert.equal(absolutize("./docs/a.md", { ...ctx, image: false }), "https://github.com/o/r/blob/main/docs/a.md");
  assert.equal(absolutize("img/x.png", { ...ctx, image: true }), "https://raw.githubusercontent.com/o/r/main/img/x.png");
});

test("rewriteReadme drops the first H1 and HTML comments and fixes links", () => {
  const md = "# Title\n<!-- hidden -->\nSee [docs](docs/a.md) and ![logo](logo.png \"Logo\").\n<img src=\"a.svg\"> <a href=\"https://k.l\">k</a>\n[ref]: guide.md\n";
  const out = rewriteReadme(md, ctx);
  assert.ok(!out.includes("# Title"));
  assert.ok(!out.includes("hidden"));
  assert.ok(out.includes("[docs](https://github.com/o/r/blob/main/docs/a.md)"));
  assert.ok(out.includes("![logo](https://raw.githubusercontent.com/o/r/main/logo.png \"Logo\")"));
  assert.ok(out.includes("src=\"https://raw.githubusercontent.com/o/r/main/a.svg\""));
  assert.ok(out.includes("href=\"https://k.l\""));
  assert.ok(out.includes("[ref]: https://github.com/o/r/blob/main/guide.md"));
});

test("stripHtmlComments leaves no comment opener behind", () => {
  assert.equal(stripHtmlComments("a<!-- x -->b"), "ab");
  assert.ok(!stripHtmlComments("<!<!-- x -->-- y -->z").includes("<!--"));
  assert.ok(!stripHtmlComments("text <!-- unclosed").includes("<!--"));
});

test("groupRepos keeps known groups in order and puts the rest last", () => {
  const sections = groupRepos([{ name: "zeta" }, { name: "asura" }, { name: "AXXESSTRIAXIS" }]);
  assert.deepEqual(sections.map(([t, items]) => [t, items.map((r) => r.name)]), [
    ["AXXESS TRIaxis and the AXXESS Suite", ["AXXESSTRIAXIS"]],
    ["Research and hackathon projects", ["asura"]],
    ["Other projects", ["zeta"]],
  ]);
});

test("renderPage writes front matter, a facts table and a stub without README", () => {
  const repo = { name: "r", description: "A repo", language: "Go", default_branch: "main", pushed_at: "2026-12-01T00:00:00Z", license: null };
  const page = renderPage(repo, null, "o");
  assert.ok(page.startsWith("---\ndescription: \"A repo\"\n---\n\n# r\n"));
  assert.ok(page.includes("| Language | Go |"));
  assert.ok(page.includes("no README yet"));
});

test("renderSummary links every repo page", () => {
  const out = renderSummary([["G", [{ name: "A-b" }]]]);
  assert.ok(out.includes("* [A-b](repos/a-b.md)"));
});
