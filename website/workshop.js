// A local illustration. No remote connection, CLI or simulated command leaves the page.
(() => {
  const stage = document.querySelector(".workshop");
  const tabs = [...stage.querySelectorAll("[data-session]")];
  const notice = stage.querySelector("[data-show-codex]");
  const diff = stage.querySelector("[data-diff-toggle]");
  const access = stage.querySelector("[data-allow-control]");
  const send = stage.querySelector("[data-run-tests]");
  const announcement = stage.querySelector(".stage-announcement");
  let session = "claude";
  let control = true;
  let expanded = false;
  let phase = "ready";
  let timer;

  function render() {
    const words = translations[activeLanguage];
    const state = { ready: words.stageWaiting, running: words.stageBusy, done: words.stageDone }[phase];
    stage.dataset.phase = phase;
    for (const tab of tabs) {
      tab.setAttribute("aria-pressed", String(tab.dataset.session === session));
    }
    for (const log of stage.querySelectorAll("[data-log]")) {
      log.hidden = log.dataset.log !== session;
    }
    for (const item of stage.querySelectorAll("[data-after-send]")) {
      item.hidden = phase === "ready";
    }
    for (const label of stage.querySelectorAll("[data-stage-state]")) label.textContent = state;
    notice.setAttribute("aria-label", `${words.stageNotice} · ${state}`);
    diff.setAttribute("aria-expanded", String(expanded));
    diff.querySelector("span").textContent = expanded ? words.stageHide : words.stageReview;
    stage.querySelector("#sample-diff").hidden = !expanded;
    access.setAttribute("aria-checked", String(control));
    access.querySelector("span").textContent = control ? words.stageControl : words.stageRead;
    // Keep keyboard focus on Send while results arrive. Guard all actions in JS as well.
    send.setAttribute("aria-disabled", String(!control || phase === "running"));
    send.querySelector("span").textContent = !control ? words.stageSee :
      phase === "running" ? words.stageBusy : phase === "done" ? words.stageAgain : words.stageRun;
  }

  function select(name) {
    session = name;
    render();
  }
  for (const tab of tabs) {
    tab.addEventListener("click", () => select(tab.dataset.session));
  }
  notice.addEventListener("click", () => {
    select("codex");
    announcement.textContent = "Codex CLI · " + notice.querySelector("[data-stage-state]").textContent;
  });
  diff.addEventListener("click", () => {
    expanded = !expanded;
    render();
    announcement.textContent = expanded ? translations[activeLanguage].stagePatch : "";
  });
  access.addEventListener("click", () => {
    control = !control;
    render();
  });
  function finish() {
    clearTimeout(timer);
    phase = "done";
    render();
    announcement.textContent = translations[activeLanguage].stageFinal;
  }
  send.addEventListener("click", () => {
    if (!control || phase === "running") return;
    phase = "running";
    select("codex");
    if (isMotionPaused()) return finish();
    announcement.textContent = translations[activeLanguage].stageBusy;
    timer = setTimeout(finish, 1850);
  });
  function settle() {
    if (phase === "running" && (document.hidden || isMotionPaused())) finish();
  }
  motionToggle.addEventListener("click", settle);
  motionPreference.addEventListener("change", settle);
  document.addEventListener("visibilitychange", settle);
  document.addEventListener("languagechange", () => {
    announcement.textContent = "";
    render();
  });
  stage.querySelector("[data-stage-replay]").addEventListener("click", () => {
    clearTimeout(timer);
    phase = "ready";
    expanded = false;
    control = true;
    select("claude");
    announcement.textContent = translations[activeLanguage].toolsHint;
  });
  stage.querySelector(".stage-controls").hidden = false;
  for (const button of stage.querySelectorAll("button")) button.disabled = false;
  render();
})();
