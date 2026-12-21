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
function audit(lang) {
  const element = () => ({
    classList: { toggle() {} },
    addEventListener(event, handler) { this[event] = handler; },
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
  const location = new URL("https://www.termexo.com/order-audit.html?lang=" + lang);
  vm.runInNewContext(read("order-audit.js"), { document, URL, URLSearchParams, location });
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
