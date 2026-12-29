import { computed, effect, inject, untracked, type Signal } from '@angular/core';
import { ProjectPreviewService, type ProjectPreviewSession } from '../core/services/project-preview.service';
import { WorkbenchPreferencesService } from '../core/services/workbench-preferences.service';

/** A panel stays mounted in hidden workspaces and behind other dock tabs. Only the
 * foreground panel owns the timer, window listeners and the right to apply a read. */
export function installPreviewRefresh(
  session: Signal<ProjectPreviewSession | null>,
  inWorkspace: Signal<boolean>,
  focused: Signal<boolean>,
): void {
  const service = inject(ProjectPreviewService);
  const settings = inject(WorkbenchPreferencesService).settings;
  const active = computed(() => inWorkspace() && focused());
  const visible = () => active() && !document.hidden;
  const refresh = () => {
    const tab = session();
    if (tab && visible()) void tab.refreshFile(() => session() === tab && visible());
  };

  let last: { tab: ProjectPreviewSession; here: boolean; active: boolean; directory: string; token: number } | null = null;
  effect(() => {
    const tab = session();
    if (!tab) return;
    const here = inWorkspace();
    const directory = tab.directory()?.path ?? '';
    const token = service.activation();
    const current = { tab, here, active: active(), directory, token };
    const previous = last;
    last = current;
    if (!current.active || previous?.tab !== tab) return;
    const entered = !previous.here || (!!directory && directory !== previous.directory);
    const selected = !previous.active || (token !== previous.token && service.activeTabId() === tab.id);
    // Selecting the already-active tab is an explicit refresh gesture too.
    untracked(() => {
      if (entered ? settings().refreshOnWorkspace : selected && settings().refreshOnFocus) refresh();
    });
  });

  const enabled = computed(() => {
    const tab = session();
    return active() && !!tab?.file() && !tab.editor.editing() && !tab.editor.saving();
  });
  effect(onCleanup => {
    if (!enabled()) return;
    const { refreshSeconds, refreshOnFocus } = settings();
    if (!refreshSeconds && !refreshOnFocus) return;
    let timer: number | undefined;
    const schedule = () => {
      window.clearInterval(timer);
      if (refreshSeconds && visible()) timer = window.setInterval(refresh, refreshSeconds * 1000);
    };
    const resume = () => {
      schedule();
      if (refreshOnFocus) refresh();
    };
    schedule();
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    onCleanup(() => {
      window.clearInterval(timer);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
    });
  });
}
