// Test-only desktop IPC fixture. Served by bench-workbench.mjs, never copied into the app.
(() => {
  const query = new URLSearchParams(location.search);
  const inspect = query.has('inspect');
  const now = 1798732800000;
  const list = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
  const workspaces = list(10, (w) => {
    const id = 'workspace-' + w;
    const projectPath = '/fixture/project-' + w;
    return {
      id,
      name: ['Atlas', 'Harbor', 'Ion', 'Juniper', 'Kite', 'Luna', 'Muse', 'North', 'Orbit', 'Pine'][
        w
      ],
      projectPath,
      projectType: 'TypeScript',
      activeBranch: 'main',
      favorite: false,
      sortOrder: w,
      lastOpenedAt: now - w,
      layout: 'single',
      commonActions: [],
      terminals: list(5, (t) => ({
        id: 'term-' + (w * 5 + t),
        name: ['Build', 'API review', 'CLI', 'Navigation', 'Docs'][t],
        workingDirectory: projectPath,
        agentType: t === 0 ? 'shell' : 'codex',
        shell: 'bash',
        model: t === 0 ? '' : 'default',
        profileId: 'local',
        runtimeRevision: 1,
        branch: 'main',
        status: ['IDLE', 'WAITING_APPROVAL', 'WAITING_INPUT', 'RUNNING', 'IDLE'][t],
      })),
    };
  });
  if (!inspect) {
    // Only visited workspaces have mounted terminals. Keep ten background PTYs
    // beside the active terminal so output reaches ten real xterm instances.
    for (const workspace of workspaces.slice(1, 7))
      workspaces[0].terminals.push(workspace.terminals.pop());
  }
  const terminals = workspaces.flatMap((w) => w.terminals);
  const boards = workspaces.map((workspace, index) => {
    const workspaceId = workspace.id;
    const projectId = 'project-' + index;
    return {
      workspaceId,
      version: 1,
      revision: 1,
      projects: [
        {
          workspaceId,
          id: projectId,
          path: workspace.projectPath,
          name: workspace.name,
          color: '#308986',
          createdAt: now,
        },
      ],
      tasks: list(inspect ? 5 : 100, (i) => {
        const failed = i % 10 === 0;
        const unconfirmed = inspect && i === 0;
        const draft = inspect && i === 1;
        const verified = inspect && i === 2;
        return {
          id: projectId + '-task-' + i,
          workspaceId,
          projectId,
          title: inspect
            ? [
                '核对上一次部署指令',
                '整理移动端验收清单',
                '修复工作区切换后的焦点',
                '检查窄屏交互与长文本换行',
                '整理发布前回归结果',
              ][i]
            : 'Review integration ' + (index + 1) + ' / ' + (i + 1),
          description: 'Check the navigation, keyboard focus and pending state.',
          acceptanceCriteria: 'Verify at 320 px and 390 px. Keep local drafts on reconnect.',
          priority: 'high',
          agentType: 'codex',
          profileId: 'local',
          modelName: '',
          sortOrder: i,
          stage: draft ? 'todo' : verified ? 'verified' : failed ? 'executing' : 'completed',
          executionState: draft ? 'idle' : failed ? 'failed' : 'completed',
          promptDeliveryState: unconfirmed
            ? 'unconfirmed'
            : draft
              ? 'idle'
              : failed
                ? 'failed'
                : 'delivered',
          ...(unconfirmed
            ? {
                promptOperationId: 'operation-' + index,
                promptClaimedAt: now,
                promptRuntimeRevision: 1,
                pendingPrompt: 'Check deployment status only.',
                terminalId: workspace.terminals[4].id,
              }
            : {}),
          validations: verified
            ? [
                {
                  id: 'review-1',
                  outcome: 'passed',
                  note: 'Focus remains visible.',
                  createdAt: now,
                },
              ]
            : [],
          attempts: 1,
          recurring: false,
          runCount: 0,
          createdAt: now - 5000,
          updatedAt: now - i,
          ...(!failed && !draft ? { completedAt: now - i } : {}),
          ...(verified ? { verifiedAt: now } : {}),
        };
      }),
    };
  });
  const counters = new Map();
  const callbacks = new Map();
  const listeners = new Map();
  const sequences = new Map();
  const attached = new Set();
  const writes = [];
  let next = 0;
  const event = (name, payload) => {
    for (const [id, entry] of listeners) {
      if (entry.event === name) callbacks.get(entry.handler)?.({ event: name, id, payload });
    }
  };
  const output = (terminalId, data) => {
    const sequence = (sequences.get(terminalId) ?? 0) + 1;
    sequences.set(terminalId, sequence);
    event('terminal-output', { terminalId, runtimeRevision: 1, data, sequence });
  };
  async function invoke(command, args = {}) {
    counters.set(command, (counters.get(command) ?? 0) + 1);
    switch (command) {
      case 'plugin:event|listen':
        listeners.set(++next, args);
        return next;
      case 'plugin:event|unlisten':
        listeners.delete(args.eventId);
        return;
      case 'plugin:window|scale_factor':
        return 1;
      case 'plugin:window|inner_size':
        return { width: innerWidth, height: innerHeight };
      case 'plugin:window|is_maximized':
        return false;
      case 'plugin:app|version':
        return '0.31.1-beta.2';
      case 'list_workspaces':
        return structuredClone(workspaces);
      case 'list_todo_snapshots':
        return structuredClone(boards);
      case 'list_live_terminals':
        return terminals.map((t) => ({
          terminalId: t.id,
          runtimeRevision: 1,
          instanceId: 'initial-' + t.id,
        }));
      case 'read_terminal_scrollback': {
        const id = args.terminalId;
        attached.add(id);
        return {
          sequence: sequences.get(id) ?? 0,
          runtimeRevision: 1,
          stream: 'stream-' + id,
          instanceId: 'initial-' + id,
          data: inspect ? '[14:02] Local preview\r\nReady for review\r\n' : '',
          grid: { cols: 80, rows: 24 },
        };
      }
      case 'create_terminal':
      case 'attach_terminal':
        return { attached: true, runtimeRevision: 1, cols: 80, rows: 24 };
      case 'write_terminal_bulk':
      case 'write_terminal':
        writes.push({ id: args.terminalId, data: args.data });
        output(args.terminalId, args.data);
        return;
      case 'list_model_profiles':
        return [
          {
            id: 'local',
            name: 'Local preview',
            provider: 'OpenAI',
            hasCredential: true,
            isDefault: true,
            codexEnabled: true,
            codexBaseUrl: 'https://api.example.test',
            codexModel: 'default',
            claudeEnabled: true,
            claudeBaseUrl: 'https://api.example.test',
            claudeModel: 'example',
          },
        ];
      case 'check_direct_network':
        return {
          healthy: !inspect || counters.get(command) > 1,
          latencyMs: 8,
          target: 'local',
          message: 'timeout',
        };
      case 'claim_todo_delivery':
        return { kind: 'claimed', createdAt: Date.now() };
      case 'settle_todo_delivery':
        return true;
      case 'prepare_codex_launch':
        return { command: 'codex', executablePath: '/fixture/cli' };
      case 'save_todo_snapshot':
        return { kind: 'saved', revisions: [args.expectedRevision + 1] };
      case 'save_todo_boards':
        return { kind: 'saved', revisions: args.boards.map((row) => row.expectedRevision + 1) };
      case 'read_model_catalog':
        return { models: [] };
      case 'read_third_party_notifications':
      case 'read_floating_widget_settings':
      case 'read_wechat_notifications':
        return { enabled: false };
      case 'read_live_token_usage':
        return { terminals: [], updatedAt: now, totalTokens: 0, totalTokensPerSec: 0 };
      case 'get_provider_quotas':
        return inspect
          ? [
              {
                profileId: 'local',
                profileName: 'Local preview',
                provider: 'OpenAI',
                official: true,
                entries: [{ label: 'Weekly', unit: 'percent', percent: 42 }],
                status: 'stale',
                lastSuccessAt: Date.now() - 60 * 60 * 1000,
                failure: 'timeout',
                checkedAt: Date.now(),
              },
            ]
          : [];
      case 'get_repository_overview':
        return {
          available: false,
          changes: [],
          commits: [],
          branches: [],
          diagnostic: 'Local benchmark',
        };
      case 'get_app_version':
        return '0.31.1-beta.2';
    }
    if (command.startsWith('detect_'))
      return {
        agentType: command.slice(7),
        installed: true,
        healthy: true,
        version: '1.0',
        executablePath: '/fixture/cli',
        diagnostic: '',
      };
    if (/^(list|scan|fetch|sync|search)_/.test(command)) return [];
    if (command.startsWith('plugin:')) return null;
    return null;
  }
  window.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: 'main' },
      currentWebview: { windowLabel: 'main', label: 'main' },
    },
    invoke,
    transformCallback(fn) {
      callbacks.set(++next, fn);
      return next;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
    convertFileSrc() {
      return 'about:blank';
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(_name, id) {
      listeners.delete(id);
    },
  };
  window.benchFixture = { counters, attached, output, writes, terminals, boards, workspaces };
  localStorage.setItem('termexo.language', inspect ? 'zh-CN' : 'en');
  if (!inspect) {
    // Force xterm's supported DOM renderer for repeatable observation of actual glyphs.
    // This is scoped to this fixture page. No test hooks in terminal or Angular code.
    const context = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type.startsWith('webgl') ? null : context.call(this, type, ...args);
    };
  }
})();
