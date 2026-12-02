import { readFileSync, existsSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { createHash } from "node:crypto";

const site = new URL("../website/", import.meta.url);
const html = readFileSync(new URL("index.html", site), "utf8");
const app = readFileSync(new URL("app.js", site), "utf8").replace(
  /\r\n/g,
  "\n",
);
const hero = html.slice(
  html.indexOf('<section class="launch-hero'),
  html.indexOf('<section class="launch-agents'),
);
const dictionaryContext = vm.createContext({});
test("homepage keeps one complete, accessible main heading when copy changes", () => {
  const headings = [...hero.matchAll(/<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/g)];
  assert.equal(headings.length, 1);
  assert.match(headings[0][1], /data-i18n="heroLine1"/);
  assert.match(headings[0][1], /data-i18n="heroLine2"/);
});
vm.runInContext(
  app.slice(0, app.indexOf("const languageButtons")),
  dictionaryContext,
);
const dictionaries = vm.runInContext("translations", dictionaryContext);

test("feature demos link to playable tours, the interactive example and open starter tasks", () => {
  const gallery = html.match(/<section[^>]*id="demo-highlights"[\s\S]*?<\/section>/)?.[0] ?? "";
  assert.match(hero, /href="#demo-highlights"/);
  for (const id of ["fleet-promo", "floating-hud-promo"]) {
    assert.ok(gallery.includes(`href="#${id}"`));
    const figure = html.match(new RegExp(`<figure[^>]*id="${id}"[\\s\\S]*?</figure>`))?.[0];
    assert.match(figure ?? "", /<video\s+controls/);
  }
  assert.match(gallery, /href="#ai-control"/);
  assert.match(gallery, /href="https:\/\/www\.termexo\.com\/demo\/"/);
  assert.match(gallery, /is%3Aopen%20no%3Aassignee%20label%3A%22good%20first%20issue%22/);
  for (const [, key] of gallery.matchAll(/data-i18n="([^"]+)"/g)) {
    for (const lang of ["en", "zh"]) assert.ok(dictionaries[lang][key]?.trim(), key);
  }
});

test("desktop and phone workflow have complete bilingual copy and honest boundaries", () => {
  assert.ok(hero.length > 0);
  const keys = [...hero.matchAll(/data-i18n="([^"]+)"/g)].map(
    (match) => match[1],
  );
  for (const lang of ["en", "zh"]) {
    for (const key of keys)
      assert.ok(dictionaries[lang][key]?.trim(), `${lang}: ${key}`);
    assert.match(
      dictionaries[lang].sceneCaption,
      /illustration|示意/,
    );
    assert.match(dictionaries[lang].demoCaption, /v0\.10\.6/);
    assert.match(dictionaries[lang].demoCaption, /Antigravity/);
    assert.match(dictionaries[lang].demoCaption, /Waiting intervals are cut|已剪去等待片段/);
  }
  assert.match(dictionaries.zh.heroLine1, /AI.*Agent/);
  assert.match(dictionaries.en.heroLine1, /AI.*agents/);
  assert.match(dictionaries.zh.heroLead, /MCP.*读回实际输出/);
  assert.match(dictionaries.en.heroLead, /MCP.*read their real output/i);
  assert.match(hero, /data-i18n="heroDownload"/);
  assert.match(hero, /href="https:\/\/www\.termexo\.com\/demo\/"/);
  assert.doesNotMatch(
    hero,
    /termexo agent status|7 agents active|Nothing leaves your PC/,
  );
  const scene = hero.slice(
    hero.indexOf("<figure"),
    hero.indexOf("</figure>") + "</figure>".length,
  );
  assert.match(scene, /class="launch-window"/);
  assert.match(scene, /class="launch-phone"/);
  assert.match(scene, /href="#remote-relay"/);
  assert.match(scene, /aria-labelledby="scene-caption"/);
  assert.match(scene, /id="scene-caption"/);
});

