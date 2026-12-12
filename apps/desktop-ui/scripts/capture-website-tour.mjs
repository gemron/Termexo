// Run against the local Angular development server. The browser has its own empty
// profile and uses the app's built-in preview runtime and HUD sample telemetry.
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { resolveBrowserExecutable } from './lib/browser-executable.mjs';
import { press, showPointer } from './lib/tour-pointer.mjs';
import { startRecording, renderVideo } from './lib/screen-recorder.mjs';

const url = new URL(process.env.TERMEXO_URL ?? 'http://127.0.0.1:4200');
if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
  throw new Error('Capture requires a local browser preview.');
}
const assets = fileURLToPath(new URL('../../../website/assets/', import.meta.url));
const repository = fileURLToPath(new URL('../../../', import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'termexo-site-capture-'));
const browser = await chromium.launch({ executablePath: resolveBrowserExecutable() });
const errors = [];

async function saveStill(subject, name, options) {
  const png = join(scratch, name + '.png');
  await subject.screenshot({ path: png, ...options });
  execFileSync(process.env.FFMPEG_PATH ?? 'ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', png,
    '-c:v', 'libwebp', '-lossless', '1', '-compression_level', '6',
    join(scratch, name + '.webp'),
  ]);
}

async function command(page, panel, text) {
  await panel.locator('.xterm-screen').click();
  await page.keyboard.insertText(text);
  await page.keyboard.press('Enter');
}

function localOutput(executable, args) {
  const environment = { ...process.env, FORCE_COLOR: '1' };
  delete environment.NO_COLOR;
  return execFileSync(executable, args, { cwd: repository, encoding: 'utf8', env: environment }).trimEnd();
}

// The public preview has no PTY. Replay two real, read-only command results in
// its terminal renderer and label their provenance on screen. Restrict Git to
// published tags and file statistics to avoid private working-tree content.
async function loadLocalTranscripts(page) {
  const transcripts = [
    {
      title: 'RELEASE DIFF', subtitle: 'Desktop UI  /  v0.21.7 → v0.21.8',
      output: localOutput('git', ['diff', '--color=always', '--stat=39,22,9',
        'v0.21.7', 'v0.21.8', '--', 'apps/desktop-ui/src/app']),
    },
    {
      title: 'TEST RUN', subtitle: 'Desktop launcher  /  targeted checks',
      output: localOutput(process.execPath, ['--test', '--test-reporter=spec',
        '--test-name-pattern=duplicate executable|findExecutable returns the first|launchExecutable starts',
        'packages/termexo/test/launcher.test.js']),
    },
  ];
  await page.locator('app-terminal-panel').evaluateAll((hosts, items) => {
    items.forEach((item, index) => {
      const panel = globalThis.ng.getComponent(hosts[index]);
      const session = panel.session();
      const data = [
        '\x1b[2J\x1b[H\x1b[1;38;2;117;223;193m' + item.title + '\x1b[0m',
        item.subtitle, '\x1b[38;2;150;157;164mRecorded local output\x1b[0m', '',
        item.output.replace(/\r?\n/g, '\r\n'), '', panel.gateway.browserPrompt(session),
      ].join('\r\n');
      panel.gateway.emit(session.id, data);
    });
  }, transcripts);
}

