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
        tabCount: tabStrip?.querySelectorAll('.tab-slot').length ?? 0,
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
    if (snapshot.hasTabScrollbar || snapshot.overflowTrigger !== (snapshot.tabCount > 1)) {
      throw new Error(label + ': the tab switcher should be available whenever there are multiple tabs');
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
  const terminalTabs = page.locator('.terminal-tab-slot:visible > .tab');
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
      (!overflow || overflow.getBoundingClientRect().left >= caption.closest('.tab').getBoundingClientRect().right - 1);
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
  // The source text is transparent above the syntax layer. A scrollbar that inherits
  // currentColor still scrolls but has an invisible thumb in Chromium and WebView2.
  const sourcePanel = preview.locator('app-project-preview-panel');
  await sourcePanel.evaluate((panel) => {
    const tab = globalThis.ng.getComponent(panel).session();
    tab.file.set({ path: tab.root() + '/wide.html', kind: 'text', mime: 'text/html', content: 'wide '.repeat(240) });
  });
  const sourceArea = sourcePanel.locator('textarea.code');
  await sourceArea.waitFor();
  const visibleScroll = await sourceArea.evaluate((area) => {
    const style = getComputedStyle(area);
    const thumb = style.scrollbarColor.split(') ')[0];
    return area.scrollWidth > area.clientWidth && style.overflowX === 'auto' &&
      !/(?:\/\s*0|,\s*0)$/.test(thumb);
  });
  if (!visibleScroll) throw new Error('wide source needs a visible horizontal scrollbar');
  await sourceArea.evaluate((area) => { area.scrollLeft = area.scrollWidth; });
  await sourcePanel.locator('.code-body[style*="--code-scroll-x: -"]').waitFor();
  await sourcePanel.evaluate((panel) => globalThis.ng.getComponent(panel).session().file.set(null));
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
  const statusCollapse = workStatus.getByRole('button', { name: '折叠工作状态' });
  const inspectorTitle = await workStatus.locator('.inspector-heading > strong').boundingBox();
  const collapseBounds = await statusCollapse.boundingBox();
  if (!inspectorTitle || !collapseBounds || collapseBounds.x + collapseBounds.width > inspectorTitle.x) {
    throw new Error('the collapse control should sit immediately to the left of the Work status title');
  }
  await statusCollapse.click();
  await workStatus.waitFor({ state: 'hidden' });
  await page.getByTestId('inspector-reveal').click();
  await workStatus.waitFor();

  await page.setViewportSize({ width: 1440, height: 900 });
  await setLayout('single');
  const { lastTerminal, previousActiveId } = await page.evaluate(() => {
    const app = globalThis.ng.getComponent(document.querySelector('app-root'));
    const initialTerminal = app.state.activeTerminal();
    for (let index = 1; index <= 7; index++) {
      app.state.createTerminal({ agentType: 'codex', name: 'Agent session ' + index });
    }
    const last = app.state.activeTerminal();
    const modelTerminal = [initialTerminal, ...app.state.activeWorkspace().terminals]
      .find(terminal => terminal && ['claude', 'codex'].includes(terminal.agentType) && !terminal.accountLogin);
    app.state.selectTerminal(modelTerminal.id);
    return { lastTerminal: last.name, previousActiveId: app.workbenchTabId('terminal', modelTerminal.id) };
  });
  await page.getByTestId('tab-overflow-toggle').waitFor();
  const activeTab = terminalTabs.and(page.locator('[aria-selected="true"]'));
  await page.locator(`[id="${previousActiveId}"][aria-selected="true"]`).waitFor();
  const strip = page.locator('.terminal-tabs .tab-strip');
  const quickStrip = page.locator('.tab-strip.has-quick-tabs');
  const quickPositions = () => quickStrip.locator('.terminal-tab-slot:visible').evaluateAll(slots =>
    slots.map(slot => {
      const { left, width } = slot.getBoundingClientRect();
      return { id: slot.querySelector('.tab').id, left, width, pinned: slot.classList.contains('is-pinned') };
    }),
  );
  const settleTabRow = () => page.evaluate(() =>
    new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  // Prior scenarios can leave both sidebars and several tools open on the 1440px viewport.
  await settleTabRow();
  const tabRoom = await strip.evaluate(element => {
    const gap = parseFloat(getComputedStyle(element).columnGap) || 0;
    return element.clientWidth - Array.from(element.querySelectorAll('.workspace-tool-tab'))
      .reduce((sum, tool) => sum + tool.offsetWidth + gap, 0);
  });
  const wideViewport = { width: tabRoom >= 650 ? 1440 : 1900, height: 900 };
  await page.setViewportSize(wideViewport);
  await quickStrip.waitFor();
  await settleTabRow();
  const positions = await quickPositions();
  const ordinary = positions.filter(slot => !slot.pinned);
  if (ordinary.length < 2 || ordinary.some(slot => Math.abs(slot.width - ordinary[0].width) > 2)) {
    throw new Error('wide workspaces should show multiple equal-width terminal tabs: ' + JSON.stringify(positions));
  }
  const actions = quickStrip.locator(':scope > .tab-active-stage-right');
  const modelButton = actions.getByTestId('terminal-model-switch');
  await modelButton.waitFor();
  await actions.getByTestId('terminal-session-menu').waitFor();
  const identity = actions.locator('.quick-terminal-identity');
  const assertQuickIdentity = async () => {
    await identity.locator('.quick-terminal-name').waitFor();
    await identity.locator('app-icon svg').waitFor();
    const check = await identity.evaluate(element => {
      const active = element.closest('.tab-strip').querySelector('.terminal-tab-slot.is-active');
      const expectedName = active.querySelector('.tab-caption').textContent.trim();
      const tabGraphic = active.querySelector('.tab-agent-mark svg');
      const graphic = element.querySelector('app-icon svg');
      const bounds = element.getBoundingClientRect();
      const blocked = Array.from(element.parentElement.querySelectorAll('button')).find(button => {
        const box = button.getBoundingClientRect();
        if (!box.width || !box.height) return false;
        const overlaps = box.left < bounds.right - 1 && box.right > bounds.left + 1;
        return overlaps || !button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      });
      return {
        expectedName,
        name: element.querySelector('.quick-terminal-name').textContent.trim(),
        title: element.title,
        sameGraphic: Boolean(graphic.childElementCount && graphic.innerHTML === tabGraphic?.innerHTML),
        blocked: blocked?.getAttribute('data-testid') ?? (blocked ? blocked.title || 'button' : null),
      };
    });
    if (!check.expectedName || check.name !== check.expectedName || check.title !== check.expectedName ||
        !check.sameGraphic || check.blocked) {
      throw new Error('quick terminal identity or controls do not match the active tab: ' + JSON.stringify(check));
    }
  };
  await assertQuickIdentity();
  const themeColors = await actions.evaluate(async group => {
    const appearance = globalThis.ng.getComponent(document.querySelector('app-root')).appearance;
    const saved = appearance.value();
    const mark = group.querySelector('.quick-terminal-identity .tab-agent-mark');
    const colorsFor = async theme => {
      appearance.setTheme(theme);
      await Promise.all(mark.getAnimations().map(animation => animation.finished));
      return { icon: getComputedStyle(mark).color, background: getComputedStyle(group).background };
    };
    try {
      appearance.setUseWorkspaceAccent(false);
      return [await colorsFor('tide'), await colorsFor('amber')];
    } finally {
      appearance.setTheme(saved.theme);
      appearance.setUseWorkspaceAccent(saved.useWorkspaceAccent);
    }
  });
  if (themeColors[0].icon === themeColors[1].icon || themeColors[0].background === themeColors[1].background) {
    throw new Error('quick terminal icon and action group should follow the selected theme: ' + JSON.stringify(themeColors));
  }
  const neighbor = ordinary.find(slot => slot.id !== previousActiveId);
  await page.locator(`[id="${neighbor.id}"]`).click();
  await page.locator(`[id="${neighbor.id}"][aria-selected="true"]`).waitFor();
  await settleTabRow();
  await assertQuickIdentity();
  const afterClick = await quickPositions();
  if (afterClick.length !== positions.length || afterClick.some((slot, index) =>
    slot.id !== positions[index].id || Math.abs(slot.left - positions[index].left) > 2)) {
    throw new Error('selecting a visible neighbor moved or replaced quick tabs: ' +
      JSON.stringify({ before: positions, after: afterClick }));
  }
  await page.setViewportSize({ width: 390, height: 800 });
  await quickStrip.waitFor({ state: 'hidden' });
  await strip.locator('.terminal-tab-slot.is-active .tab-active-stage-right').waitFor();
  if (await strip.locator('.quick-terminal-identity:visible').count()) {
    throw new Error('compact terminal controls should not repeat the active tab identity');
  }
  if (await strip.locator('.terminal-tab-slot:not(.is-active):not(.is-pinned):visible').count() ||
      (await activeTab.getAttribute('id')) !== neighbor.id) {
    throw new Error('narrowing the window must keep the chosen terminal and fold its unpinned neighbors');
  }
  await page.setViewportSize(wideViewport);
  // Shrinking to phone width collapses both sidebars. Restore the same available strip width.
  await page.evaluate(() => {
    const app = globalThis.ng.getComponent(document.querySelector('app-root'));
    app.workspaceSidebarOpen.set(true);
    app.inspectorOpen.set(true);
  });
  await quickStrip.waitFor();
  await settleTabRow();
  await assertQuickIdentity();
  if ((await activeTab.getAttribute('id')) !== neighbor.id || (await quickPositions()).length !== positions.length) {
    throw new Error('widening the window should restore the tab capacity and keep the chosen session');
  }
  await page.locator(`[id="${previousActiveId}"]`).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await settleTabRow();
  const switcher = page.getByTestId('tab-overflow-toggle');
  const stage = page.locator('.recents-stage');
  const tabSearch = page.getByRole('searchbox', { name: '查找标签页' });
  const deck = page.locator('.recents-deck');
  const rows = deck.locator('.recents-row');
  const rowByName = (name) => rows.filter({ has: page.locator('.recents-row-label', { hasText: name }) });
  const readTerminalOrder = () => deck.locator('[data-recents-terminal] .recents-row-label').allTextContents();

  const agentIcon = page.locator('#workspace-sidebar').getByRole('button', { name: lastTerminal });
  await agentIcon.hover();
  const agentTitle = page.locator('.workspace-agent-title');
  await agentTitle.getByText(lastTerminal, { exact: true }).waitFor({ timeout: 600 });

  await activeTab.focus();
  await switcher.hover();
  await stage.waitFor({ timeout: 800 });
  const anchor = await switcher.boundingBox();
  const menu = await stage.boundingBox();
  if (Math.abs(anchor.x + anchor.width - menu.x - menu.width) > 2 ||
      menu.y < anchor.y + anchor.height || menu.y - anchor.y - anchor.height > 14) {
    throw new Error('the switcher should open right-aligned just below its trigger');
  }
  if (!(await activeTab.evaluate((tab) => tab === document.activeElement))) {
    throw new Error('opening the switcher by hovering should leave keyboard focus where it was');
  }
  await rowByName(lastTerminal).hover();
  await page.mouse.move(5, 5);
  await stage.waitFor({ state: 'hidden' });

  await activePane.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press('Control+Shift+Space');
  await rowByName(lastTerminal).waitFor();
  await page.waitForFunction(() => document.activeElement?.matches('.recents-search input'));
  const originalOrder = await readTerminalOrder();
  const layout = await deck.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const cards = [...element.querySelectorAll('.recents-row')].map((row) => row.getBoundingClientRect());
    return {
      stacked: cards.every(({ left, top }, index) => index === 0 ||
        (Math.abs(left - cards[0].left) < 1 && top >= cards[index - 1].bottom - 1)),
      fullyVisible: cards.filter(({ top, bottom }) => top >= bounds.top - 1 && bottom <= bounds.bottom + 1).length,
    };
  });
  if (originalOrder.length < 9 || !layout.stacked || layout.fullyVisible < originalOrder.length) {
    throw new Error('desktop switcher should show all terminal rows vertically when they fit: ' +
      JSON.stringify({ ...layout, terminalCount: originalOrder.length }));
  }

  const longPath = 'src-tauri/target/windows-local/release/bundle/nsis/Termexo_0.21.5_x64-setup.exe';
  const output = 'Installer path: ' + longPath;
  await page.evaluate(async ({ name, output }) => {
    const panel = [...document.querySelectorAll('app-terminal-panel')]
      .map((element) => globalThis.ng.getComponent(element))
      .find((item) => item?.session()?.name === name);
    panel.terminal.resize(110, 28);
    await new Promise((resolve) => panel.terminal.write(`\x1b[2J\x1b[H${output}`, resolve));
  }, { name: lastTerminal, output });
  await rowByName(lastTerminal).hover();
  const panePreview = activePane.locator('app-terminal-card-preview');
  const previewLine = panePreview.locator('.preview-page .preview-line').filter({ hasText: longPath }).first();
  const outgoingCard = panePreview.locator('.preview-card');
  await outgoingCard.waitFor({ timeout: 1200 });
  const drawAnimations = await panePreview.evaluate((preview) =>
    preview.getAnimations({ subtree: true }).filter((animation) => animation instanceof CSSAnimation)
      .map((animation) => animation.animationName),
  );
  if (!['preview-card-draw', 'preview-card-deal'].every((name) =>
    drawAnimations.some((animationName) => animationName.endsWith(name)))) {
    throw new Error('the preview should draw the previous card away while dealing the next one');
  }
  await previewLine.waitFor();
  if (await stage.locator('app-terminal-card-preview').count()) {
    throw new Error('the terminal preview should live in the active pane');
  }
  if (!(await previewLine.evaluate((line) => line.scrollWidth <= line.clientWidth + 1))) {
    throw new Error('the live preview should wrap long terminal paths within the preview pane');
  }
  if ((await activeTab.getAttribute('id')) !== previousActiveId) {
    throw new Error('hovering a terminal row should only change the preview');
  }
  const otherRow = deck.locator('[data-recents-terminal]')
    .filter({ has: page.locator('.recents-row-select:not([aria-current="true"])') })
    .and(rows.filter({ hasNot: page.getByText(lastTerminal, { exact: true }) }))
    .first();
  const otherId = await otherRow.getAttribute('data-recents-terminal');
  await otherRow.hover();
  await panePreview.locator(`[data-preview-terminal="${otherId}"]`).waitFor();
  await outgoingCard.waitFor({ state: 'hidden' });
  await page.mouse.move(5, 5);
  await panePreview.waitFor({ state: 'hidden' });
  if ((await activeTab.getAttribute('id')) !== previousActiveId) {
    throw new Error('leaving the list should restore the original terminal without switching');
  }

  const firstRow = rows.filter({ has: page.locator('.recents-grip') }).first();
  const draggedRow = rowByName(lastTerminal);
  const start = await draggedRow.boundingBox();
  const grip = await draggedRow.locator('.recents-grip').boundingBox();
  const first = await firstRow.boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(first.x + first.width / 2, first.y + 4, { steps: 8 });
  await deck.locator('.recents-drop-line[style*="--recents-gap: 0"]').waitFor();
  const lifted = await draggedRow.boundingBox();
  if (lifted.y >= start.y - 20) {
    throw new Error('the dragged row should follow the pointer');
  }
  await page.mouse.up();
  await firstRow.getByText(lastTerminal, { exact: true }).waitFor();

  const movedRow = rowByName(lastTerminal);
  const movedRowControl = movedRow.locator('.recents-row-select');
  await movedRowControl.focus();
  await movedRowControl.press('Control+ArrowDown');
  await deck.locator('[data-recents-terminal]').nth(1).getByText(lastTerminal, { exact: true }).waitFor();
  await movedRowControl.press('Control+ArrowUp');
  await firstRow.getByText(lastTerminal, { exact: true }).waitFor();
  await movedRowControl.press('Alt+p');
  await movedRow.locator('.recents-pin[aria-pressed="true"]').waitFor();
  const pinnedTab = page.locator('.terminal-tab-slot.is-pinned:visible > .tab').filter({ hasText: lastTerminal });
  await pinnedTab.waitFor();
  if ((await activeTab.getAttribute('id')) !== previousActiveId) {
    throw new Error('dragging or pinning a row unexpectedly selected the terminal');
  }

  await page.setViewportSize({ width: 390, height: 460 });
  const mobileScrollable = await deck.evaluate((element) =>
    element.scrollHeight > element.clientHeight && element.scrollWidth <= element.clientWidth + 1,
  );
  if (!mobileScrollable) throw new Error('phone switcher should keep extra tabs reachable by vertical scrolling');

  await tabSearch.fill('no matching terminal');
  await deck.locator('.recents-empty').waitFor();
  await page.getByRole('button', { name: '清除搜索' }).click();
  await rowByName(lastTerminal).waitFor();
  if (!(await tabSearch.evaluate((input) => document.activeElement === input))) {
    throw new Error('clearing the tab search should return focus to the input');
  }
  await tabSearch.fill(lastTerminal);
  await panePreview.getByText(lastTerminal, { exact: true }).waitFor();
  await tabSearch.press('Enter');
  await activeTab.filter({ hasText: lastTerminal }).waitFor();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload({ waitUntil: 'networkidle' });
  await switcher.click();
  await rowByName(lastTerminal).waitFor();
  if ((await readTerminalOrder())[0] !== lastTerminal) {
    throw new Error('the workspace did not retain its dragged order after reload');
  }
  await rowByName(lastTerminal).locator('.recents-pin[aria-pressed="true"]').waitFor();
  await rows.filter({ has: page.locator('.recents-row-select[aria-current="true"]') }).waitFor();
  await tabSearch.fill(originalOrder[0]);
  await tabSearch.press('Enter');
  await activeTab.filter({ hasText: originalOrder[0] }).waitFor();
  await pinnedTab.waitFor();
  await switcher.click();
  await rowByName(lastTerminal).locator('.recents-pin').click();
  await rowByName(lastTerminal).locator('.recents-pin[aria-pressed="false"]').waitFor();
  await pinnedTab.waitFor({ state: 'hidden' });
  await tabSearch.press('Escape');
  await setLayout('grid');
  await switcher.focus();
  await switcher.press('ArrowDown');
  await rowByName(lastTerminal).waitFor();
  if ((await readTerminalOrder()).length !== originalOrder.length) {
    throw new Error('the split-pane switcher should include both visible and hidden terminals');
  }
  await tabSearch.press('Escape');
  await page.waitForFunction(() => document.activeElement?.matches('.tab-overflow-trigger'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await switcher.click();
  const recentsDialog = page.getByRole('dialog', { name: '终端标签' });
  await recentsDialog.waitFor();
  if (await recentsDialog.evaluate((dialog) => getComputedStyle(dialog).animationName !== 'none')) {
    throw new Error('the switcher must respect reduced-motion preferences');
  }
  await rowByName(lastTerminal).hover();
  await panePreview.getByText(lastTerminal, { exact: true }).waitFor();
  if (await outgoingCard.count() || await page.locator('app-terminal-card-preview:visible').count() !== 1) {
    throw new Error('split-pane preview should affect only the active pane and skip the draw in reduced-motion mode');
  }
  const confirmedId = await rowByName(lastTerminal).getAttribute('data-recents-terminal');
  await rowByName(lastTerminal).locator('.recents-row-select').click();
  await recentsDialog.waitFor({ state: 'hidden' });
  await page.locator(`[id="terminal-pane-${confirmedId}"] .terminal-panel.active`).waitFor();
  await panePreview.waitFor({ state: 'hidden' });

  // Splitting removes the tab strip, but must keep its actions next to the layout controls.
  const switcherBox = await switcher.boundingBox();
  const filesBox = await page.getByTestId('project-files-toggle').boundingBox();
  const newBtnBox = await page.getByTestId('new-terminal-menu').boundingBox();
  const layoutBox = await page.locator('.terminal-tabs app-terminal-toolbar').boundingBox();
  if (
    !switcherBox || !filesBox || !newBtnBox || !layoutBox ||
    switcherBox.x + switcherBox.width > filesBox.x + 1 ||
    filesBox.x + filesBox.width > newBtnBox.x + 1 ||
    Math.abs(layoutBox.x - newBtnBox.x - newBtnBox.width) > 12 ||
    await page.locator('.terminal-tabs app-dock-tabs').count()
  ) {
    throw new Error('split views should keep the switcher, files and New grouped beside layout controls');
  }
  await switcher.click();
  await page.locator('.recents-stage.is-stack-mode').waitFor();
  await page.getByTestId('tab-switcher-style-toggle').click();
  await page.locator('.recents-stage.is-split-mode').waitFor();
  const splitNonOverlap = await page.locator('.recents-stage.is-split-mode').evaluate((root) => {
    const preview = root.querySelector('.recents-preview-card')?.getBoundingClientRect();
    const rail = root.querySelector('.recents-rail')?.getBoundingClientRect();
    return Boolean(preview && rail && preview.right <= rail.left + 1);
  });
  if (!splitNonOverlap) {
    throw new Error('optional split preview mode should place the live preview cleanly beside the tab rail');
  }

  // The browser can raise the keyboard without resizing the layout viewport. A scrollable
  // list still strands its last row if the workbench clips the bottom of the scrollport.
  await page.setViewportSize({ width: 390, height: 780 });
  const checkLastRow = async (mode) => {
    const result = await deck.evaluate((list) => {
      const panel = list.closest('.recents-rail, .recents-dialog');
      const row = list.querySelector('.recents-row:last-child');
      const button = row.querySelector('.recents-row-select');
      const root = document.documentElement.style;
      const property = '--visual-viewport-height';
      const originalHeight = root.getPropertyValue(property);
      try {
        for (const height of [320, 180]) {
          root.setProperty(property, `${height}px`);
          for (const scroller of [list, panel]) scroller.scrollTop = scroller.scrollHeight;
          const bounds = panel.getBoundingClientRect();
          const item = row.getBoundingClientRect();
          const hit = button.getBoundingClientRect();
          if (bounds.bottom > height + 1 || item.top < Math.max(bounds.top, list.getBoundingClientRect().top) - 1 ||
              item.bottom > bounds.bottom + 1 ||
              !button.contains(document.elementFromPoint(hit.x + hit.width / 2, hit.y + hit.height / 2))) {
            return height;
          }
        }
      } finally {
        root.setProperty(property, originalHeight);
      }
    });
    if (result) {
      throw new Error(`${mode} switcher stranded its last row at ${result}px visible height`);
    }
  };
  await checkLastRow('split');
  await page.getByTestId('tab-switcher-style-toggle').click();
  await page.locator('.recents-stage.is-stack-mode').waitFor();
  await page.locator('.recents-stage.is-split-mode').waitFor({ state: 'hidden' });
  await checkLastRow('stack');
  await page.keyboard.press('Escape');
  await recentsDialog.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1440, height: 900 });

  await setLayout('single');
  const handoffSource = await page.evaluate(() => {
    const app = globalThis.ng.getComponent(document.querySelector('app-root'));
    app.appearance.setSize(16);
    app.workspaceSidebarWidth.set(345);
    app.inspectorWidth.set(360);
    app.openWorkspaceTool('common-actions');
    app.openWorkspaceTool('sessions');
    app.agents.setInstallation({ agentType: 'codex', installed: true, healthy: true });
    const terminal = app.state.createTerminal({
      agentType: 'antigravity',
      name: '排查持续更新中的应用代理和 npm 镜像行为',
      model: 'Antigravity 默认模型 · Workspace profile with a long name',
      workingDirectory: 'D:/dev/termexo-handoff-worktree',
    });
    app.selectTerminal(terminal.id);
    return { id: terminal.id, name: terminal.name, path: terminal.workingDirectory };
  });
  for (const width of [1782, 1510, 1150, 680, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const geometry = await page.locator('.terminal-tabs').evaluate((header) => {
      const tab = header.querySelector('.terminal-tab-slot.is-active');
      const trigger = header.querySelector('.tab-overflow-trigger');
      const strip = tab.closest('.tab-strip');
      const quick = strip.classList.contains('has-quick-tabs');
      const actions = quick
        ? strip.querySelector(':scope > .tab-active-stage-right')
        : tab.querySelector('.tab-active-stage-right');
      if (!actions) throw new Error('active terminal controls are missing');
      const menu = actions.querySelector('.tab-actions');
      const isReachable = (button) => {
        const rect = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      };
      return {
        quick,
        tabsRight: Math.max(...Array.from(strip.querySelectorAll('.tab-slot'), slot => slot.getBoundingClientRect().right)),
        tabRight: tab.getBoundingClientRect().right,
        captionRight: tab.querySelector('.tab-caption').getBoundingClientRect().right,
        actionsLeft: actions.getBoundingClientRect().left,
        actionsRight: actions.getBoundingClientRect().right,
        switcherLeft: trigger.getBoundingClientRect().left,
        menuReachable: isReachable(menu),
        switcherReachable: isReachable(trigger),
      };
    });
    const controlsOverlap = geometry.quick
      ? geometry.tabsRight > geometry.actionsLeft + 1
      : geometry.captionRight > geometry.actionsLeft + 1 || geometry.actionsRight > geometry.tabRight + 1;
    if (controlsOverlap || Math.max(geometry.tabRight, geometry.actionsRight) > geometry.switcherLeft + 1 ||
        !geometry.menuReachable || !geometry.switcherReachable) {
      throw new Error(`terminal actions overlap or block the switcher at ${width}px: ${JSON.stringify(geometry)}`);
    }
  }
  await terminalMenu.click();
  const actionsMenu = page.locator('#terminal-session-actions');
  await actionsMenu.getByRole('menuitem', { name: '关闭终端' }).waitFor();
  await actionsMenu.getByRole('menuitem', { name: '交接给其他 Agent' }).click();
  const handoff = page.getByRole('dialog', { name: '恢复会话配置' });
  await handoff.getByText(handoffSource.name, { exact: true }).waitFor();
  await handoff.getByText('当前终端交接', { exact: true }).waitFor();
  await handoff.getByRole('radio', { name: 'Codex CLI' }).click();
  await handoff.getByRole('button', { name: '使用 Codex CLI 接手会话' }).click();
  await handoff.waitFor({ state: 'hidden' });
  const activeHandoff = await page.evaluate((sourceId) => {
    const app = globalThis.ng.getComponent(document.querySelector('app-root'));
    const active = app.state.activeTerminal();
    return {
      agent: active?.agentType,
      path: active?.workingDirectory,
      sourceOpen: app.state.activeWorkspace()?.terminals.some(terminal => terminal.id === sourceId),
    };
  }, handoffSource.id);
  if (!activeHandoff.sourceOpen || activeHandoff.agent !== 'codex' || activeHandoff.path !== handoffSource.path) {
    throw new Error(`Codex must start in the source worktree while leaving the source open: ${JSON.stringify(activeHandoff)}`);
  }

  if (errors.length > 0) {
    throw new Error(`browser errors:\n${errors.join('\n')}`);
  }

  console.log(JSON.stringify(results));
} finally {
  await browser.close();
}
