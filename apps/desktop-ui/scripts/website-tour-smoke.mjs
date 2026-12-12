// Run against a local static server so tests never count as production visits.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { resolveBrowserExecutable } from './lib/browser-executable.mjs';

const site = new URL(process.env.TERMEXO_SITE_URL ?? 'http://127.0.0.1:4590/');
if (!['localhost', '127.0.0.1', '[::1]'].includes(site.hostname)) {
  throw new Error('Use a local preview of the website directory.');
}

const browser = await chromium.launch({ executablePath: resolveBrowserExecutable() });
try {
  for (const locale of ['en-US', 'zh-CN']) {
    for (const width of [1440, 390, 320]) {
      const mobile = width < 600;
      const page = await browser.newPage({
        locale, isMobile: mobile, hasTouch: mobile,
        viewport: { width, height: mobile ? 680 : 900 },
        reducedMotion: width === 390 ? 'reduce' : 'no-preference',
      });
      page.setDefaultTimeout(6000);
      const errors = [];
      const requests = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname.endsWith('.mp4')) requests.push(request.url());
      });
      await page.goto(site.href);
      assert.equal(requests.length, 0, 'Do not preload video');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.ok(await page.locator('#workbench-demo .film-action').evaluate(button => {
        const rect = button.getBoundingClientRect();
        return rect.top > 0 && rect.bottom <= innerHeight;
      }), 'First play button should fit in the initial viewport');

      const hero = page.locator('#top');
      const motion = page.locator('[data-motion-toggle]');
      const signal = page.locator('.hero-signals');
      assert.equal(await signal.getAttribute('aria-hidden'), 'true');
      await page.waitForFunction(() => document.querySelector('.hero-signals').width > 300);
      assert.equal(await motion.isDisabled(), width === 390);
      if (width !== 390) await motion.click();
      assert.equal(await motion.getAttribute('aria-pressed'), 'true');
      await page.locator('#tour-handoff').click();
      assert.equal(await hero.getAttribute('data-scene'), 'session-handoff');
      assert.ok(await hero.evaluate(el => !el.getAnimations({ subtree: true }).some(a => a.playState === 'running')));
      if (width !== 390) await motion.click();
      // Test the same links a first-time visitor follows from GitHub, on a cold load.
      for (const id of ['session-handoff', 'floating-hud-promo', 'workbench-demo']) {
        await page.goto(new URL('?from=' + id + '#' + id, site).href);
        await page.waitForFunction(() => {
          const tabs = document.querySelector('[data-tour-tabs]').getBoundingClientRect();
          const top = document.querySelector('[data-header]').getBoundingClientRect().bottom;
          return tabs.top >= top && tabs.bottom <= innerHeight;
        });
        assert.equal(await page.locator('#top').evaluate(el => el.scrollTop), 0);
        assert.equal(await hero.getAttribute('data-scene'), id === 'floating-hud-promo' ? 'floating-hud' : id);
        assert.ok(await page.locator('#' + id).isVisible());
      }

      const start = page.locator('#workbench-demo .film-start');
      const mp4 = '**/workspace-tour.mp4*';
      await page.route(mp4, route => route.abort('failed'));
      await start.click();
      await start.locator('[data-i18n="retryFilm"]').waitFor();
      assert.ok(await start.isEnabled());
      await page.unroute(mp4);
      await start.press('Enter');
      await page.waitForFunction(() => {
        const film = document.querySelector('#workbench-demo video');
        return film.currentTime > 0 && film.controls && film === document.activeElement;
      });
      assert.ok(await hero.evaluate(el => el.classList.contains('watching')));
      await page.locator('#tour-desk').press('ArrowRight');
      assert.ok(await page.locator('#workbench-demo video').evaluate(el => el.paused));
      assert.ok(await page.locator('#session-handoff').isVisible());
      await page.locator('[data-play-handoff]').click();
      await page.waitForFunction(() => {
        const film = document.querySelector('#session-handoff video');
        const rect = film.getBoundingClientRect();
        return !film.paused && film.currentTime > 0 && rect.top >= 0 && rect.bottom <= innerHeight;
      });

      const enlarge = page.locator('[data-enlarge]');
      await enlarge.click();
      const scroll = page.locator('.image-viewer .image-scroll');
      assert.ok(await scroll.evaluate(el => el.clientWidth > 0 && el.clientWidth === el.scrollWidth));
      if (mobile) {
        await page.locator('.image-zoom').click();
        assert.ok(await scroll.evaluate(el => el.scrollWidth > el.clientWidth));
        await scroll.locator('img').click();
        assert.ok(await scroll.evaluate(el => el.clientWidth === el.scrollWidth));
      }
      await page.keyboard.press('Escape');
      assert.ok(await enlarge.evaluate(el => el === document.activeElement));
      await page.locator('#fleet-promo .film-start').click();
      await page.waitForFunction(() => document.querySelector('#fleet-promo video').currentTime > 0);
      assert.ok(await page.locator('#session-handoff video').evaluate(el => el.paused));
      assert.deepEqual(errors, []);
      await page.close();
      console.log('Passed', locale, width);
    }
  }
} finally {
  await browser.close();
}
