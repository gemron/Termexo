// Two strands share a current. Their separation, crossing and lift follow the
// actual selected tour. The canvas is decorative and never handles input.
(() => {
  const canvas = document.querySelector(".hero-signals");
  const ctx = canvas?.getContext("2d");
  if (!ctx || !window.ResizeObserver) return;

  const stage = canvas.closest(".launch-hero");
  const player = stage.querySelector("#workbench");
  const pointer = window.matchMedia("(hover: hover) and (pointer: fine)");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const tau = Math.PI * 2;
  const clamp = (v) => Math.min(1, Math.max(0, v));
  function smooth(value) {
    const v = clamp(value);
    return v * v * (3 - 2 * v);
  }
  let width, height, entry, compact;
  let frame = 0, last = 0, elapsed = 0;
  let targetX = 0, targetY = 0, x = 0, y = 0;
  let scene = stage.dataset.scene;
  let handoff = Number(scene === "session-handoff");
  let lift = Number(scene === "floating-hud");
  let passage = 0;

  // Paint the soft light once, then share it across moving points.
  const glow = document.createElement("canvas");
  glow.height = glow.width = 160;
  const light = glow.getContext("2d");
  const gradient = light.createRadialGradient(80, 80, 0, 80, 80, 80);
  gradient.addColorStop(0, "#efffc9");
  gradient.addColorStop(0.08, "#c5ff96ac");
  gradient.addColorStop(0.36, "#89f9ac45");
  gradient.addColorStop(1, "#3edf9800");
  light.fillStyle = gradient;
  light.fillRect(0, 0, 160, 160);
  function bloom(cx, cy, radius, alpha) {
    ctx.globalAlpha = alpha;
    ctx.drawImage(glow, cx - radius, cy - radius, radius * 2, radius * 2);
  }

  // Sample one centerline and one normal displacement per trace, independent
  // of strand count. Coordinates are relative to the edge of the video.
  const samples = 80;
  const centers = new Float32Array(samples + 1);
  const spans = new Float32Array(samples + 1);
  function drawCurrent(bank, upper) {
    const t = elapsed;
    const start = upper ? width : 0;
    const range = upper ? -Math.max(width - entry, width * 0.37) : entry;
    const color = bank > 0 ? "#d5fc83" : "#63edc5";
    const amplitude = compact ? 0.5 : 1;
    const timeWave = Math.sin(t * 0.67 + bank);
    const bend = 0.09 * timeWave + 0.11 * x;
    const strength = (upper ? 0.58 : 1) * (compact ? 0.64 : 1);
    for (let i = 0; i <= samples; i++) {
      const u = i / samples;
      const phase = tau * (u - 0.1 + bend);
      const rise = smooth((u - 0.42) / 0.58);
      const fold = Math.sin(phase - t * 0.48);
      const curl = Math.cos(phase + t * 0.35);
      const mid = upper
        ? 0.36 - 0.4 * u - 0.4 * smooth((u - 0.66) / 0.34) + 0.068 * fold
        : 0.87 + 0.057 * Math.sin(phase) - rise * 0.36;
      const split = 0.018 + 0.09 * rise;
      const weave = 0.073 * Math.cos(phase * 1.48 - t * 0.76);
      const orbit = lift * (Math.sin(phase * 0.85 + 1.2) * 0.09 - 0.07);
      const sway = 0.027 * curl + y * 0.057;
      const flow = orbit + sway + bank * (split + (weave - split) * handoff);
      const level = compact
        ? (upper ? 0.02 + 0.16 * (1 - u) ** 3 : 0.49 + 0.21 * (1 - u) ** 4)
        : mid;
      centers[i] = height * (level + flow * amplitude);
      spans[i] = height * amplitude * (0.081 * fold + 0.031 * timeWave + 0.025 * bank);
    }
    const count = compact ? 8 : 14;
    ctx.strokeStyle = color;
    for (let strand = -count; strand <= count; strand++) {
      const weight = strand / count;
      ctx.globalAlpha = strength * (strand === 0 ? 0.49 : 0.055 + 0.14 * (1 - Math.abs(weight)));
      ctx.lineWidth = strand === 0 ? 1.2 : 0.65;
      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        ctx.lineTo(start + range * i / samples, centers[i] + spans[i] * weight);
      }
      ctx.stroke();
    }

    // The fine highlights ride exactly on the strands, including during a switch.
    for (let k = 0; k < 10; k++) {
      const lead = k === 0;
      const progress = lead
        ? passage / 1.32
        : (t * (0.055 + (k % 4) * 0.016) + k * 0.382 + bank * 0.17 + 1) % 1;
      if (progress >= 1) continue;
      const weight = lead ? 0 : Math.sin(91 * k + bank) * 0.91;
      const at = progress * samples;
      const base = Math.floor(at);
      const fraction = at - base;
      const px = start + range * progress;
      const py = (centers[base] + weight * spans[base]) * (1 - fraction) +
        (centers[base + 1] + weight * spans[base + 1]) * fraction;
      const opacity = strength * (lead ? 1 : 0.64) * smooth((1 - progress) * 6);
      if (lead || k % 3 === 1) {
        bloom(px, py, lead ? 72 : 24, opacity * 0.68);
        ctx.strokeStyle = color;
        ctx.lineWidth = lead ? 1.9 : 1;
        for (let j = 0; j < 9 && j < base; j++) {
          const index = base - j;
          ctx.globalAlpha = opacity * (1 - j / 9);
          ctx.beginPath();
          ctx.moveTo(start + range * (index - 1) / samples, centers[index - 1] + weight * spans[index - 1]);
          ctx.lineTo(j ? start + range * index / samples : px, j ? centers[index] + weight * spans[index] : py);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = opacity;
      ctx.fillStyle = "#efffcc";
      ctx.beginPath();
      ctx.arc(px, py, lead ? 2.4 : 1.3, 0, tau);
      ctx.fill();
    }
  }

  // A sheaf of light over the terminals. Split, exchange and lift the two
  // edges of the same curve, so switching films never restarts the motion.
  function drawCanopy() {
    const w = compact ? width * 1.28 : entry;
    const h = compact ? height * .36 : height;
    const beat = Math.sin(elapsed * .51);
    const shift = w * (.02 * beat + .06 * x);
    const roll = h * (.02 * Math.cos(elapsed * .37) + .045 * y);
    const pinch = h * (.22 * handoff - .12 * lift);
    const bend = h * (.11 + .04 * Math.cos(elapsed * .47) + .09 * lift);
    const end = h * (.48 - .22 * lift);
    const tint = ctx.createLinearGradient(0, 0, w, 0);
    tint.addColorStop(0, "#599f9520");
    tint.addColorStop(.31, "#57e1af70");
    tint.addColorStop(.57, "#affece");
    tint.addColorStop(.76, `rgb(${216 + 39 * handoff} ${255 - 24 * handoff} 152)`);
    tint.addColorStop(1, "#51c9ac15");
    ctx.strokeStyle = tint;
    // Cubic controls interpolate as a fan. Brighter edge filaments and
    // wider translucent strokes give the folds a soft core without filters.
    function trace(offset, thickness, alpha) {
      const origin = h * (.97 + offset * .28);
      const crest = h * .09 + roll + offset * (bend - pinch);
      const crestX = w * (.63 + offset * .12) + shift;
      ctx.globalAlpha = alpha * (compact ? .54 : .86);
      ctx.lineWidth = thickness;
      ctx.beginPath();
      ctx.moveTo(-.12 * w, origin);
      ctx.bezierCurveTo(.09 * w, origin - h * .57, crestX - w * .35, crest, crestX, crest);
      ctx.bezierCurveTo(crestX + .26 * w, crest, w * .8, end - offset * bend, w * 1.1, end);
      ctx.stroke();
    }
    for (let layer = 10; layer > 0; layer--) {
      trace(0, layer ** 2 * 1.55, .007 + .0035 * (10 - layer));
    }
    bloom(w * .63 + shift, h * .09 + roll, h * .24, .18);
    const count = compact ? 40 : 74;
    for (let i = 0; i < count; i++) {
      const t = i / count;
      const offset = t ** 1.65;
      const stripe = .56 + .44 * Math.cos(t * 56 + elapsed * .7);
      const glint = .5 + .5 * Math.sin(t * 238);
      trace(offset, .62 + glint * .85, (.04 + .15 * (1 - t)) * stripe + glint * .04);
    }
    trace(0, 1.4, .62);
    // A light follows the leading edge, timed to meet the selected recording.
    const u = Math.min(1, passage / 1.08);
    if (u < 1) {
      const v = 1 - u;
      const cx = w * .63 + shift;
      const cy = h * .09 + roll;
      const px = w * (-.12 * v ** 3 + .27 * v * v * u) + 3 * v * u * u * (cx - .35 * w) + u ** 3 * cx;
      const py = h * (.97 * v ** 3 + 1.2 * v * v * u) + cy * (3 * v * u * u + u ** 3);
      bloom(px, py, 82, Math.sin(Math.PI * u) * .8);
    }
  }

  function draw() {
    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = "lighter";
    drawCanopy();
    for (const upper of [false, true]) {
      drawCurrent(-1, upper);
      drawCurrent(1, upper);
    }
    ctx.globalAlpha = 1;
  }
  function tick(now) {
    frame = requestAnimationFrame(tick);
    const delta = now - last;
    // A slow current needs fewer frames than a pointer response or a new pulse.
    const active = passage < 1.4 || Math.abs(x - targetX) + Math.abs(y - targetY) > 0.01;
    if (delta < (active ? 14 : 31)) return;
    const dt = Math.min(0.05, delta / 1000);
    last = now;
    elapsed += dt;
    passage += dt;
    const spring = 1 - Math.exp(-dt * 6.5);
    x += (targetX - x) * spring;
    y += (targetY - y) * spring;
    handoff += (Number(scene === "session-handoff") - handoff) * spring;
    lift += (Number(scene === "floating-hud") - lift) * spring;
    draw();
  }
  function sync() {
    const stopped = reduced.matches || document.documentElement.classList.contains("motion-paused");
    const inactive = document.hidden || stage.classList.contains("offscreen") || playing.size > 0;
    if (scene !== stage.dataset.scene) {
      scene = stage.dataset.scene;
      passage = 0;
    }
    if (stopped || inactive) {
      cancelAnimationFrame(frame);
      frame = 0;
      if (stopped) {
        handoff = Number(scene === "session-handoff");
        lift = Number(scene === "floating-hud");
        passage = 2;
        draw();
      }
    } else if (!frame) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }
  function resize() {
    const bounds = canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const density = Math.min(devicePixelRatio, 2, 2048 / bounds.width, 1350 / bounds.height);
    const pixels = Math.round(bounds.width * density);
    if (bounds.width === width && bounds.height === height && pixels === canvas.width) return;
    width = bounds.width;
    height = bounds.height;
    compact = width <= 870;
    const screen = player.getBoundingClientRect();
    entry = compact ? width : screen.left - bounds.left + screen.width * 0.18;
    canvas.width = pixels;
    canvas.height = Math.round(height * density);
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    draw();
  }
  const playing = new Set();
  for (const film of player.querySelectorAll("video")) {
    film.addEventListener("playing", () => {
      playing.add(film);
      stage.classList.add("watching");
      sync();
    });
    const finish = () => {
      playing.delete(film);
      stage.classList.toggle("watching", playing.size > 0);
      sync();
    };
    for (const event of ["pause", "ended", "error"]) film.addEventListener(event, finish);
  }
  stage.addEventListener("pointermove", (event) => {
    if (!frame || !pointer.matches) return;
    const rect = stage.getBoundingClientRect();
    targetX = event.clientX / width - 0.5;
    targetY = (event.clientY - rect.top) / height - 0.5;
  }, { passive: true });
  stage.addEventListener("pointerleave", () => { targetX = targetY = 0; });
  const activity = new MutationObserver(sync);
  activity.observe(stage, { attributeFilter: ["class", "data-scene"] });
  activity.observe(document.documentElement, { attributeFilter: ["class"] });
  document.addEventListener("visibilitychange", sync);
  const size = new ResizeObserver(resize);
  size.observe(stage);
  resize();
  sync();
})();
