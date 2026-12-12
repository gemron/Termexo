// Each platform is a real fragment link. Without this enhancement the three
// sets of instructions and the common GitHub release link remain available.
(() => {
  const section = document.getElementById("download");
  const list = section?.querySelector("[data-install-tabs]");
  const release = section?.querySelector("[data-download=desktop]");
  if (!list || !release) return;
  const tabs = [...list.querySelectorAll("a[data-platform]")];
  const panels = tabs.map((tab) => document.getElementById(tab.hash.slice(1)));
  if (!tabs.length || panels.some((panel) => !panel)) return;

  function select(index) {
    list.style.setProperty("--platform", index);
    release.dataset.platform = tabs[index].dataset.platform;
    tabs.forEach((tab, i) => {
      const selected = i === index;
      tab.tabIndex = selected ? 0 : -1;
      tab.setAttribute("aria-selected", String(selected));
      panels[i].setAttribute("aria-hidden", String(!selected));
    });
  }

  function linkedPlatform() {
    return tabs.findIndex((tab) => tab.hash === location.hash);
  }

  function defaultPlatform() {
    // Never infer an architecture or start a download from the browser hint.
    const platform = navigator.userAgentData?.platform || navigator.platform || "";
    if (/Mac/i.test(platform) && navigator.maxTouchPoints <= 1) return "macos";
    if (/Linux/i.test(platform) && !/Android/i.test(navigator.userAgent)) return "linux";
    return "windows";
  }

  function choose(index) {
    select(index);
    if (location.protocol !== "file:" && linkedPlatform() >= 0) {
      history.replaceState(history.state, "", tabs[index].hash);
    }
    tabs[index].focus({ preventScroll: true });
  }

  list.setAttribute("role", "tablist");
  tabs.forEach((tab, index) => {
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", panels[index].id);
    panels[index].setAttribute("role", "tabpanel");
    panels[index].tabIndex = 0;
    tab.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      choose(index);
    });
    tab.addEventListener("keydown", (event) => {
      let target;
      if (event.key === "ArrowRight") target = (index + 1) % tabs.length;
      else if (event.key === "ArrowLeft") target = (index + tabs.length - 1) % tabs.length;
      else if (event.key === "Home") target = 0;
      else if (event.key === "End") target = tabs.length - 1;
      else if (event.key === " ") target = index;
      else return;
      event.preventDefault();
      choose(target);
    });
  });

  const explicit = linkedPlatform();
  const system = defaultPlatform();
  select(explicit >= 0 ? explicit : Math.max(0, tabs.findIndex((tab) => tab.dataset.platform === system)));
  window.addEventListener("hashchange", () => {
    const index = linkedPlatform();
    if (index >= 0) select(index);
  });
})();
