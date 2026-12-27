import { createId } from '../core/models/identifiers';
import type { Workspace, TerminalSession } from '../core/models/workspace.models';
import type { ProjectPreviewSession } from '../core/services/project-preview.service';
import type { DockLayout, DockNode } from '../workbench/dock-layout';
import { WORKSPACE_TOOLS } from '../workbench/workspace-tools';
import { cleanExcerpt, projectPathKey } from './project-memory';

export const SCENE_TOOLS = WORKSPACE_TOOLS;
export type SceneTool = (typeof SCENE_TOOLS)[number];
type SceneTab =
  | {
      key: string;
      kind: 'terminal';
      id: string;
      agent: string;
      name: string;
      session?: string;
      revision: number;
    }
  | { key: string; kind: 'tool'; tool: SceneTool }
  | { key: string; kind: 'file'; path: string; line: number; column: number };

export interface WorkScene {
  id: string;
  name: string;
  note: string;
  at: number;
  branch: string;
  layout: DockLayout;
  zoom: boolean;
  tabs: SceneTab[];
}
export interface RestoreReport {
  restored: number;
  skipped: number;
}

function dockKeys(layout: DockLayout, keys: Map<string, string>): DockLayout {
  const map = (list: string[]) => list.flatMap((k) => (keys.has(k) ? [keys.get(k)!] : []));
  const node = (n: DockNode | null, depth = 0): DockNode | null => {
    if (!n || depth > 32 || typeof n !== 'object') return null;
    if ('tabs' in n && Array.isArray(n.tabs)) {
      const tabs = map(n.tabs);
      return tabs.length ? { tabs, active: keys.get(n.active) ?? tabs[0] } : null;
    }
    if (!('first' in n) || !['x', 'y'].includes(n.axis)) return null;
    const first = node(n.first, depth + 1),
      second = node(n.second, depth + 1);
    if (!first || !second) return first ?? second;
    return { first, second, axis: n.axis, ratio: n.ratio };
  };
  return {
    root: node(layout.root),
    custom: layout.custom,
    columns: layout.columns,
    rows: layout.rows,
    mode: layout.mode,
    order: map(layout.order),
    pins: map(layout.pins),
    hidden: map(layout.hidden),
    focus: keys.get(layout.focus) ?? '',
  };
}

function validRelative(path: string) {
  return (
    path.length > 0 &&
    path.length <= 4096 &&
    !/^[\\/~]|[:\x00-\x1f]/.test(path) &&
    !path.split(/[\\/]/).some((p) => !p || p === '..' || p === '.')
  );
}

export function scenePath(path: string, root: string): string | undefined {
  const absolute = path.replaceAll('\\', '/');
  const prefix = root.replaceAll('\\', '/').replace(/\/+$/, '') + '/';
  const relative = absolute.slice(prefix.length);
  if (
    projectPathKey(absolute.slice(0, prefix.length)) !== projectPathKey(prefix) ||
    absolute[prefix.length - 1] !== '/' ||
    !validRelative(relative)
  )
    return;
  return relative;
}

export function captureScene(
  workspace: Workspace,
  layout: DockLayout,
  previews: ProjectPreviewSession[],
  zoom: boolean,
  name: string,
  note: string,
): WorkScene {
  const keys = new Map<string, string>(),
    tabs: SceneTab[] = [];
  const terminals = new Map(workspace.terminals.map((t) => ['terminal-tab-' + t.id, t]));
  const files = new Map(
    previews
      .filter((p) => p.workspaceId() === workspace.id)
      .map((p) => ['content-preview-tab-' + p.id, p]),
  );
  for (const original of layout.order) {
    const key = 'p' + tabs.length;
    const term = terminals.get(original);
    const tool = SCENE_TOOLS.find((t) => 'workspace-tool-tab-' + t === original);
    const preview = files.get(original),
      file = preview?.file();
    if (term && !term.accountLogin) {
      tabs.push({
        key,
        kind: 'terminal',
        id: term.id,
        agent: term.agentType,
        name: cleanExcerpt(term.name).slice(0, 120),
        session: term.nativeSessionId,
        revision: term.runtimeRevision ?? 0,
      });
    } else if (tool) {
      tabs.push({ key, kind: 'tool', tool });
    } else if (preview && file && !file.outsideProject && !preview.url()) {
      const path = scenePath(file.path, workspace.projectPath);
      if (!path) continue;
      tabs.push({
        key,
        kind: 'file',
        path,
        line: preview.location().line,
        column: preview.location().column,
      });
    } else continue;
    keys.set(original, key);
  }
  if (!tabs.length || tabs.length > 240) throw new Error('project.noScene');
  return {
    id: createId(),
    name: cleanExcerpt(name).slice(0, 90),
    note: cleanExcerpt(note).slice(0, 500),
    branch: cleanExcerpt(workspace.activeBranch).slice(0, 120),
    at: Date.now(),
    tabs,
    layout: dockKeys(layout, keys),
    zoom,
  };
}

export function isScene(raw: unknown): raw is WorkScene {
  const s = raw as WorkScene;
  return (
    typeof s?.id === 'string' &&
    !!s.id &&
    typeof s.name === 'string' &&
    typeof s.note === 'string' &&
    typeof s.branch === 'string' &&
    Number.isFinite(s.at) &&
    Array.isArray(s.tabs) &&
    s.tabs.length <= 240 &&
    new Set(s.tabs.map((t) => t?.key)).size === s.tabs.length &&
    s.tabs.every(
      (t) =>
        typeof t?.key === 'string' &&
        (t.kind === 'terminal'
          ? typeof t.id === 'string' &&
            typeof t.agent === 'string' &&
            typeof t.name === 'string' &&
            Number.isInteger(t.revision)
          : t.kind === 'file'
            ? typeof t.path === 'string' &&
              validRelative(t.path) &&
              Number.isSafeInteger(t.line) &&
              t.line > 0 &&
              Number.isSafeInteger(t.column) &&
              t.column > 0
            : t.kind === 'tool' && SCENE_TOOLS.includes(t.tool)),
    ) &&
    Array.isArray(s.layout?.order) &&
    Array.isArray(s.layout?.pins) &&
    Array.isArray(s.layout?.hidden)
  );
}

export function sceneTerminal(
  tab: Extract<SceneTab, { kind: 'terminal' }>,
  terminals: TerminalSession[],
) {
  return terminals.find(
    (t) =>
      t.id === tab.id &&
      t.agentType === tab.agent &&
      !t.accountLogin &&
      (tab.session ? tab.session === t.nativeSessionId : (t.runtimeRevision ?? 0) === tab.revision),
  );
}

export function remapScene(scene: WorkScene, keys: Map<string, string>): DockLayout {
  const layout = dockKeys(scene.layout, keys);
  // Existing unrecorded tabs stay open. Keep focus on a surviving pane when the original is gone.
  if (!layout.focus) layout.focus = layout.order.find((k) => !layout.hidden.includes(k)) ?? '';
  return layout;
}
