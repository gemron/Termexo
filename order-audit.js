(() => {
  // Synthetic IDs match the "balanced" case in examples/order-audit/check.mjs.
  const payments = Array.from({ length: 37 }, (_, index) => index + 1);
  const exported = payments.map(id => id === 18 ? 19 : id === 21 ? 20 : id);
  const sum = ids => ids.reduce((total, id) => total + id, 0);
  const byId = id => document.getElementById(id);
  const grid = document.querySelector(".id-grid");
  const corrected = byId("corrected");
  const share = byId("share");
  const shareNote = byId("share-note");
  const shareUrl = byId("share-url");
  const nativeShare = typeof navigator.share === "function";
  const copy = [...document.querySelectorAll("[data-zh]")].map(node => [node, node.textContent]);
  let language;
  const say = (en, zh) => language === "zh" ? zh : en;

  function render() {
    const method = document.querySelector('input[name="check"]:checked').value;
    const report = corrected.checked ? payments : exported;
    const counts = new Map();
    for (const id of report) counts.set(id, (counts.get(id) ?? 0) + 1);
    const missing = payments.filter(id => !counts.has(id));
    const repeated = payments.filter(id => counts.get(id) > 1);
    const compare = method === "ids";
    const mismatch = compare && (missing.length || repeated.length);
    const measure = method === "rows" ? ids => ids.length
      : method === "sum" ? sum : ids => new Set(ids).size;
    byId("expected-label").textContent = compare ? say("Expected IDs", "应有编号数") : say("Expected", "应有");
    byId("observed-label").textContent = compare ? say("Unique IDs", "去重后编号数") : say("Exported", "实际");
    byId("grid-title").textContent = compare
      ? say("Copies per order ID", "逐单核对 · 出现次数") : say("March export · Order IDs", "3 月报表 · 订单号");
    byId("expected").textContent = measure(payments);
    byId("observed").textContent = measure(report);
    byId("verdict").textContent = method === "rows"
      ? say("Same number of rows.", "两边的行数相同。")
      : method === "sum" ? say("Same sum of IDs.", "两边的编号总和相同。")
      : mismatch ? say("Two orders are missing.", "找到了，两笔订单漏了。")
      : say("All 37 IDs appear once.", "37 个编号各出现一次。");
    byId("reason").textContent = corrected.checked && !compare
      ? say("The corrected export has the same row count and ID sum. Check each ID to see what changed.", "已切换到修正报表。行数和编号总和都没变，逐单核对才能看出区别。")
      : method === "rows"
      ? say("A repeated row can hide a missing one. Would adding the IDs help?", "少一行，再多抄一行，行数就对上了。把编号加起来能查出来吗？")
      : method === "sum"
        ? say("An ID can go up by one while another goes down by one. Check each ID next.", "一个编号加 1，另一个减 1，总和就没变。再试试逐单核对。")
        : mismatch
          ? say(`Only ${counts.size} distinct IDs. Missing ${missing.join(" and ")}. Repeated ${repeated.join(" and ")}. Each tile now shows the expected ID and its frequency.`,
              `实际只有 ${counts.size} 个不同的编号。漏了 ${missing.join("、")} 号，${repeated.join("、")} 号各出现两次。格子显示每个应有编号出现的次数。`)
          : say("Every ID from 01 to 37 is present exactly once. The row order can change without affecting this check.", "从 01 到 37，每个编号都有且只有一笔。即使打乱行序，核对结果也不变。");
    document.querySelector(".result").classList.toggle("mismatch", Boolean(mismatch));
    grid.replaceChildren(...(compare ? payments : report).map(id => {
      const tile = document.createElement("span");
      tile.textContent = String(id).padStart(2, "0");
      if (compare) {
        const copies = counts.get(id) ?? 0;
        const mark = document.createElement("small");
        mark.textContent = "×" + copies;
        tile.append(mark);
        tile.className = copies === 0 ? "missing" : copies > 1 ? "extra" : "single";
      }
      return tile;
    }));
    byId("export-list").textContent = say("Exported IDs ", "导出编号 ") + report.join(", ");
    byId("cli").textContent = "node check.mjs " + (corrected.checked ? "paid" : "balanced");
  }

  function localize(lang) {
    language = lang === "zh" ? "zh" : "en";
    document.documentElement.lang = say("en", "zh-CN");
    for (const [node, english] of copy) node.textContent = say(english, node.dataset.zh);
    document.title = document.querySelector("h1").textContent + " | Termexo";
    byId("share-label").textContent = nativeShare ? say("Share challenge", "分享题目") : say("Copy link", "复制题目链接");
    shareNote.textContent = "";
    shareUrl.hidden = true;
    document.querySelector(".repo-link").setAttribute("aria-label", say("Star Termexo on GitHub", "去 GitHub 给 Termexo 加星"));
    byId("example").href = "https://github.com/gemron/Termexo/" +
      say("tree/main/examples/order-audit", "blob/main/examples/order-audit/README.cn.md");
    for (const link of document.querySelectorAll("[data-guide]")) {
      link.href = say("guide.en.html#", "guide.html#") + link.dataset.guide;
    }
    for (const button of document.querySelectorAll("[data-language]")) {
      const selected = language === button.dataset.language;
      button.setAttribute("aria-pressed", String(selected));
      button.classList.toggle("active", selected);
    }
    render();
  }

  share.addEventListener("click", async () => {
    // Starting from the canonical address keeps current answers and other URL parameters private.
    const lang = language;
    const url = "https://www.termexo.com/order-audit.html?lang=" + lang;
    share.disabled = true;
    shareNote.textContent = "";
    shareUrl.hidden = true;
    try {
      if (nativeShare) {
        await navigator.share({ title: document.title, url });
      } else {
        await navigator.clipboard.writeText(url);
        if (language === lang) shareNote.textContent = say("Challenge link copied.", "题目链接已复制。");
      }
    } catch (error) {
      if (error?.name === "AbortError" || language !== lang) return;
      shareNote.textContent = say("Copy this challenge link.", "请手动复制题目链接。");
      shareUrl.value = url;
      shareUrl.hidden = false;
      shareUrl.focus();
      shareUrl.select();
    } finally {
      share.disabled = false;
    }
  });
  document.querySelector(".audit-lab").addEventListener("change", render);
  byId("restart").addEventListener("click", () => {
    corrected.checked = false;
    const first = document.querySelector('input[value="rows"]');
    first.checked = true;
    render();
    first.focus();
  });
  for (const button of document.querySelectorAll("[data-language]")) {
    button.addEventListener("click", () => {
      localize(button.dataset.language);
      const url = new URL(location.href);
      url.searchParams.set("lang", language);
      try { history.replaceState(null, "", url); } catch { /* Local copies may restrict history. */ }
      try { localStorage.setItem("termexo.website.language", language); } catch { /* optional */ }
    });
  }
  let preference;
  try { preference = localStorage.getItem("termexo.website.language"); } catch { /* optional */ }
  const requested = new URLSearchParams(location.search).get("lang");
  const locale = [requested, preference].find(value => value === "zh" || value === "en");
  localize(locale || (navigator.language.startsWith("zh") ? "zh" : "en"));
  share.hidden = false;
  document.querySelector(".audit-lab").hidden = false;
})();