try {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 800 } });
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('termexo.appearance', JSON.stringify({ size: 14 }));
    localStorage.setItem('termexo.terminalFontSize', '14');
  });
  await page.goto(url.href, { waitUntil: 'networkidle' });
  const panels = page.locator('.terminal-panel');
  await panels.nth(1).waitFor();
  // The browser build has no installed CLIs. Make the fixture Codex selectable,
  // as in the responsive smoke test, without connecting to an account or a PTY.
  await page.evaluate(() => {
    const app = globalThis.ng?.getComponent(document.querySelector('app-root'));
    if (!app?.previewMode) throw new Error('A dev build in browser preview mode is required.');
    app.agents.setInstallation({ agentType: 'codex', installed: true, healthy: true });
  });
  await loadLocalTranscripts(page);
  await press(page, page.getByRole('button', { name: 'Session details' }));
  await page.mouse.move(410, 550);
  await page.waitForTimeout(400);
  await saveStill(page, 'workspace-tour');

  await showPointer(page);
  const capture = await startRecording(page, {
    frameDirectory: join(scratch, 'frames'), maxWidth: 1280, maxHeight: 800,
  });
  await page.mouse.move(420, 550);
  await page.waitForTimeout(1100);
  await command(page, panels.first(), 'status');
  await page.waitForTimeout(800);
  const tabs = page.getByTestId('tab-overflow-toggle');
  await press(page, tabs);
  const row = name => page.locator('.recents-row-select').filter({ hasText: name });
  await row('Codex - Tests').hover();
  await page.waitForTimeout(1100);
  await press(page, row('Codex - Tests'));
  await page.waitForTimeout(700);
  await press(page, tabs);
  await row('Claude - Core').hover();
  await page.waitForTimeout(650);
  await press(page, row('Claude - Core'));
  await page.waitForTimeout(750);
  await press(page, page.getByTestId('terminal-session-menu').filter({ visible: true }).first());
  await press(page, page.getByRole('menuitem', { name: 'Hand off to another Agent' }));
  const handoff = page.getByRole('dialog', { name: 'Resume session' });
  await press(page, handoff.getByRole('radio', { name: 'Codex CLI' }));
  await page.mouse.move(1250, 780, { steps: 15 });
  await page.waitForTimeout(800);
  await saveStill(handoff, 'session-handoff');
  await page.waitForTimeout(900);
  await press(page, handoff.getByRole('button', { name: 'Take over with Codex CLI' }));
  await handoff.waitFor({ state: 'hidden' });
  await page.waitForTimeout(1500);
  const result = await capture.stop();
  if (result.frameCount < 15) throw new Error('The recording has too few source frames.');
  await renderVideo(result, join(scratch, 'workspace-tour.mp4'));

  const hud = await browser.newPage({
    locale: 'en-US', viewport: { width: 720, height: 510 }, deviceScaleFactor: 1.5,
  });
  hud.on('pageerror', error => errors.push(error.message));
  const hudUrl = new URL(url);
  hudUrl.searchParams.set('window', 'floating-widget');
  await hud.goto(hudUrl.href, { waitUntil: 'networkidle' });
  await hud.getByTestId('floating-expand').waitFor();
  await hud.evaluate(() => document.fonts.ready);
  // A neutral desktop behind the transparent widget, visible only in the movie.
  const backdrop = await hud.addStyleTag({ content: 'html.floating-widget-window { background: #15191f !important; }' });
  await showPointer(hud);
  const hudCapture = await startRecording(hud, {
    frameDirectory: join(scratch, 'hud-frames'), maxWidth: 1080, maxHeight: 766,
  });
  await hud.mouse.move(52, 70);
  await hud.waitForTimeout(850);
  await press(hud, hud.getByTestId('floating-expand'));
  await hud.getByTestId('floating-active-agents-pane').waitFor();
  await hud.waitForTimeout(1250);
  await press(hud, hud.getByTestId('floating-tab-notices'));
  await hud.getByTestId('floating-notices-pane').waitFor();
  await hud.waitForTimeout(1500);
  await press(hud, hud.getByTestId('floating-tab-active'));
  await hud.getByTestId('floating-active-agents-pane').waitFor();
  await hud.mouse.move(719, 509, { steps: 15 });
  await hud.waitForTimeout(1200);
  const hudResult = await hudCapture.stop();
  if (hudResult.frameCount < 15) throw new Error('The HUD screencast has too few source frames.');
  await renderVideo(hudResult, join(scratch, 'floating-hud-tour.mp4'));
  await backdrop.evaluate(element => element.remove());
  await hud.mouse.move(-10, -10);
  await saveStill(hud, 'floating-hud', { omitBackground: true });
  if (errors.length) throw new Error(errors.join('\n'));
  for (const name of ['workspace-tour.webp', 'session-handoff.webp', 'floating-hud.webp',
    'workspace-tour.mp4', 'floating-hud-tour.mp4']) {
    await copyFile(join(scratch, name), join(assets, name));
  }
} finally {
  await browser.close();
  await rm(scratch, { recursive: true, force: true });
}
