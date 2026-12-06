import { chromium } from 'playwright-core';
import { resolveBrowserExecutable } from './lib/browser-executable.mjs';

const APP_URL = process.env.TERMEXO_URL ?? 'http://127.0.0.1:4200';
const BROWSER_PATH = resolveBrowserExecutable();

const browser = await chromium.launch({
  executablePath: BROWSER_PATH,
  headless: true,
});

try {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
  const errors = [];

  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));

  // Older clients may have a fixed preview width saved.
  await page.addInitScript(() => localStorage.setItem('termexo.previewWidth', '640'));
  await page.goto(APP_URL, { waitUntil: 'networkidle' });
  await page.locator('.terminal-panel').first().waitFor();

  const setLayout = async (layout) => {
    const updated = await page.evaluate((nextLayout) => {
      const root = document.querySelector('app-root');
      const app = root && globalThis.ng?.getComponent(root);
      if (!app?.state?.setLayout) {
        return false;
      }
      app.state.setLayout(nextLayout);
      return true;
    }, layout);
    if (!updated) {
      throw new Error(`could not set terminal layout to ${layout}`);
    }
    await page.waitForTimeout(180);
  };

  const inspectViewport = async ({ label, width, height, expected }) => {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(260);

    const snapshot = await page.evaluate(() => {
      const toRect = (element) => {
        if (!element) {
          return null;
        }
        const rect = element.getBoundingClientRect();
        return {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          right: rect.right,
          bottom: rect.bottom,
        };
      };
      const trackCount = (value) =>
        value.trim() ? value.trim().split(/\s+/).filter(Boolean).length : 0;
      const shell = document.querySelector('.app-shell');
      const workbench = document.querySelector('app-terminal-workbench:not(.workspace-hidden)');
      const grid = workbench?.querySelector('.terminal-grid');
      const workspaceSidebar = document.querySelector('app-workspace-sidebar');
      const inspector = document.querySelector('app-inspector-panel');
      const panels = [
        ...(grid?.querySelectorAll('app-terminal-panel:not(.workbench-hidden) .terminal-panel') ??
          []),
      ];
      const screens = panels.map((panel) => panel.querySelector('.xterm-screen')).filter(Boolean);
      const gridStyle = grid ? getComputedStyle(grid) : null;
      const tabHeader = document.querySelector('.app-shell > .terminal-tabs');
      const toolbar = tabHeader && getComputedStyle(tabHeader).display !== 'none' ? tabHeader : null;
      const tabStrip = toolbar?.querySelector('.tab-strip');

      return {
        viewport: { width: innerWidth, height: innerHeight },
        document: {
          clientWidth: document.documentElement.clientWidth,
          clientHeight: document.documentElement.clientHeight,
          scrollWidth: document.documentElement.scrollWidth,
          scrollHeight: document.documentElement.scrollHeight,
        },
        shell: toRect(shell),
        tabRow: toRect(toolbar),
        workbench: toRect(workbench),
        grid: toRect(grid),
        workspaceSidebar: toRect(workspaceSidebar),
        workspaceSidebarVisible:
          Boolean(workspaceSidebar) && getComputedStyle(workspaceSidebar).display !== 'none',
        brandCount: [...document.querySelectorAll('.app-brand')].filter((brand) => brand.getClientRects().length).length,
        sidebarBrand: Boolean(workspaceSidebar?.querySelector('.sidebar-heading .app-brand')?.getClientRects().length),
        inspector: toRect(inspector),
        inspectorVisible: Boolean(inspector) && getComputedStyle(inspector).display !== 'none',
        statusDisplay: getComputedStyle(document.querySelector('.statusbar')).display,
        layout: grid?.getAttribute('data-layout'),
        visibleCount: Number(grid?.getAttribute('data-visible-count') ?? 0),
        columnTracks: trackCount(gridStyle?.gridTemplateColumns ?? ''),
        rowTracks: trackCount(gridStyle?.gridTemplateRows ?? ''),
        overflowX: gridStyle?.overflowX,
        overflowY: gridStyle?.overflowY,
        panels: panels.map(toRect),
        screens: screens.map(toRect),
        footers: panels.map((panel) => getComputedStyle(panel.querySelector('footer')).display),
        paneHeaderCount: panels.filter((panel) => panel.querySelector('header')).length,
        headerControls: [...document.querySelectorAll('.app-shell > .terminal-tabs app-terminal-tab-controls button, .app-shell > .terminal-tabs .tab-actions, app-terminal-workbench:not(.workspace-hidden) .terminal-panel.active header.pane-header button')]
          .filter((button) => button.getClientRects().length)
          .map(toRect),
        toolbarClipped: toolbar ? toolbar.scrollWidth - toolbar.clientWidth : 0,
        hasTabScrollbar: tabStrip ? /auto|scroll/.test(getComputedStyle(tabStrip).overflowX) : false,
        hiddenTabs: tabStrip?.querySelectorAll('.tab-slot[hidden]').length ?? 0,
        hiddenMultiPaneTerminals:
          panels.length > 1
            ? Math.max(0, (tabStrip?.querySelectorAll('.terminal-tab-slot').length ?? 0) - panels.length)
            : null,
        overflowTrigger: Boolean(document.querySelector('[data-testid="tab-overflow-toggle"]')),
        activeTabInRow: Boolean(
          tabStrip?.querySelector('.tab-slot:not([hidden]) .tab.active') ||
          (panels.length > 1 && document.querySelector('app-terminal-workbench:not(.workspace-hidden) .terminal-panel.active header.pane-header')),
        ),
      };
    });

    const viewport = snapshot.viewport;
    if (
      snapshot.document.scrollWidth > snapshot.document.clientWidth ||
      snapshot.document.scrollHeight > snapshot.document.clientHeight
    ) {
      throw new Error(`${label}: document overflowed: ${JSON.stringify(snapshot.document)}`);
    }
    if (
      !snapshot.shell ||
      snapshot.shell.x < -1 ||
      snapshot.shell.y < -1 ||
      snapshot.shell.right > viewport.width + 1 ||
      snapshot.shell.bottom > viewport.height + 1
    ) {
      throw new Error(`${label}: app shell is outside the viewport`);
    }
    if (
      !snapshot.workbench ||
      !snapshot.grid ||
      snapshot.visibleCount !== (expected.visibleCount ?? 2)
    ) {
      throw new Error(`${label}: terminal workbench rendered the wrong terminal count`);
    }
    if (
      snapshot.workspaceSidebarVisible !== expected.workspaceSidebar ||
      snapshot.inspectorVisible !== expected.inspector
    ) {
      throw new Error(`${label}: sidebar state is incorrect: ${JSON.stringify(snapshot)}`);
    }
    if (snapshot.workspaceSidebarVisible && Math.abs(snapshot.workspaceSidebar.y - snapshot.shell.y) > 1) {
      throw new Error(`${label}: workspace sidebar does not start at the top of the window`);
    }
    if (snapshot.inspectorVisible && Math.abs(snapshot.inspector.y - snapshot.shell.y) > 1) {
      throw new Error(`${label}: the Work status panel does not start at the top of the window`);
    }
    if (expected.focusMode) {
      if (!snapshot.tabRow || snapshot.brandCount !== 0 || Math.abs(snapshot.workbench.y - snapshot.tabRow.bottom) > 1) {
        throw new Error(`${label}: the terminal does not fill the available space beneath its tabs`);
      }
    } else {
      if (!snapshot.tabRow || Math.abs(snapshot.tabRow.y - snapshot.shell.y) > 1) {
        throw new Error(`${label}: the terminal tabs are not at the window edge`);
      }
      if (snapshot.brandCount !== 1 || snapshot.sidebarBrand !== snapshot.workspaceSidebarVisible) {
        throw new Error(`${label}: brand is not in the leftmost header`);
      }
    }
    if (
      snapshot.columnTracks !== expected.columnTracks ||
      snapshot.rowTracks !== expected.rowTracks
    ) {
      throw new Error(`${label}: terminal tracks did not adapt: ${JSON.stringify(snapshot)}`);
    }
    if (snapshot.statusDisplay !== expected.statusDisplay) {
      throw new Error(`${label}: status bar visibility is incorrect`);
    }
    const expectedPaneHeaders = snapshot.visibleCount > 1 ? snapshot.visibleCount : 0;
    if (snapshot.paneHeaderCount !== expectedPaneHeaders || !snapshot.headerControls.length ||
        snapshot.headerControls.some((rect) => !rect || rect.right > viewport.width + 1)) {
      throw new Error(
        `${label}: terminal header controls are off screen or pane headers mismatch (${snapshot.paneHeaderCount} vs ${expectedPaneHeaders}): ${JSON.stringify(snapshot.headerControls)}`,
      );
    }
    const expectedOverflow =
      snapshot.hiddenMultiPaneTerminals !== null
        ? snapshot.hiddenMultiPaneTerminals > 0
        : snapshot.hiddenTabs > 0;
    if (snapshot.hasTabScrollbar || snapshot.overflowTrigger !== expectedOverflow) {
      throw new Error(label + ': overflowing tabs should be in a menu');
    }
    if (!snapshot.activeTabInRow) {
      throw new Error(label + ': the active terminal tab was pushed into the menu');
    }
    // Leave room for the New button and terminal controls.
    if (snapshot.toolbarClipped > 1) {
      throw new Error(
        `${label}: ${snapshot.toolbarClipped}px of the terminal toolbar is hidden behind a scroll`,
      );
    }
    if (
      snapshot.screens.length !== snapshot.visibleCount ||
      snapshot.screens.some((screen) => !screen || screen.width < 80 || screen.height < 36)
    ) {
      throw new Error(
        `${label}: xterm did not refit to a usable size: ${JSON.stringify(snapshot)}`,
      );
    }

    return {
      label,
      viewport: snapshot.viewport,
      workbench: snapshot.workbench,
      layout: snapshot.layout,
      tracks: `${snapshot.columnTracks}x${snapshot.rowTracks}`,
      sidebars: {
        workspace: snapshot.workspaceSidebarVisible,
        inspector: snapshot.inspectorVisible,
      },
      statusDisplay: snapshot.statusDisplay,
      footers: snapshot.footers,
    };
  };

  await setLayout('grid');
  const results = [];
  results.push(
    await inspectViewport({
      label: 'desktop',
      width: 1440,
      height: 900,
      expected: {
        workspaceSidebar: true,
        inspector: true,
        columnTracks: 2,
        rowTracks: 1,
        statusDisplay: 'flex',
      },
    }),
  );
  const terminalMenu = page.getByTestId('terminal-session-menu');
  const terminalTabs = page.locator('.terminal-tab-slot:not([hidden]) > .tab');
  const activePane = page.locator('app-terminal-workbench:not(.workspace-hidden) .terminal-panel.active');
  await activePane.getByTestId('terminal-session-menu').waitFor();
  const terminalScreens = await page.locator('.terminal-panel .xterm-screen').elementHandles();
  const visiblePanels = page.locator('app-terminal-workbench:not(.workspace-hidden) app-terminal-panel:not(.workbench-hidden)');
  const originalName = (await activePane.locator('.pane-title').textContent()).trim();
  const secondPane = visiblePanels.nth(1).locator('.terminal-panel');
  const secondName = (await secondPane.locator('.pane-title').textContent()).trim();
  // Verify drag-to-swap reorders panes without recreating terminals
  await visiblePanels.nth(0).locator('header.pane-header').dragTo(visiblePanels.nth(1).locator('header.pane-header'));
  await page.waitForFunction((first) => {
    const panels = [...document.querySelectorAll('app-terminal-workbench:not(.workspace-hidden) app-terminal-panel:not(.workbench-hidden)')]
      .sort((a, b) => Number(getComputedStyle(a).order) - Number(getComputedStyle(b).order));
    return panels[1]?.querySelector('.pane-title')?.textContent?.trim() === first;
  }, originalName);
  // Drag back to original order
  await visiblePanels.nth(0).locator('header.pane-header').dragTo(visiblePanels.nth(1).locator('header.pane-header'));
  await page.waitForFunction((first) => {
    const panels = [...document.querySelectorAll('app-terminal-workbench:not(.workspace-hidden) app-terminal-panel:not(.workbench-hidden)')]
      .sort((a, b) => Number(getComputedStyle(a).order) - Number(getComputedStyle(b).order));
    return panels[0]?.querySelector('.pane-title')?.textContent?.trim() === first;
  }, originalName);
  // Click second pane to verify switching focus between visible panes
  await secondPane.click({ position: { x: 80, y: 15 } });
  await page.waitForFunction((name) => {
    const pane = document.activeElement?.closest('.terminal-panel.active');
    return pane?.getAttribute('aria-label') === name && document.activeElement.matches('.xterm-helper-textarea');
  }, secondName);
  await visiblePanels.nth(0).locator('.terminal-panel').click({ position: { x: 80, y: 15 } });
  await page.waitForFunction((name) => {
    const pane = document.activeElement?.closest('.terminal-panel.active');
    return pane?.getAttribute('aria-label') === name && document.activeElement.matches('.xterm-helper-textarea');
  }, originalName);
  if (!(await page.evaluate((screens) => screens.every((screen) => screen.isConnected), terminalScreens))) {
    throw new Error('switching tabs recreated an existing terminal');
  }

  await activePane.locator('.pane-title').dblclick();
  const inlineRename = page.locator('.pane-rename-input');
  await inlineRename.fill('Renamed in the tab');
  await inlineRename.press('Enter');
  await activePane.locator('.pane-title').getByText('Renamed in the tab').waitFor();
  await activePane.locator('.pane-title').dblclick();
  await inlineRename.fill('Cancelled rename');
  await inlineRename.press('Escape');
  await activePane.locator('.pane-title').getByText('Renamed in the tab').waitFor();
  await activePane.locator('.pane-title').dblclick();
  await inlineRename.fill(originalName);
  await inlineRename.press('Enter');
  await activePane.locator('.pane-title').getByText(originalName, { exact: true }).waitFor();

  const currentStatus = async (status) => page.evaluate((status) => {
    const app = globalThis.ng.getComponent(document.querySelector('app-root'));
    app.state.updateTerminalStatus(app.activeTerminalId(), status);
  }, status);
  await currentStatus('RUNNING');
  await terminalMenu.click();
  await page.getByRole('menuitem', { name: '设为空闲' }).click();
  const idlePane = activePane.and(page.locator('[data-status="IDLE"]'));
  await idlePane.waitFor();
  await currentStatus('WAITING_APPROVAL');
  await terminalMenu.click();
  if (await page.getByRole('menuitem', { name: '设为空闲' }).count()) {
    throw new Error('the terminal actions offer Set idle while approval is pending');
  }
  await page.keyboard.press('Escape');
  await currentStatus('COMPLETED');
  await page.getByTestId('terminal-completion-confirm').click();
  await idlePane.waitFor();
  await page.getByTestId('terminal-model-switch').click();
  const modelDialog = page.locator('app-model-switch-dialog').getByRole('dialog');
  await modelDialog.waitFor();
  await page.keyboard.press('Escape');
  await modelDialog.waitFor({ state: 'hidden' });

  const menuAction = async (testId) => {
    await terminalMenu.click();
    await page.getByTestId(testId).click();
  };
  const enterTerminalFocus = async () => {
    await menuAction('terminal-focus-toggle');
    await page.locator('.app-shell.terminal-focus-mode').waitFor();
  };
  const waitForRestoredLayout = () => page.locator('.app-shell:not(.terminal-focus-mode)').waitFor();
  await enterTerminalFocus();
  results.push(
    await inspectViewport({
      label: 'terminal-focus-desktop',
      width: 1440,
      height: 900,
      expected: {
        focusMode: true,
        workspaceSidebar: false,
        inspector: false,
        visibleCount: 1,
        columnTracks: 1,
        rowTracks: 1,
        statusDisplay: 'none',
      },
    }),
  );
  await menuAction('terminal-focus-toggle');
  await waitForRestoredLayout();
  await menuAction('terminal-layout-fill-toggle');
  results.push(
    await inspectViewport({
      label: 'terminal-maximized',
      width: 1440,
      height: 900,
      expected: {
        workspaceSidebar: true,
        inspector: true,
        visibleCount: 1,
        columnTracks: 1,
        rowTracks: 1,
        statusDisplay: 'flex',
      },
    }),
  );
  await menuAction('terminal-layout-fill-toggle');
  results.push(
    await inspectViewport({
      label: 'compact-workspace',
      width: 900,
      height: 600,
      expected: {
        workspaceSidebar: true,
        inspector: true,
        columnTracks: 1,
        rowTracks: 2,
        statusDisplay: 'flex',
      },
    }),
  );
  results.push(
    await inspectViewport({
      label: 'minimum-window',
      width: 720,
      height: 480,
      expected: {
        workspaceSidebar: false,
        inspector: false,
        columnTracks: 1,
        rowTracks: 2,
        statusDisplay: 'none',
      },
    }),
  );
  await enterTerminalFocus();
  results.push(
    await inspectViewport({
      label: 'terminal-focus-minimum-window',
      width: 720,
      height: 480,
      expected: {
        focusMode: true,
        workspaceSidebar: false,
        inspector: false,
        visibleCount: 1,
        columnTracks: 1,
        rowTracks: 1,
        statusDisplay: 'none',
      },
    }),
  );
  await page.locator('app-terminal-panel:not(.workbench-hidden) .xterm-helper-textarea').focus();
  await page.keyboard.press('Shift+Escape');
  await waitForRestoredLayout();

  // A phone reached through remote access. The workspace still stores the grid layout; drawing
  // falls back to a single terminal, and both side panels float instead of taking a column.
  results.push(
    await inspectViewport({
      label: 'phone',
      width: 390,
      height: 844,
      expected: {
        workspaceSidebar: false,
        inspector: false,
        visibleCount: 1,
        columnTracks: 1,
        rowTracks: 1,
        statusDisplay: 'flex',
      },
    }),
  );

  // Notifications share the narrow tab row with the active tab and terminal controls.
  await page.setViewportSize({ width: 320, height: 512 });
  const noticeFixture = await page.evaluate(() => {
    const app = globalThis.ng.getComponent(document.querySelector('app-root'));
    const { id, status } = app.state.activeTerminal();
    app.state.updateTerminalStatus(id, 'WAITING_INPUT');
    return { id, status };
  });
  const noticeTrigger = page.locator('.global-notice-trigger');
  const noticePanel = page.locator('.global-notice-panel');
  const waitForVisibleActiveTab = () => page.waitForFunction(() => {
    const caption = document.querySelector('.tab.active .tab-caption');
    const toolbar = document.querySelector('.terminal-tabs');
    const overflow = toolbar.querySelector('.tab-overflow-trigger');
    return caption?.getBoundingClientRect().width >= 12 && toolbar.scrollWidth <= toolbar.clientWidth &&
      (!overflow || overflow.getBoundingClientRect().right <= caption.closest('.tab').getBoundingClientRect().left + 1);
  });

  await waitForVisibleActiveTab();
  await terminalMenu.click();
  const mobileMenu = page.locator('#terminal-session-actions');
  await mobileMenu.waitFor();
  await mobileMenu.getByRole('menuitem', { name: /模型/ }).waitFor();
  await page.keyboard.press('Escape');
  await mobileMenu.waitFor({ state: 'hidden' });
  await noticeTrigger.click();
  await noticePanel.waitFor();
  const panelBounds = await noticePanel.boundingBox();
  const triggerBounds = await noticeTrigger.boundingBox();
  if (
    !panelBounds ||
    !triggerBounds ||
    panelBounds.x < 7 ||
    panelBounds.x + panelBounds.width > 313 ||
    panelBounds.y < triggerBounds.y + triggerBounds.height ||
    panelBounds.y + panelBounds.height > 505
  ) {
    throw new Error('notice panel is outside the narrow viewport or overlapping its trigger');
  }
  await page.keyboard.press('Escape');
  await noticePanel.waitFor({ state: 'hidden' });
  if (!(await noticeTrigger.evaluate((button) => button === document.activeElement))) {
    throw new Error('Escape should restore focus to the notices button');
  }

  await noticeTrigger.click();
  await noticePanel.waitFor();
  await page.mouse.click(20, 490);
  await noticePanel.waitFor({ state: 'hidden' });

  // Render the remote indicators in the local preview to measure the space they take.
  await page.evaluate((id) => {
    const app = globalThis.ng.getComponent(document.querySelector('app-root'));
    app.remoteMode = true;
    app.state.updateTerminalStatus(id, 'FAILED');
  }, noticeFixture.id);
  await page.locator('app-remote-connection-badge .remote-badge').waitFor();
  await waitForVisibleActiveTab();
  for (const width of [390, 420, 480, 550]) {
    await page.setViewportSize({ width, height: 512 });
    await waitForVisibleActiveTab();
  }
  await page.evaluate(({ id, status }) => {
    const app = globalThis.ng.getComponent(document.querySelector('app-root'));
    app.state.updateTerminalStatus(id, status);
  }, noticeFixture);
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('.terminal-panel').first().waitFor();

  // Keep the workbench itself above 720px after both sidebars take their columns.
  await page.setViewportSize({ width: 1440, height: 480 });
  const sidebarsReopened = await page.evaluate(() => {
    const root = document.querySelector('app-root');
    const app = root && globalThis.ng?.getComponent(root);
    if (!app?.workspaceSidebarOpen?.set || !app?.inspectorOpen?.set) {
      return false;
    }
    app.workspaceSidebarOpen.set(true);
    app.inspectorOpen.set(true);
    return true;
  });
  if (!sidebarsReopened) {
    throw new Error('could not reopen sidebars for short-window verification');
  }
  await setLayout('rows');
  results.push(
    await inspectViewport({
      label: 'short-window',
      width: 1440,
      height: 480,
      expected: {
        workspaceSidebar: true,
        inspector: true,
        columnTracks: 2,
        rowTracks: 1,
        statusDisplay: 'none',
      },
    }),
  );

  await page.evaluate(async () => {
    const app = globalThis.ng.getComponent(document.querySelector('app-root'));
    await app.openProjectPreview();
  });
  const preview = page.locator('.preview-tab-content:not(.view-hidden)');
  const workStatus = page.locator('#agent-inspector');
  await preview.waitFor();
  await workStatus.waitFor({ state: 'hidden' });
  for (const width of [1440, 2048]) {
    await page.setViewportSize({ width, height: 800 });
    const remaining = await preview.evaluate((tab) =>
      tab.getBoundingClientRect().right -
      tab.querySelector('app-project-preview-panel').getBoundingClientRect().right,
    );
    if (Math.abs(remaining) > 1) {
      throw new Error(`preview leaves ${remaining}px unused when Work status is hidden at ${width}px`);
    }
  }
  await page.evaluate(() => {
    const app = globalThis.ng.getComponent(document.querySelector('app-root'));
    app.selectTerminal(app.state.activeTerminal().id);
  });
  await workStatus.waitFor();

  await page.setViewportSize({ width: 1440, height: 900 });
  await setLayout('single');
  const lastTerminal = await page.evaluate(() => {
    const app = globalThis.ng.getComponent(document.querySelector('app-root'));
    const initialId = app.activeTerminalId();
    for (let index = 1; index <= 7; index++) {
      app.state.createTerminal({ agentType: 'codex', name: 'Agent session ' + index });
    }
    const last = app.state.activeTerminal();
    app.state.selectTerminal(initialId);
    return last.name;
  });
  await page.getByTestId('tab-overflow-toggle').waitFor();
  if ((await terminalTabs.count()) !== 1) {
    throw new Error('only the active tab should occupy the full-row strip while unselected tabs stay folded');
  }
  const activeCaption = terminalTabs.first().locator('.tab-caption');
  if (!(await activeCaption.evaluate((label) => label.scrollWidth <= label.clientWidth + 1))) {
    throw new Error('active session title should fit cleanly in the full-row active tab');
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.getByTestId('tab-overflow-toggle').click();
  const recentsDeck = page.locator('.recents-deck');
  await recentsDeck.evaluate((deck) => Promise.all(deck.getAnimations().map((animation) => animation.finished)));
  const deckBounds = await recentsDeck.boundingBox();
  const visibleCards = await recentsDeck.evaluate((deck) => {
    const { left, right } = deck.getBoundingClientRect();
    return [...deck.querySelectorAll('.recents-card')]
      .map((card) => ({
        bounds: card.getBoundingClientRect(),
        name: card.querySelector('.recents-card-id strong')?.textContent,
      }))
      .filter(({ bounds }) => bounds.left >= left && bounds.right <= right)
      .map(({ bounds: { right, top, height }, name }) => ({ right, top, height, name }));
  });
  if (!deckBounds || visibleCards.length < 4) {
    throw new Error('the desktop switcher should show at least four complete previews');
  }

  const activeBeforePan = await terminalTabs.and(page.locator('[aria-selected="true"]')).getAttribute('id');
  const lastVisibleCard = visibleCards.at(-1);
  const longPath = 'src-tauri/target/windows-local/release/bundle/nsis/Termexo_0.21.3_x64-setup.exe';
  await page.evaluate(async ({ name, path }) => {
    const panel = [...document.querySelectorAll('app-terminal-panel')]
      .map((element) => globalThis.ng.getComponent(element))
      .find((item) => item?.session()?.name === name);
    panel.terminal.resize(110, 28);
    const lines = Array.from({ length: 28 }, (_, index) => `安装包 ${index + 1} ${path}`);
    await new Promise((resolve) => panel.terminal.write(`\x1b[2J\x1b[H${lines.join('\r\n')}`, resolve));
  }, { name: lastVisibleCard.name, path: longPath });
  const deckRight = deckBounds.x + deckBounds.width;
  const cursorY = lastVisibleCard.top + lastVisibleCard.height / 2;
  const scrollOffset = () => recentsDeck.evaluate((deck) => deck.scrollLeft);
  const stoppedAt = async (offset, message) => {
    await page.waitForTimeout(210);
    if (Math.abs((await scrollOffset()) - offset) > 1) throw new Error(message);
  };
  await page.mouse.move(Math.min(lastVisibleCard.right - 6, deckRight - 30), cursorY);
  await stoppedAt(0, 'hovering the last visible preview moved the strip');
  const zoom = page.locator('.recents-card-zoom');
  const hoveredScale = await zoom.evaluate(async (card) => {
    await Promise.all(card.getAnimations().map((motion) => motion.finished));
    return new DOMMatrixReadOnly(getComputedStyle(card).transform).a;
  });
  if (hoveredScale !== 2) throw new Error('hovering a preview should double its size when it fits');
  const compactRow = recentsDeck.locator('.recents-card.is-focused .recents-screen-line')
    .filter({ hasText: longPath }).first();
  const compactLineIsComplete = await compactRow.evaluate((line) =>
    Math.abs(line.offsetHeight - Number.parseFloat(getComputedStyle(line).lineHeight)) < 1,
  );
  if (!compactLineIsComplete) throw new Error('compact terminal previews should preserve full text lines');
  const zoomLine = zoom.locator('.recents-screen-line').filter({ hasText: longPath }).first();
  const { fitsWidth, wraps, clipsAtWholeLine } = await zoomLine.evaluate((line) => {
    const lineHeight = Number.parseFloat(getComputedStyle(line).lineHeight);
    const viewportHeight = line.parentElement.clientHeight;
    const wholeLines = Math.round(viewportHeight / lineHeight);
    return {
      fitsWidth: line.scrollWidth <= line.clientWidth + 1,
      wraps: line.offsetHeight >= 2 * lineHeight - 1,
      clipsAtWholeLine: Math.abs(viewportHeight - wholeLines * lineHeight) < 1,
    };
  });
  if (!fitsWidth || !wraps || !clipsAtWholeLine) {
    throw new Error('enlarged terminal previews should wrap long paths and preserve full text lines');
  }
  await page.evaluate((name) => {
    const app = globalThis.ng.getComponent(document.querySelector('app-root'));
    const terminal = app.state.activeWorkspace().terminals.find((item) => item.name === name);
    app.state.updateTerminalStatus(terminal.id, 'THINKING');
  }, lastVisibleCard.name);
  const focusedName = await recentsDeck.locator('.recents-card.is-focused .recents-card-id strong').textContent();
  if (focusedName !== lastVisibleCard.name) {
    throw new Error('a live status update changed the preview under the pointer');
  }

  await page.mouse.move(deckRight - 32, deckBounds.y + 6);
  await zoom.and(page.locator('.recents-card-zoom-exit')).waitFor({ state: 'attached' });
  await zoom.waitFor({ state: 'detached' });

  await page.mouse.move(deckRight - 5, cursorY);
  await page.mouse.move(deckRight - 32, cursorY);
  await stoppedAt(0, 'briefly brushing the edge moved the strip');

  await page.mouse.move(deckRight - 5, cursorY);
  await page.waitForFunction(() => document.querySelector('.recents-deck').scrollLeft >= 24);
  await page.mouse.move(deckRight - 32, cursorY);
  const offsetAfterPan = await scrollOffset();
  await stoppedAt(offsetAfterPan, 'scrolling continued after leaving the right edge');
  await page.mouse.move(deckBounds.x + 32, cursorY);
  await stoppedAt(offsetAfterPan, 'hovering the first visible preview moved the strip');

  await page.mouse.move(deckBounds.x + 5, cursorY);
  await page.waitForFunction(
    (offset) => document.querySelector('.recents-deck').scrollLeft < offset - 5,
    offsetAfterPan,
  );
  await page.mouse.move(deckBounds.x + 32, cursorY);

  for (const direction of [1, -1]) {
    const clippedIndex = await recentsDeck.evaluate((deck, direction) => {
      const cards = [...deck.querySelectorAll('.recents-card')];
      const index = direction > 0
        ? cards.findIndex((card) => card.offsetLeft + card.offsetWidth > deck.clientWidth)
        : 2;
      deck.scrollLeft = direction > 0 ? 0 : cards[index].offsetLeft + cards[index].offsetWidth / 2;
      return index;
    }, direction);
    const edgeX = direction > 0 ? deckRight : deckBounds.x;
    await page.mouse.move(edgeX - direction * 4, cursorY);
    await page.waitForFunction(({ direction, clippedIndex }) => {
      const deck = document.querySelector('.recents-deck');
      const cards = deck.querySelectorAll('.recents-card');
      const card = cards[clippedIndex];
      const next = cards[clippedIndex + direction];
      const left = deck.scrollLeft;
      const right = left + deck.clientWidth;
      const peek = direction > 0 ? right - next.offsetLeft : next.offsetLeft + next.offsetWidth - left;
      return card.offsetLeft >= left && card.offsetLeft + card.offsetWidth <= right &&
        Math.abs(peek - 36) < 0.5;
    }, { direction, clippedIndex });
    const alignedOffset = await scrollOffset();
    await page.mouse.move(edgeX - direction * 6, cursorY);
    await stoppedAt(alignedOffset, 'staying at the edge should only reveal one card');
    await page.mouse.move(edgeX - direction * 32, cursorY);
  }

  if ((await terminalTabs.and(page.locator('[aria-selected="true"]')).getAttribute('id')) !== activeBeforePan) {
    throw new Error('preview scrolling should leave the active terminal selected');
  }

  const tabSearch = page.getByRole('searchbox', { name: '查找标签页' });
  await tabSearch.fill('no matching terminal');
  await page.getByText('没有匹配的标签页', { exact: true }).waitFor();
  await tabSearch.fill(lastTerminal);
  await tabSearch.press('Enter');
  await terminalTabs.filter({ hasText: lastTerminal }).and(page.locator('[aria-selected="true"]')).waitFor();

  if (errors.length > 0) {
    throw new Error(`browser errors:\n${errors.join('\n')}`);
  }

  console.log(JSON.stringify(results));
} finally {
  await browser.close();
}