test("remote guide follows language changes and preserves the remote chapter", () => {
  const link = {
    dataset: { i18n: "relaySetup" },
    attrs: {},
    setAttribute(key, value) {
      this.attrs[key] = value;
    },
  };
  const context = vm.createContext({
    document: {
      documentElement: {},
      querySelector: () => null,
      querySelectorAll: (selector) =>
        selector === "[data-i18n]" ? [link] : [],
    },
    localStorage: { setItem() {} },
  });
  const end = app.indexOf(
    "\nlanguageButtons.forEach((button) => {\n  button.addEventListener",
  );
  assert.ok(end > 0);
  vm.runInContext(app.slice(0, end), context);
  for (const lang of ["zh", "en", "zh"]) {
    vm.runInContext(`setLanguage('${lang}')`, context);
    assert.equal(
      link.attrs.href,
      lang === "zh" ? "guide.html#remote" : "guide.en.html#remote",
    );
    assert.equal(link.textContent, dictionaries[lang].relaySetup);
    assert.equal(
      context.document.title,
      lang === "zh"
        ? "Termexo — 本地 AI 编程终端工作台"
        : "Termexo — A terminal workbench for AI coding agents",
    );
    const guide = readFileSync(
      new URL(link.attrs.href.split("#")[0], site),
      "utf8",
    );
    assert.match(guide, /id="remote"/);
  }
});

test("static homepage links resolve and real demo artwork is used in social previews", () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const [, link] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    if (/^https?:/.test(link)) continue;
    if (link.startsWith("#")) assert.ok(ids.includes(link.slice(1)), link);
    else assert.ok(existsSync(new URL(link.split(/[?#]/)[0], site)), link);
  }
  assert.match(html, /href="guide.en.html#remote"\s+data-i18n="relaySetup"/);
  assert.match(html, /property="og:image"\s+content="https:\/\/www.termexo.com\/assets\/termexo-workbench-demo.png\?v=[a-f0-9]{12}"/);
  assert.match(html, /<video controls playsinline preload="none" poster="assets\/termexo-hero-desktop.webp\?v=[a-f0-9]{12}"/);
  assert.match(html, /<source src="assets\/termexo-workbench-demo.mp4\?v=[a-f0-9]{12}" type="video\/mp4"/);
  assert.match(hero, /href="https:\/\/github\.com\/gemron\/Termexo\/releases\/latest"/);
});

test("homepage asset versions match their content so returning visitors fetch new translations", () => {
  for (const asset of ["app.js", "styles.css", "home.css", "assets/termexo-fiber.webp", "assets/termexo-hero-desktop.webp", "assets/termexo-hero-phone.webp", "assets/termexo-workbench-demo.mp4", "assets/termexo-workbench-demo.png"]) {
    // Match Git's normalized text content across LF and CRLF checkouts.
    const bytes = readFileSync(new URL(asset, site));
    const contents = /\.(js|css)$/.test(asset) ? bytes.toString('utf8').replace(/\r\n/g, "\n") : bytes;
    const version = createHash("sha256").update(contents).digest("hex").slice(0, 12);
    const reference = `${asset}?v=${version}"`;
    assert.ok(
      html.includes(`"${reference}`) || html.includes(`"https://www.termexo.com/${reference}`),
      `Refresh version for ${asset}`,
    );
  }
});

test("every use-case label switches to Chinese and back, including the direction heading", () => {
  const start = html.indexOf('id="solutions"');
  const section = html.slice(start, html.indexOf("</section>", start));
  const elements = [...section.matchAll(/data-i18n="([^"]+)"/g)].map((match) => ({
    dataset: { i18n: match[1] }, textContent: "",
  }));
  assert.ok(elements.some((element) => element.dataset.i18n === "solutionsIndex"));
  const context = vm.createContext({
    document: {
      documentElement: {}, querySelector: () => null,
      querySelectorAll: (selector) => selector === "[data-i18n]" ? elements : [],
    },
    localStorage: { setItem() {} },
  });
  const end = app.indexOf("\nlanguageButtons.forEach((button) => {\n  button.addEventListener");
  vm.runInContext(app.slice(0, end), context);
  for (const lang of ["zh", "en", "zh"]) {
    vm.runInContext(`setLanguage('${lang}')`, context);
    for (const element of elements) {
      const key = element.dataset.i18n;
      assert.ok(dictionaries[lang][key], `${lang}: ${key}`);
      assert.equal(element.textContent, dictionaries[lang][key]);
    }
  }
  assert.equal(elements.find((element) => element.dataset.i18n === "solutionsIndex").textContent, "项目方向 / 解决方案场景");
});
