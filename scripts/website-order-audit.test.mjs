import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const site = new URL("../website/", import.meta.url);
const read = name => readFileSync(new URL(name, site), "utf8").replace(/\r\n/g, "\n");
const html = read("order-audit.html");

test("the audit is discoverable and has a current share image and browser assets", () => {
  assert.match(read("index.html"), /href="order-audit\.html" data-order-lab/);
  assert.ok(read("sitemap.xml").includes("<loc>https://www.termexo.com/order-audit.html</loc>"));
  assert.doesNotMatch(html, /<form\b/);
  assert.match(html, /role="status" aria-live="polite"/);
  for (const asset of ["order-audit.js", "order-audit.css", "home.css", "assets/order-audit.png"]) {
    const data = asset.endsWith(".png") ? readFileSync(new URL(asset, site)) : read(asset);
    const version = createHash("sha256").update(data).digest("hex").slice(0, 12);
    assert.ok(html.includes(asset + "?v=" + version + '"'), asset);
  }
});

// Exercise the real event handlers with storage unavailable, as in a restricted webview.
function audit(lang, navigator = {}) {
  const element = () => ({
    classList: { toggle() {} },
    addEventListener(event, handler) { this[event] = handler; },
    focus() { this.focused = true; },
    select() { this.selected = true; },
    setAttribute(key, value) { this[key] = value; },
    replaceChildren(...nodes) { this.children = nodes; },
    append(child) { this.mark = child.textContent; },
  });
  const ids = Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, element()]));
  const method = { value: "rows", focus() { this.focused = true; } };
  const selectors = {
    ".audit-lab": element(), ".id-grid": element(), ".result": element(), ".repo-link": element(),
    'input[name="check"]:checked': method,
    'input[value="rows"]': {
      set checked(value) { if (value) method.value = "rows"; },
      focus() { method.focus(); },
    },
    h1: element(),
  };
  const buttons = ["en", "zh"].map(language => ({ ...element(), dataset: { language } }));
  const document = {
    documentElement: {},
    createElement: element,
    getElementById: id => ids[id],
    querySelector: selector => selectors[selector],
    querySelectorAll: selector => selector === "[data-language]" ? buttons : [],
  };
  const location = new URL("https://example.org/view?lang=" + lang + "&preview=1#result");
  vm.runInNewContext(read("order-audit.js"), { document, URL, URLSearchParams, location, navigator });
  function check(value, corrected = false) {
    method.value = value;
    ids.corrected.checked = corrected;
    selectors[".audit-lab"].change();
    return [ids.expected.textContent, ids.observed.textContent];
  }
  return { check, ids, method, buttons, grid: selectors[".id-grid"], document };
}

test("the balanced export passes both totals and exposes exactly four incorrect frequencies", () => {
  const { check, ids, grid } = audit("en");
  assert.deepEqual(check("rows"), [37, 37]);
  assert.deepEqual(check("sum"), [703, 703]);
  assert.deepEqual(check("ids"), [37, 35]);
  assert.equal(grid.children.length, 37);
  assert.deepEqual(grid.children.filter(e => e.mark !== "×1").map(e => e.textContent + e.mark),
    ["18×0", "19×2", "20×2", "21×0"]);
  assert.equal(ids.cli.textContent, "node check.mjs balanced");
  assert.deepEqual(check("ids", true), [37, 37]);
  assert.ok(grid.children.every(e => e.mark === "×1"));
  assert.equal(ids.cli.textContent, "node check.mjs paid");
});

test("switching language keeps the comparison and reset restores the original export", () => {
  const { check, ids, method, buttons, document } = audit("zh");
  assert.match(ids.example.href, /README\.cn\.md$/);
  check("ids", true);
  assert.match(ids.verdict.textContent, /各出现一次/);
  buttons[0].click();
  assert.equal(document.documentElement.lang, "en");
  assert.match(ids.example.href, /tree\/main\/examples\/order-audit$/);
  assert.match(ids.verdict.textContent, /appear once/);
  assert.equal(ids.corrected.checked, true);
  ids.restart.click();
  assert.equal(method.value, "rows");
  assert.match(ids.verdict.textContent, /number of rows/);
  assert.equal(ids.corrected.checked, false);
  assert.equal(method.focused, true);
  assert.equal(ids.cli.textContent, "node check.mjs balanced");
});

test("sharing publishes only the canonical challenge link in the current language", async () => {
  let data;
  const { ids, check, buttons } = audit("en", { share: async payload => { data = payload; } });
  check("ids", true);
  buttons[1].click();
  await ids.share.click();
  assert.deepEqual(Object.keys(data).sort(), ["title", "url"]);
  assert.equal(data.url, "https://www.termexo.com/order-audit.html?lang=zh");
  assert.equal(ids.corrected.checked, true);
  assert.equal(ids.share.disabled, false);
});

test("cancelling a share keeps the clipboard untouched and the control usable", async () => {
  let writes = 0;
  const { ids } = audit("en", {
    share: async () => { throw Object.assign(new Error(), { name: "AbortError" }); },
    clipboard: { writeText: async () => { writes++; } },
  });
  await ids.share.click();
  assert.equal(writes, 0);
  assert.equal(ids["share-note"].textContent, "");
  assert.equal(ids["share-url"].hidden, true);
  assert.equal(ids.share.disabled, false);
});

test("copy, denied clipboard and blocked native sharing have accessible results", async () => {
  let copied;
  const { ids } = audit("en", { clipboard: { writeText: async text => { copied = text; } } });
  await ids.share.click();
  assert.equal(copied, "https://www.termexo.com/order-audit.html?lang=en");
  assert.match(ids["share-note"].textContent, /copied/);
  const deny = async () => { throw new Error("unavailable"); };
  for (const browser of [{}, { share: deny }, { clipboard: { writeText: deny } }]) {
    const { ids, buttons } = audit("zh", browser);
    await ids.share.click();
    const field = ids["share-url"];
    assert.equal(field.hidden, false);
    assert.equal(field.value, "https://www.termexo.com/order-audit.html?lang=zh");
    assert.ok(field.focused && field.selected);
    buttons[0].click();
    assert.equal(field.hidden, true);
    assert.equal(ids["share-note"].textContent, "");
  }
});
