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
const hero = html.match(/<section\b[^>]*\bid="top"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? "";
const workbench = html.match(/<section\b[^>]*\bid="workbench"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? "";
const dictionaryContext = vm.createContext({});
test("homepage keeps one complete, accessible main heading when copy changes", () => {
  const headings = [...hero.matchAll(/<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/g)];
  assert.equal(headings.length, 1);
  const headingKeys = [...headings[0][0].matchAll(/data-i18n="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(headingKeys.length, "The page heading should follow the selected language");
  for (const key of headingKeys) {
    for (const lang of ["en", "zh"]) assert.ok(dictionaries[lang][key]?.trim(), `${lang}: ${key}`);
  }
});
vm.runInContext(
  app.slice(0, app.indexOf("const languageButtons")),
  dictionaryContext,
);
const dictionaries = vm.runInContext("translations", dictionaryContext);

test("workbench tours have navigable destinations without JavaScript", () => {
  for (const id of ["workbench-demo", "session-handoff", "floating-hud"]) {
    assert.ok(workbench.includes(`href="#${id}"`), id);
    assert.match(workbench, new RegExp(`<figure[^>]*id="${id}"[^>]*aria-labelledby="([^"]+)"`));
  }
  const recordings = {
    "workbench-demo": "assets/workspace-tour.mp4",
    "session-handoff": "assets/handoff-tour.mp4",
    "fleet-promo": "assets/fleet-deck-tour.mp4",
    "floating-hud-promo": "assets/floating-hud-tour.mp4",
    "orders-en": "assets/orders-en.mp4",
    "orders-zh": "assets/orders-zh.mp4",
  };
  for (const [id, recording] of Object.entries(recordings)) {
    const start = html.lastIndexOf("<", html.indexOf(`id="${id}"`));
    const container = html.slice(start, html.indexOf("</video>", start));
    const player = container.slice(container.indexOf("<video"));
    assert.match(player, /<video\b[^>]*\bcontrols\b/);
    assert.match(player, /preload="none"/);
    assert.doesNotMatch(player, /\bautoplay\b/);
    const src = player.match(/<source\s+src="([^"]+)"/)?.[1];
    assert.equal(src?.split("?")[0], recording, id);
    assert.match(src ?? "", /\?v=[a-f0-9]{12}$/);
  }
  assert.equal((html.match(/<button\b[^>]*class="film-start"[^>]*\bhidden\b/g) ?? []).length, Object.keys(recordings).length);
  assert.match(html, /id="ai-control"/);
  assert.match(html, /is%3Aopen%20no%3Aassignee%20label%3A%22good%20first%20issue%22/);
  for (const [, key] of html.matchAll(/data-i18n(?:-alt|-aria)?="([^"]+)"/g)) {
    for (const lang of ["en", "zh"]) assert.ok(dictionaries[lang][key]?.trim(), `${lang}: ${key}`);
  }
});

test("the order story links to matching films and the setup chapters in both languages", () => {
  assert.match(hero, /href="#orders"/);
  const section = html.split('id="orders"')[1].split("</section>")[0];
  for (const [lang, locale, file] of [["zh", "zh-CN", "guide.html"], ["en", "en", "guide.en.html"]]) {
    assert.ok(section.includes(`lang="${locale}" id="orders-${lang}"`));
    const player = section.split(`id="orders-${lang}"`)[1].split("</video>")[0];
    assert.ok(player.includes(`poster="assets/orders-${lang}.webp?v=`));
    assert.ok(section.includes(`href="assets/orders-${lang}.mp4?v=`));
    const guide = readFileSync(new URL(file, site), "utf8");
    for (const id of ["email", "headless"]) {
      assert.ok(section.includes(`data-guide-chapter="${id}"`));
      assert.ok(guide.includes(`id="${id}"`));
    }
  }
});

test("the order example lets visitors compare the same 37 orders without submitting a form", () => {
  const section = html.split('id="orders"')[1].split("</section>")[0];
  assert.match(section, /id="by-order" type="radio" name="report-date" checked/);
  assert.match(section, /id="by-payment" type="radio" name="report-date"\s*\/>/);
  assert.match(section, /<output for="by-order by-payment" aria-live="polite"/);
  assert.doesNotMatch(section, /<form\b/);
  assert.ok(section.includes('href="https://github.com/gemron/Termexo/discussions/64"'));
  assert.ok(section.includes('lang="en" href="https://github.com/gemron/Termexo/tree/main/examples/order-audit"'));
  assert.ok(section.includes('lang="zh-CN" href="https://github.com/gemron/Termexo/blob/main/examples/order-audit/README.cn.md"'));
  assert.match(html, /class="repo-link" href="https:\/\/github\.com\/gemron\/Termexo"[^>]+data-i18n-aria="repoStarLabel"/);
  for (const lang of ["en", "zh"]) {
    assert.match(dictionaries[lang].repoStarLabel, /Termexo/);
    assert.match(dictionaries[lang].repoStar, /GitHub/);
    const totals = (key) => dictionaries[lang][key].match(/\d+/g).map(Number);
    assert.deepEqual(totals("caseOrderedTotals"), lang === "zh" ? [2, 37, 3, 0] : [37, 0]);
    assert.deepEqual(totals("casePaidTotals"), lang === "zh" ? [2, 0, 3, 37] : [0, 37]);
  }
});

test("the introduction offers localized actions alongside three selectable tours", () => {
  assert.ok(hero.length > 0);
  const keys = [...hero.matchAll(/data-i18n="([^"]+)"/g)].map(
    (match) => match[1],
  );
  for (const lang of ["en", "zh"]) {
    for (const key of keys)
      assert.ok(dictionaries[lang][key]?.trim(), `${lang}: ${key}`);
  }
  assert.match(hero, /href="https:\/\/github\.com\/gemron\/Termexo\/releases\/latest"/);
  assert.match(hero, /href="https:\/\/www\.termexo\.com\/demo\/"/);
  assert.doesNotMatch(
    hero,
    /termexo agent status|7 agents active|Nothing leaves your PC/,
  );
  assert.match(hero, /assets\/terminal-stack\.webp/);
  assert.ok(workbench && hero.includes(workbench));
  assert.equal((workbench.match(/<video\b/g) ?? []).length, 3);
  assert.match(workbench, /poster="assets\/handoff-tour\.webp\?v=[a-f0-9]{12}"/);
  assert.match(workbench, /id="workbench-demo"/);
  assert.match(workbench, /assets\/workspace-tour\.webp/);
  assert.match(workbench, /assets\/workspace-tour\.mp4/);
});

test("handoff instructions link to the recording, a full size image and the sessions guide", () => {
  const story = html.match(/<section\b[^>]*\bid="handoff-guide"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? "";
  assert.match(story, /<a\b[^>]*href="#session-handoff"[^>]*data-play-handoff/);
  assert.match(story, /<a\b[^>]*href="assets\/session-handoff\.webp\?v=[a-f0-9]{12}"[^>]*data-enlarge/);
  assert.match(story, /<dialog\b[^>]*class="image-viewer"/);
  assert.match(story, /href="guide.en.html#sessions"/);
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
  const ogImage = html.match(/property="og:image"\s+content="([^"]+)"/)?.[1];
  assert.match(ogImage ?? "", /^https:\/\/www\.termexo\.com\/assets\/workspace-tour\.webp\?v=[a-f0-9]{12}$/);
  assert.ok(existsSync(new URL(new URL(ogImage).pathname.slice(1), site)));
  const twitterImage = html.match(/name="twitter:image"\s+content="([^"]+)"/)?.[1];
  assert.equal(twitterImage, ogImage);
  const video = workbench.match(/<video\b[^>]*>[\s\S]*?<\/video>/)?.[0] ?? "";
  assert.match(video, /\bplaysinline\b/);
  assert.match(video, /\bcontrols\b/);
  assert.match(video, /preload="none"/);
  assert.doesNotMatch(video, /\bautoplay\b/);
  assert.match(video, /poster="assets\/workspace-tour\.webp\?v=[a-f0-9]{12}"/);
  assert.match(video, /assets\/workspace-tour\.mp4\?v=[a-f0-9]{12}/);
});

