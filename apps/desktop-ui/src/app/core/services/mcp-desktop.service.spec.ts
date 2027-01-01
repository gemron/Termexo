import { CommonActionsService } from './common-actions.service';
import { ProjectPreviewService } from './project-preview.service';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModelProfile, NetworkProfile } from '../models/agent.models';
import type { Workspace } from '../models/workspace.models';
import { AgentService } from './agent.service';
import { AppStateService } from './app-state.service';
import {
  MCP_DESKTOP_BRIDGE,
  McpDesktopService,
  terminalPlainText,
  type McpDesktopActions,
} from './mcp-desktop.service';
import { TerminalGatewayService } from './terminal-gateway.service';
import { TodoService } from './todo.service';
import { WorkspaceRepository } from './workspace.repository';

const bridge = {
  invoke: vi.fn(),
  handler: undefined as ((event: { payload: unknown }) => void) | undefined,
};

describe('McpDesktopService', () => {
  let service: McpDesktopService;
  let state: AppStateService;
  let todos: TodoService;
  let actions: McpDesktopActions;
  let profile: ModelProfile;
  let network: NetworkProfile;
  const repository = {
    list: vi.fn(),
    save: vi.fn().mockResolvedValue(undefined),
    saveAll: vi.fn().mockResolvedValue(undefined),
    flush: vi.fn().mockResolvedValue(undefined),
    watchChanges: vi.fn().mockResolvedValue(() => undefined),
  };
  const gateway = {
    liveTerminals: vi.fn().mockResolvedValue(new Map()),
    start: vi.fn().mockResolvedValue({ attached: false, cols: 120, rows: 30 }),
    write: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  };
  const workspace = (id: string): Workspace => ({
    id,
    name: id,
    projectPath: 'D:/project',
    projectType: 'Local project',
    activeBranch: 'main',
    favorite: false,
    lastOpenedAt: 1,
    layout: 'single',
    terminals: [],
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    repository.list.mockResolvedValue([workspace('w1'), workspace('w2')]);
    bridge.invoke.mockResolvedValue(undefined);
    profile = {
      id: 'model',
      name: 'Model',
      provider: 'OpenAI',
      isDefault: true,
      hasCredential: true,
      credentialTarget: 'secret-location',
      claudeEnabled: false,
      claudeModel: '',
      codexEnabled: true,
      codexModel: 'example-model',
    };
    network = {
      id: 'network',
      name: 'Proxy',
      scope: 'global',
      enabled: true,
      isDefault: true,
      proxyUsername: 'user',
      credentialTarget: 'network-secret',
      hasCredential: true,
      npmStrictSsl: true,
    };
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MCP_DESKTOP_BRIDGE,
          useValue: {
            invoke: bridge.invoke,
            mode: () => 'desktop',
            listen: async (_name: string, handler: typeof bridge.handler) => {
              bridge.handler = handler;
              return () => undefined;
            },
          },
        },
        { provide: WorkspaceRepository, useValue: repository },
        { provide: TerminalGatewayService, useValue: gateway },
        {
          provide: AgentService,
          useValue: {
            modelProfiles: () => [profile],
            accountProfiles: () => [
              {
                id: 'acc-codex-1',
                name: 'Codex Pro',
                agentType: 'codex',
                configDir: 'C:/secret-home/codex',
                isDefault: true,
                isSystem: false,
                authenticated: true,
                diagnostic: '',
              },
            ],
            mcpProfiles: () => [
              {
                id: 'mcp-fleet',
                name: 'Termexo Fleet',
                configJson: '{"mcpServers":{"fleet":{"headers":{"Authorization":"Bearer secret"}}}}',
              },
            ],
            networkProfiles: () => [network],
            saveNetworkProfile: vi.fn(async (input) => Object.assign(network, input)),
            saveModelProfile: vi.fn(async (input) => Object.assign(profile, input)),
          },
        },
      ],
    });
    state = TestBed.inject(AppStateService);
    await state.initialize();
    todos = TestBed.inject(TodoService);
    await todos.initialize(state.workspaces());
    service = TestBed.inject(McpDesktopService);
    actions = {
      terminalCreated: vi.fn(),
      terminalClosed: vi.fn((id) => state.removeTerminal(id)),
      selectTaskWorkspace: vi.fn((id) => state.selectWorkspace(id)),
      taskLaunchBusy: () => false,
      executeTask: vi.fn(async (id) => {
        todos.beginExecution(id, { terminalId: 'agent' });
      }),
      stopTask: vi.fn(async (id) => {
        todos.stopExecution(id);
      }),
      resumeTask: vi.fn(),
      getPreferences: () => ({
        language: 'en',
        terminalFontSize: 13,
        terminalFontName: 'Consolas',
        inspectorOpen: true,
        workspaceSidebarOpen: true,
      }),
      updatePreferences: vi.fn(),
    };
    await service.start(actions);
  });















  async function createTask() {
    return (await service.execute('task_create', {
      workspaceId: 'w2',
      projectId: todos.projectsFor('w2')[0].id,
      title: 'Build',
      agentType: 'codex',
    })) as { id: string };
  }

  it('lets AI add common actions directly at any time while keeping recognition review gated by requestId', async () => {
    const common = TestBed.inject(CommonActionsService);
    expect(await service.execute('common_action_list', { workspaceId: 'w1' })).toMatchObject({ projectPath: 'D:/project' });

    // Direct creation without entering recognition state (single-action ergonomic fields).
    const created = (await service.execute('common_action_create', {
      workspaceId: 'w1',
      name: 'Web',
      command: 'npm run dev',
      workingDirectory: './web',
      environmentJson: JSON.stringify({ NODE_ENV: 'development', PORT: '4300' }),
      category: 'develop',
      description: 'scripts.dev',
      pinned: true,
    })) as { added: { id: string; workingDirectory: string; environment?: Record<string, string>; pinned?: boolean }[]; skippedDuplicates: number; totalActions: number };
    expect(created.added).toHaveLength(1);
    expect(created.skippedDuplicates).toBe(0);
    expect(created.totalActions).toBe(1);
    expect(created.added[0]).toMatchObject({
      workingDirectory: 'D:/project/web',
      environment: { NODE_ENV: 'development', PORT: '4300' },
      pinned: true,
    });
    expect(state.workspaces()[0].commonActions).toHaveLength(1);
    expect(gateway.start).not.toHaveBeenCalled();

    // Direct batch creation via common_action_propose without requestId (no recognition needed).
    const directBatch = (await service.execute('common_action_propose', {
      workspaceId: 'w1',
      actionsJson: JSON.stringify([
        { name: 'Duplicate Web', command: 'npm run dev', workingDirectory: './web', environment: { NODE_ENV: 'development', PORT: '4300' } },
        { name: 'Unit Tests', command: 'npm test', category: 'test' },
      ]),
    })) as { added: { name: string }[]; skippedDuplicates: number; totalActions: number };
    expect(directBatch.added.map((item) => item.name)).toEqual(['Unit Tests']);
    expect(directBatch.skippedDuplicates).toBe(1);
    expect(directBatch.totalActions).toBe(2);
    expect(state.workspaces()[0].commonActions).toHaveLength(2);
    expect(gateway.start).not.toHaveBeenCalled();

    // Updating an existing saved action by actionId without recognition state.
    const updated = (await service.execute('common_action_update', {
      workspaceId: 'w1',
      actionId: created.added[0].id,
      name: 'Web Dev (Vite)',
      command: 'pnpm dev',
      workingDirectory: './apps/web',
      environmentJson: '{}',
      pinned: false,
    })) as { action: { id: string; name: string; command: string; workingDirectory: string; environment?: Record<string, string>; pinned?: boolean }; merged: boolean };
    expect(updated.merged).toBe(false);
    expect(updated.action).toMatchObject({
      id: created.added[0].id,
      name: 'Web Dev (Vite)',
      command: 'pnpm dev',
      workingDirectory: 'D:/project/apps/web',
    });
    expect(updated.action.environment).toBeUndefined();
    expect(updated.action.pinned).toBeUndefined();
    expect(gateway.start).not.toHaveBeenCalled();

    await expect(
      service.execute('common_action_update', { workspaceId: 'w1', actionId: created.added[0].id }),
    ).rejects.toThrow('at least one field');
    await expect(
      service.execute('common_action_update', { workspaceId: 'w1', actionId: 'missing', name: 'X' }),
    ).rejects.toThrow('不存在');
    await expect(
      service.execute('common_action_update', { workspaceId: 'w1', actionId: created.added[0].id, environmentJson: '{bad' }),
    ).rejects.toThrow('environmentJson');

    // Reject conflicting or malformed common_action_create inputs.
    await expect(
      service.execute('common_action_create', { workspaceId: 'w1', name: 'A', command: 'echo 1', actionsJson: '[]' }),
    ).rejects.toThrow('not both');
    await expect(
      service.execute('common_action_create', { workspaceId: 'w1', name: 'A', command: 'echo 1', environmentJson: '{bad' }),
    ).rejects.toThrow('environmentJson');
    await expect(service.execute('common_action_create', { workspaceId: 'w1' })).rejects.toThrow('name');

    // Explicit recognition sessions with requestId still stage suggestions for review and reject cancelled requests.
    const requestId = common.beginRecognition('w1');
    const proposal = (await service.execute('common_action_propose', {
      workspaceId: 'w1',
      requestId,
      actionsJson: JSON.stringify([
        {
          name: 'Build',
          command: 'npm run build',
          workingDirectory: './web',
          description: 'scripts.build',
        },
      ]),
    })) as { suggestions: { id: string; workingDirectory: string }[] };
    expect(proposal.suggestions).toHaveLength(1);
    expect(proposal.suggestions[0]).toMatchObject({ workingDirectory: 'D:/project/web' });
    expect(state.workspaces()[0].commonActions).toHaveLength(2);
    expect(gateway.start).not.toHaveBeenCalled();
    await expect(service.execute('common_action_confirm', { workspaceId: 'w1' })).rejects.toThrow(
      'Unknown MCP tool',
    );
    common.discard('w1');
    await expect(
      service.execute('common_action_propose', { workspaceId: 'w1', requestId, actionsJson: '[]' }),
    ).rejects.toThrow('取消');
  });

  it('opens a sandboxed web preview through the same workspace selection workflow without claiming embed success', async () => {
    const result = await service.execute('web_preview_open', {
      workspaceId: 'w2',
      url: 'http://localhost:3000',
    });
    expect(actions.selectTaskWorkspace).toHaveBeenCalledWith('w2');
    expect(TestBed.inject(ProjectPreviewService).url()).toBe('http://localhost:3000/');
    expect(result).toMatchObject({ opened: true, tabId: TestBed.inject(ProjectPreviewService).activeTabId(), note: expect.stringContaining('未验证') });
    expect(TestBed.inject(ProjectPreviewService).activation()).toBe(1);
    await expect(
      service.execute('web_preview_open', { workspaceId: 'w2', url: 'file:///D:/project' }),
    ).rejects.toThrow();
    expect(gateway.start).not.toHaveBeenCalled();
  });

  it('opens a source location in the shared preview tab without creating a terminal process', async () => {
    const preview = TestBed.inject(ProjectPreviewService);
    const open = vi.spyOn(preview, 'openFile').mockImplementationOnce(async (workspaceId, path) => {
      const tab = preview.createTab(workspaceId);
      tab.file.set({ path, content: 'const value = 1;', kind: 'text', mime: 'text/plain' });
      return tab;
    });
    const result = await service.execute('project_preview_open', {
      workspaceId: 'w2', path: 'src/main.ts', line: 12, column: 3,
    });
    expect(actions.selectTaskWorkspace).toHaveBeenCalledWith('w2');
    expect(open).toHaveBeenCalledWith('w2', 'src/main.ts', undefined, 12, 3, undefined);
    expect(result).toMatchObject({ opened: true, tabId: preview.activeTabId(), readOnly: true });
    expect(preview.activation()).toBe(1);
    expect(gateway.start).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('creates independent web preview tabs and updates only an explicitly requested tab', async () => {
    const first = await service.execute('web_preview_open', { workspaceId: 'w2', url: 'https://example.com' }) as { tabId: string };
    const second = await service.execute('web_preview_open', { workspaceId: 'w2', url: 'https://example.org' }) as { tabId: string };
    const preview = TestBed.inject(ProjectPreviewService);
    expect(first.tabId).not.toBe(second.tabId);
    expect(preview.tabs()).toHaveLength(2);
    const updated = await service.execute('web_preview_open', { workspaceId: 'w2', url: 'https://example.com/next', tabId: first.tabId }) as { tabId: string };
    expect(updated.tabId).toBe(first.tabId);
    expect(preview.tabs()).toHaveLength(2);
    expect(preview.tabs().find((tab) => tab.id === second.tabId)?.url()).toBe('https://example.org/');
    expect(gateway.start).not.toHaveBeenCalled();
  });

  it('uses the configured default model and persists new tasks', async () => {
    const created = await createTask();
    expect(todos.task(created.id)).toMatchObject({
      workspaceId: 'w2',
      profileId: 'model',
      modelName: 'example-model',
      stage: 'todo',
    });
    expect(JSON.parse(localStorage.getItem('termexo.todos.v1')!)['w2'].tasks[0].id).toBe(
      created.id,
    );
  });

  it('rejects an unknown project and unsupported agent profile', async () => {
    await expect(
      service.execute('task_create', {
        workspaceId: 'w2',
        projectId: 'missing',
        title: 'Build',
        agentType: 'codex',
      }),
    ).rejects.toThrow('project ID');
    await expect(
      service.execute('task_create', {
        workspaceId: 'w2',
        projectId: todos.projectsFor('w2')[0].id,
        title: 'Build',
        agentType: 'claude',
      }),
    ).rejects.toThrow('model profile');
    expect(todos.tasksFor('w2')).toHaveLength(0);
  });

  it('runs tasks through the desktop workflow and returns starting state', async () => {
    const task = await createTask();
    const result = await service.execute('task_execute', { taskId: task.id });
    expect(actions.executeTask).toHaveBeenCalledWith(task.id);
    expect(result).toMatchObject({
      stage: 'executing',
      executionState: 'starting',
      terminalId: 'agent',
    });
  });

  it('requires human review of uncertain sends, including for an MCP caller',async () => {
    const task = await createTask();
    todos.beginExecution(task.id, {terminalId:'one'});
    todos.markPromptUnconfirmed(task.id, 'one');
    await expect(service.execute('task_execute',{taskId:task.id})).rejects.toThrow('Check delivery');
    expect(actions.executeTask).not.toHaveBeenCalled();
  });

  it('returns launch failures as errors instead of successful task starts', async () => {
    const task = await createTask();
    actions.executeTask = vi.fn(async (id) => todos.setExecutionError(id, 'Missing CLI'));
    await expect(service.execute('task_execute', { taskId: task.id })).rejects.toThrow(
      'Missing CLI',
    );
  });

  it('detects a busy desktop that did not start the task', async () => {
    const task = await createTask();
    actions.executeTask = vi.fn().mockResolvedValue(undefined);
    await expect(service.execute('task_execute', { taskId: task.id })).rejects.toThrow(
      'did not start',
    );
  });

  it('requires an executing task to stop before editing or deletion', async () => {
    const task = await createTask();
    await service.execute('task_execute', { taskId: task.id });
    await expect(service.execute('task_delete', { taskId: task.id })).rejects.toThrow('Stop');
    await expect(
      service.execute('task_update', { taskId: task.id, title: 'Other' }),
    ).rejects.toThrow('Stop');
    await service.execute('task_stop', { taskId: task.id });
    await service.execute('task_update', { taskId: task.id, title: 'Changed' });
    expect(todos.task(task.id)?.title).toBe('Changed');
    await service.execute('task_delete', { taskId: task.id });
    expect(todos.task(task.id)).toBeNull();
  });

  it('preserves stopped runs on invalid edits and resets them after an agent change', async () => {
    const task = await createTask();
    await service.execute('task_execute', { taskId: task.id });
    await service.execute('task_stop', { taskId: task.id });
    const stopped = todos.task(task.id);
    await expect(
      service.execute('task_update', { taskId: task.id, agentType: 'claude' }),
    ).rejects.toThrow('model profile');
    await expect(
      service.execute('task_update', {
        taskId: task.id,
        agentType: 'opencode',
        projectId: 'missing',
      }),
    ).rejects.toThrow('project ID');
    expect(todos.task(task.id)).toEqual(stopped);
    const updated = await service.execute('task_update', {
      taskId: task.id,
      agentType: 'opencode',
    });
    expect(updated).toMatchObject({ stage: 'todo', executionState: 'idle', agentType: 'opencode' });
    expect(todos.task(task.id)?.terminalId).toBeUndefined();
  });

  it('enforces task completion and verification transitions', async () => {
    const task = await createTask();
    await expect(service.execute('task_verify', { taskId: task.id })).rejects.toThrow('completed');
    await service.execute('task_execute', { taskId: task.id });
    await expect(service.execute('task_complete', { taskId: task.id })).rejects.toThrow(
      'instructions',
    );
    todos.markPromptDelivered(task.id, 'agent');
    await service.execute('task_complete', { taskId: task.id });
    await service.execute('task_verify', { taskId: task.id, note: 'Build passes' });
    expect(todos.task(task.id)).toMatchObject({
      stage: 'verified',
      validations: [expect.objectContaining({ note: 'Build passes', outcome: 'passed' })],
    });
  });

  it('creates a running terminal in a background workspace and reveals it', async () => {
    const terminal = (await service.execute('terminal_create', {
      workspaceId: 'w2',
      name: 'AI shell',
    })) as { id: string };
    expect(gateway.start).toHaveBeenCalledWith(
      expect.objectContaining({ id: terminal.id, agentType: 'shell' }),
      120,
      30,
      'w2',
    );
    expect(actions.terminalCreated).toHaveBeenCalledWith('w2', terminal.id);
    await service.execute('terminal_write', {
      terminalId: terminal.id,
      data: 'echo hello',
      submit: true,
    });
    expect(gateway.write).toHaveBeenCalledWith(
      expect.objectContaining({ id: terminal.id }),
      'echo hello\r',
    );
    await service.execute('terminal_close', { terminalId: terminal.id });
    expect(state.workspaces().find((w) => w.id === 'w2')?.terminals).toHaveLength(0);
    expect(state.activeWorkspace()?.id).toBe('w1');
    expect(repository.flush).toHaveBeenCalled();
  });

  it('removes the terminal tab when its process cannot start', async () => {
    gateway.start.mockRejectedValueOnce(new Error('Directory missing'));
    await expect(service.execute('terminal_create', { workspaceId: 'w2' })).rejects.toThrow(
      'Directory missing',
    );
    expect(state.workspaces().find((w) => w.id === 'w2')?.terminals).toHaveLength(0);
    expect(actions.terminalCreated).not.toHaveBeenCalled();
  });

  it('bounds terminal snapshots and removes terminal escapes', async () => {
    const terminal = state.createTerminal({ agentType: 'shell' }, 'w1')!;
    bridge.invoke.mockResolvedValueOnce({
      data: '\x1b[31m你好 world\x1b[0m',
      sequence: 2,
      runtimeRevision: 0,
    });
    expect(
      await service.execute('terminal_read', { terminalId: terminal.id, maxChars: 5 }),
    ).toMatchObject({ data: 'world', truncated: true, sequence: 2 });
  });

  it('excludes credential locations from settings and preserves stored keys on model updates', async () => {
    const settings = (await service.execute('settings_get', {})) as {
      accountProfiles: Array<Record<string, unknown>>;
      mcpProfiles: Array<Record<string, unknown>>;
    };
    expect(JSON.stringify(settings)).not.toContain('secret');
    expect(settings.accountProfiles).toEqual([
      {
        id: 'acc-codex-1',
        name: 'Codex Pro',
        agentType: 'codex',
        authenticated: true,
        isDefault: true,
        isSystem: false,
      },
    ]);
    expect(settings.mcpProfiles).toEqual([{ id: 'mcp-fleet', name: 'Termexo Fleet' }]);
    await service.execute('model_profile_update', {
      profileId: 'model',
      codexModel: 'updated',
      claudeEffort: 'default',
      codexReasoningEffort: 'default',
    });
    const agents = TestBed.inject(AgentService);
    expect(agents.saveModelProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'model',
        codexModel: 'updated',
        claudeEffort: '',
        codexReasoningEffort: '',
        clearCredential: false,
      }),
    );
    expect(vi.mocked(agents.saveModelProfile).mock.calls[0][0].apiKey).toBeUndefined();
    expect(profile.credentialTarget).toBe('secret-location');
  });

  it('persists accountProfileId, mcpProfileIds and antigravity on task_create and rejects invalid bindings', async () => {
    const projectId = todos.projectsFor('w2')[0].id;
    const codexTask = (await service.execute('task_create', {
      workspaceId: 'w2',
      projectId,
      title: 'Routed Codex Task',
      agentType: 'codex',
      accountProfileId: 'acc-codex-1',
      mcpProfileIds: ['mcp-fleet'],
      modelName: 'gpt-5.4',
    })) as { accountProfileId?: string; mcpProfileIds?: string[]; modelName: string };
    expect(codexTask.accountProfileId).toBe('acc-codex-1');
    expect(codexTask.mcpProfileIds).toEqual(['mcp-fleet']);
    expect(codexTask.modelName).toBe('gpt-5.4');

    const agyTask = (await service.execute('task_create', {
      workspaceId: 'w2',
      projectId,
      title: 'Antigravity Task',
      agentType: 'antigravity',
      modelName: 'gemini-pro',
    })) as { agentType: string; profileId: string; modelName: string };
    expect(agyTask.agentType).toBe('antigravity');
    expect(agyTask.profileId).toBe('');
    expect(agyTask.modelName).toBe('gemini-pro');

    await expect(
      service.execute('task_create', {
        workspaceId: 'w2',
        projectId,
        title: 'Bad account',
        agentType: 'claude',
        accountProfileId: 'acc-codex-1',
      }),
    ).rejects.toThrow();

    await expect(
      service.execute('task_create', {
        workspaceId: 'w2',
        projectId,
        title: 'Bad MCP',
        agentType: 'codex',
        mcpProfileIds: ['missing-mcp'],
      }),
    ).rejects.toThrow('MCP profile not found');
  });

  it('does not execute expired desktop requests and reports their failure', async () => {
    bridge.handler!({
      payload: {
        id: 'expired',
        name: 'settings_update',
        arguments: { inspectorOpen: false },
        deadline: Date.now() - 1,
      },
    });
    await vi.waitFor(() =>
      expect(bridge.invoke).toHaveBeenCalledWith(
        'complete_mcp_tool',
        expect.objectContaining({ id: 'expired', error: expect.stringContaining('expired') }),
      ),
    );
    expect(actions.updatePreferences).not.toHaveBeenCalled();
  });

  it('preserves proxy credentials when editing a network profile', async () => {
    await service.execute('network_profile_update', {
      profileId: 'network',
      httpProxy: 'http://127.0.0.1:8080',
    });
    const agents = TestBed.inject(AgentService);
    expect(agents.saveNetworkProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'network',
        proxyUsername: 'user',
        clearCredential: false,
        httpProxy: 'http://127.0.0.1:8080',
      }),
    );
    expect(vi.mocked(agents.saveNetworkProfile).mock.calls[0][0].proxyPassword).toBeUndefined();
    expect(network.credentialTarget).toBe('network-secret');
  });

  it('refuses a second desktop action while a timed-out action is still running', async () => {
    const task = await createTask();
    let finish!: () => void;
    actions.executeTask = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    bridge.handler!({
      payload: {
        id: 'long',
        name: 'task_execute',
        arguments: { taskId: task.id },
        deadline: Date.now() + 60000,
      },
    });
    await vi.waitFor(() => expect(actions.executeTask).toHaveBeenCalledOnce());
    bridge.handler!({
      payload: {
        id: 'next',
        name: 'settings_update',
        arguments: { inspectorOpen: false },
        deadline: Date.now() + 60000,
      },
    });
    await vi.waitFor(() =>
      expect(bridge.invoke).toHaveBeenCalledWith(
        'complete_mcp_tool',
        expect.objectContaining({ id: 'next', error: expect.stringContaining('still running') }),
      ),
    );
    expect(actions.updatePreferences).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() =>
      expect(bridge.invoke).toHaveBeenCalledWith(
        'complete_mcp_tool',
        expect.objectContaining({ id: 'long' }),
      ),
    );
  });

});

describe('terminalPlainText', () => {
  it('preserves Unicode, lines and tabs while removing colour, links and cursor controls', () => {
    expect(
      terminalPlainText(
        '\x1b]8;;https://example.com\x07\x1b[32m中文\x1b[0m\x1b]8;;\x07\r\n\tline\x1b[?25h',
      ),
    ).toBe('中文\n\tline');
  });
});
