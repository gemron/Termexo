import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const site = new URL("../website/", import.meta.url);
const pages = {
  "order-audit.html": ["home.css", "order-audit.css", "order-audit.js", "assets/order-audit.png"],
  "index.html": [
    "app.js",
    "signals.js",
    "home.css",
    "workshop.css",
    "workshop.js",
    "install.css",
    "install.js",
    "assets/terminal-stack.webp",
    "assets/workspace-tour.webp",
    "assets/workspace-tour.mp4",
    "assets/session-handoff.webp",
    "assets/handoff-tour.webp",
    "assets/handoff-tour.mp4",
    "assets/floating-hud.webp",
    "assets/fleet-deck-tour.webp",
    "assets/floating-hud-tour.mp4",
    "assets/fleet-deck-tour.mp4",
    "assets/orders-en.mp4",
    "assets/orders-zh.mp4",
    "assets/orders-en.webp",
    "assets/orders-zh.webp",
  ],
  "guide.html": ["styles.css", "guide.css"],
  "guide.en.html": ["styles.css", "guide.css"],
};

for (const [name, assets] of Object.entries(pages)) {
  const page = new URL(name, site);
  let html = readFileSync(page, "utf8");
  for (const asset of assets) {
    const bytes = readFileSync(new URL(asset, site));
    const contents = /\.(?:js|css)$/.test(asset)
      ? bytes.toString("utf8").replace(/\r\n/g, "\n")
      : bytes;
    const version = createHash("sha256")
      .update(contents)
      .digest("hex")
      .slice(0, 12);
    const escapedAsset = asset.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(
      `((?:src|href|poster|content)=")((?:https://www\\.termexo\\.com/)?${escapedAsset})(?:\\?[^\"]*)?(")`,
      "g",
    );
    if (!pattern.test(html)) throw new Error(`Missing ${name} asset: ${asset}`);
    html = html.replace(pattern, `$1$2?v=${version}$3`);
    console.log(`${name}: ${asset}?v=${version}`);
  }
  writeFileSync(page, html);
}
