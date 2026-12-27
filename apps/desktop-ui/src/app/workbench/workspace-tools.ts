// Stable IDs are persisted in the dock and in saved scenes. Translate only at display time.
export const WORKSPACE_TOOLS = ['common-actions', 'tasks', 'git', 'sessions'] as const;
export type WorkspaceTool = (typeof WORKSPACE_TOOLS)[number];

export const WORKSPACE_TOOL_TABS = {
  'common-actions': { label: 'commonActions.title', icon: 'command' },
  tasks: { label: 'workspace.viewTasks', icon: 'layout' },
  git: { label: 'git.button', icon: 'git-branch' },
  sessions: { label: 'terminal.sessionCenter', icon: 'history' },
} satisfies Record<WorkspaceTool, { label: string; icon: string }>;
