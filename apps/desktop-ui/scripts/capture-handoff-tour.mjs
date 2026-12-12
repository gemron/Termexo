// Record the real terminal handoff UI inside an isolated browser preview. The
// outer page acts as the camera, so menu positions and dialog layout stay native.
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { resolveBrowserExecutable } from './lib/browser-executable.mjs';
import { renderVideo, startRecording } from './lib/screen-recorder.mjs';
import { press, showPointer } from './lib/tour-pointer.mjs';

const appUrl = new URL(process.env.TERMEXO_URL ?? 'http://127.0.0.1:4200');
if (!['localhost', '127.0.0.1', '[::1]'].includes(appUrl.hostname)) {
  throw new Error('Use a local Angular dev server in browser preview mode.');
}
const assets = fileURLToPath(new URL('../../../website/assets/', import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'termexo-handoff-camera-'));
const output = { width: 992, height: 620 };
const desktop = { width: 900, height: 840 };
const browser = await chromium.launch({ executablePath: resolveBrowserExecutable() });
const problems = [];

try {
  const page = await browser.newPage({ locale: 'en-US', viewport: output });
  page.on('pageerror', error => problems.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('termexo.appearance', JSON.stringify({ size: 15 }));
    localStorage.setItem('termexo.terminalFontSize', '16');
  });
  const stage = new URL('/__handoff_capture', appUrl);
  await page.route(stage.href, route => route.fulfill({
    contentType: 'text/html',
    body: '<meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;overflow:hidden;background:#101923}iframe{position:absolute;inset:0;border:0;transform-origin:top left}</style><iframe title="Termexo"></iframe>',
  }));
  await page.goto(stage.href);
  const camera = page.locator('iframe');
  await camera.evaluate((element, { desktop, url }) => {
    element.style.width = desktop.width + 'px';
    element.style.height = desktop.height + 'px';
    element.src = url;
  }, { desktop, url: appUrl.href });
  const frame = await (await camera.elementHandle()).contentFrame();
  await frame.locator('.terminal-panel').first().waitFor();
  const sourceId = await frame.evaluate(() => {
    const app = globalThis.ng?.getComponent(document.querySelector('app-root'));
    if (!app?.previewMode) throw new Error('Capture requires an isolated browser preview.');
    const source = app.state.activeWorkspace().terminals.find(terminal => terminal.agentType === 'claude');
    app.state.renameTerminal(source.id, 'Release notes');
    if (!source.tabPinned) app.state.toggleTerminalTabPin(source.id);
    app.state.setLayout('single');
    app.selectTerminal(source.id);
    app.workspaceSidebarOpen.set(false);
    app.inspectorOpen.set(false);
    for (const agentType of ['claude', 'codex', 'opencode']) {
      app.agents.setInstallation({ agentType, installed: true, healthy: true });
    }
    return source.id;
  });

  // Frame a region of the app in CSS pixels. Capturing the outer page also
  // preserves the actual pointer while moving from the agent grid to the footer.
  async function frameRegion(left, top, width, duration = 0) {
    const height = width * output.height / output.width;
    const x = Math.min(Math.max(left, 0), desktop.width - width);
    const y = Math.min(Math.max(top, 0), desktop.height - height);
    const scale = output.width / width;
    await camera.evaluate((element, { x, y, scale, duration }) => {
      element.style.transition = duration ? `transform ${duration}ms cubic-bezier(.37,0,.22,1)` : 'none';
      element.style.transform = `matrix(${scale},0,0,${scale},${-x * scale},${-y * scale})`;
    }, { x, y, scale, duration });
    await page.waitForTimeout(duration + 35);
  }
  const bounds = element => element.evaluate(node => node.getBoundingClientRect().toJSON());
  const menu = frame.getByTestId('terminal-session-menu').filter({ visible: true }).first();
  await menu.waitFor();
  const panel = frame.locator(`[data-terminal-id="${sourceId}"] .xterm-screen`).first();
  await panel.click();
  for (const text of ['clear', 'git status']) {
    await page.keyboard.insertText(text);
    await page.keyboard.press('Enter');
  }
  await frameRegion(0, 0, 690);
  await showPointer(frame);
  await page.mouse.move(260, 210);
  await page.waitForTimeout(250);
  const recorder = await startRecording(page, {
    frameDirectory: join(scratch, 'frames'), maxWidth: output.width, maxHeight: output.height,
  });
  await page.waitForTimeout(450);
  const trigger = await bounds(menu);
  await frameRegion(trigger.x - 330, 0, 610, 340);
  await press(page, menu);
  const handOff = frame.getByRole('menuitem', { name: 'Hand off to another Agent' });
  await handOff.hover();
  await page.waitForTimeout(690);
  await press(page, handOff);
  const dialog = frame.getByRole('dialog', { name: 'Resume session' });
  await dialog.waitFor();
  const box = await bounds(dialog);
  const width = box.width + 38;
  const left = box.x - 19;
  await frameRegion(left, box.top - 38, width, 330);
  const codex = dialog.getByRole('radio', { name: 'Codex CLI' });
  await page.waitForTimeout(430);
  await press(page, codex);
  const chip = await codex.boundingBox();
  await page.mouse.move(chip.x + chip.width - 18, chip.y + chip.height + 5, { steps: 10 });
  await page.waitForTimeout(700);
  const poster = join(scratch, 'poster.png');
  await page.screenshot({ path: poster });
  const confirm = dialog.getByRole('button', { name: 'Take over with Codex CLI' });
  const footer = await bounds(confirm);
  await frameRegion(left, footer.bottom + 28 - width * output.height / output.width, width, 740);
  await page.waitForTimeout(850);
  await press(page, confirm);
  await dialog.waitFor({ state: 'hidden' });
  await frame.waitForFunction(id => {
    const app = globalThis.ng.getComponent(document.querySelector('app-root'));
    return app.state.activeTerminal().agentType === 'codex' &&
      app.state.activeWorkspace().terminals.some(terminal => terminal.id === id);
  }, sourceId);
  await page.waitForTimeout(250);
  await frameRegion(0, 0, 650, 390);
  await page.waitForTimeout(960);
  const capture = await recorder.stop();
  if (capture.frameCount < 25 || problems.length) {
    throw new Error(`Incomplete capture (${capture.frameCount} frames): ${problems.join('\n')}`);
  }
  await renderVideo(capture, join(scratch, 'handoff-tour.mp4'));
  execFileSync(process.env.FFMPEG_PATH ?? 'ffmpeg', ['-v', 'error', '-y', '-i', poster,
    '-c:v', 'libwebp', '-lossless', '1', '-compression_level', '6', join(scratch, 'handoff-tour.webp')]);
  for (const name of ['handoff-tour.mp4', 'handoff-tour.webp']) {
    await copyFile(join(scratch, name), join(assets, name));
  }
} finally {
  await browser.close();
  await rm(scratch, { recursive: true, force: true });
}
