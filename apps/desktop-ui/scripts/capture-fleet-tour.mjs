// Start Termexo-Fleet's browser preview (npm run dev) before running this capture.
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { resolveBrowserExecutable } from './lib/browser-executable.mjs';
import { renderVideo, startRecording } from './lib/screen-recorder.mjs';
import { press, showPointer } from './lib/tour-pointer.mjs';

const url = new URL(process.env.FLEET_PREVIEW_URL ?? 'http://127.0.0.1:4201');
if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
  throw new Error('Start the local Fleet browser preview before recording.');
}

const assets = fileURLToPath(new URL('../../../website/assets/', import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'termexo-fleet-tour-'));
const viewport = { width: 1440, height: 900 };
const browser = await chromium.launch({ executablePath: resolveBrowserExecutable() });
try {
  const page = await browser.newPage({ viewport, locale: 'zh-CN' });
  await page.route('**/*', route => {
    return new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort();
  });
  await page.goto(url.href);
  await page.getByText('浏览器预览模式', { exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  const preset = page.locator('.preset-chip', { hasText: '架构重构 + L4 审查' });
  const forecast = page.locator('.route-forecast-ribbon');
  const terminal = page.locator('.terminal-action-btn').first();
  await preset.waitFor();
  await showPointer(page);
  const recorder = await startRecording(page, {
    frameDirectory: scratch,
    maxWidth: viewport.width,
    maxHeight: viewport.height,
  });
  await page.waitForTimeout(1100);
  await press(page, preset);
  await forecast.getByText('已锁定 L3 档位').waitFor();
  await forecast.getByText('Mac Studio · Codex Team #1').waitFor();
  await page.waitForTimeout(1650);
  await press(page, terminal);
  await page.locator('.terminal-drawer .terminal-output').waitFor();
  await page.waitForTimeout(2200);
  await press(page, page.getByRole('button', { name: '关闭终端抽屉' }));
  await page.waitForTimeout(1100);
  const capture = await recorder.stop();
  if (capture.frameCount < 15) throw new Error('Too few frames to show the routing interaction.');
  await renderVideo(capture, join(scratch, 'tour.mp4'));

  // A separate page yields an unobstructed, high-DPI poster in the same selected state.
  const posterPage = await browser.newPage({ viewport, deviceScaleFactor: 1.5 });
  await posterPage.goto(url.href);
  await posterPage.getByText('浏览器预览模式', { exact: true }).waitFor();
  await posterPage.locator('.preset-chip', { hasText: '架构重构 + L4 审查' }).click();
  await posterPage.locator('.route-forecast-ribbon').getByText('已锁定 L3 档位').waitFor();
  await posterPage.screenshot({ path: join(scratch, 'poster.png'), animations: 'disabled' });
  execFileSync(process.env.FFMPEG_PATH ?? 'ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', join(scratch, 'poster.png'),
    '-vf', 'scale=1800:-2', '-quality', '87', '-compression_level', '6', join(scratch, 'poster.webp'),
  ]);
  await copyFile(join(scratch, 'poster.webp'), join(assets, 'fleet-deck-tour.webp'));
  await copyFile(join(scratch, 'tour.mp4'), join(assets, 'fleet-deck-tour.mp4'));
} finally {
  await browser.close();
  await rm(scratch, { recursive: true, force: true });
}