test("homepage asset versions match their content so returning visitors fetch new translations", () => {
  for (const asset of [
    "app.js", "signals.js", "home.css", "workshop.js", "workshop.css", "install.js", "install.css", "assets/terminal-stack.webp", "assets/workspace-tour.webp",
    "assets/workspace-tour.mp4", "assets/session-handoff.webp", "assets/handoff-tour.webp",
    "assets/handoff-tour.mp4", "assets/floating-hud.webp", "assets/floating-hud-tour.mp4",
    "assets/fleet-deck-tour.webp", "assets/fleet-deck-tour.mp4",
    "assets/orders-en.webp", "assets/orders-zh.webp", "assets/orders-en.mp4", "assets/orders-zh.mp4",
  ]) {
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

test("project workflow labels switch to Chinese and back, including the heading", () => {
  const start = html.indexOf('id="solutions"');
  const section = html.slice(start, html.indexOf("</article>", start));
  const elements = [...section.matchAll(/data-i18n="([^"]+)"/g)].map((match) => ({
    dataset: { i18n: match[1] }, textContent: "",
  }));
  assert.ok(elements.some((element) => element.dataset.i18n === "solutionsTitle"));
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
  assert.match(elements.find((element) => element.dataset.i18n === "solutionsTitle").textContent, /[\u3400-\u9fff]/);
});
