import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './app';
import { AppStateService } from './core/services/app-state.service';
import { CommonActionsService } from './core/services/common-actions.service';
import { CodexUpdateService } from './core/services/codex-update.service';
import { AgentStartupService, type AgentStartupRequest } from './core/services/agent-startup.service';
import { WorkspaceRepository } from './core/services/workspace.repository';
import { TerminalGatewayService, type TerminalExitEvent } from './core/services/terminal-gateway.service';
import type { CommonActionTerminalRequest } from './core/models/common-action';
import { recognitionPrompt } from './core/models/common-action-recognition';
import { TERMINAL_INPUT_SETTLE_MS, TERMINAL_PASTE_SETTLE_MS, terminalPromptWrites } from './core/models/terminal-input';
import { RemoteConnectionService } from './core/services/remote-connection.service';

interface RecognitionFlow {
  workspaceView: WritableSignal<string>;
  workspaceTools(): { tool: string }[];
  toggleWorkspaceTool(tool: 'common-actions'): void;
  codexLaunchOpen: WritableSignal<boolean>;
  openCodexLaunch(): Promise<void>;
  closeCodexLaunch(): void;
  startCommonActionAgent(): Promise<void>;
  recognizeCommonActions(request: { workspaceId: string; terminalId: string }): Promise<void>;
  handleTerminalOutput(event: { terminalId: string; data: string }): void;
  handleTerminalInput(event: { terminalId: string; data: string }): void;
  reportFailure(message: string): void;
  armStartupDialogs(terminalId: string): void;
  viewCommonActionAgent(terminalId: string): void;
  handleTerminalExit(event: TerminalExitEvent): void;
  controlCommonAction(request: CommonActionTerminalRequest): Promise<void>;
  openCommonActionTerminal(terminalId: string): void;
  showToast(message: string, tone?: string): void;
}

describe('continuous common action recognition', () => {
  let flow: RecognitionFlow;
  let state: AppStateService;
  let actions: CommonActionsService;
  const startup = { arm: vi.fn(), cancel: vi.fn(), ingest: vi.fn(), markRuntimeStarted: vi.fn(), awaitingTerminalIds: signal<readonly string[]>([]) };
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(App.prototype as unknown as { initialize(): Promise<void> }, 'initialize').mockResolvedValue(undefined);
    TestBed.configureTestingModule({ providers: [
      { provide: WorkspaceRepository, useValue: { save: vi.fn().mockResolvedValue(undefined) } },
      { provide: AgentStartupService, useValue: startup },
    ] });
    TestBed.overrideComponent(App, { set: { template: '' } });
    await TestBed.compileComponents();
    flow = TestBed.createComponent(App).componentInstance as unknown as RecognitionFlow;
    state = TestBed.inject(AppStateService);
    actions = TestBed.inject(CommonActionsService);
    await state.createWorkspace('Project', 'D:/project');
    TestBed.tick();
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    vi.spyOn(flow, 'openCodexLaunch').mockImplementation(async () => flow.codexLaunchOpen.set(true));
    flow.toggleWorkspaceTool('common-actions');
  });
  afterEach(() => {
    vi.useRealTimers();
    delete (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'];
    vi.restoreAllMocks();
  });

  async function launch() {
    await flow.startCommonActionAgent();
    const terminal = state.createTerminal({ agentType: 'codex' })!;
    flow.armStartupDialogs(terminal.id);
    return { terminal, request: startup.arm.mock.calls.at(-1)![1] as AgentStartupRequest };
  }

  async function actionConsole() {
    const terminal = state.createTerminal({ agentType: 'shell', commonActionId: 'dev' })!;
    const workspace = state.activeWorkspace()!;
    await state.saveCommonActions(workspace.id, [{
      id: 'dev', name: 'Dev server', command: 'npm run dev', description: '',
      workingDirectory: 'D:/project/web', environment: { PORT: '4300' }, terminalId: terminal.id,
    }]);
    return { workspace, terminal };
  }

  it.each(['run', 'restart'] as const)('routes %s through the saved action and reveals the replacement console', async (operation) => {
    const { workspace, terminal } = await actionConsole();
    const run = vi.spyOn(actions, 'run').mockImplementation(async () => {
      state.removeTerminal(terminal.id);
      return state.createTerminal({ agentType: 'shell', commonActionId: 'dev' })!.id;
    });
    const reveal = vi.spyOn(flow, 'openCommonActionTerminal');
    await flow.controlCommonAction({ terminalId: terminal.id, operation });
    expect(run).toHaveBeenCalledExactlyOnceWith(workspace.id, 'dev', operation === 'restart');
    expect(reveal).toHaveBeenCalledExactlyOnceWith(state.activeTerminal()!.id);
    expect(state.activeTerminal()!.id).not.toBe(terminal.id);
  });

  it('stops through the shared action service without closing the output window', async () => {
    const { workspace, terminal } = await actionConsole();
    const stop = vi.spyOn(actions, 'stop').mockResolvedValue(undefined);
    await flow.controlCommonAction({ terminalId: terminal.id, operation: 'stop' });
    expect(stop).toHaveBeenCalledExactlyOnceWith(workspace.id, 'dev');
    expect(state.activeWorkspace()!.terminals.some((item) => item.id === terminal.id)).toBe(true);
  });

  it('does not let an obsolete console stop the action currently bound to another terminal', async () => {
    const { workspace, terminal } = await actionConsole();
    const replacement = state.createTerminal({ agentType: 'shell', commonActionId: 'dev' })!;
    await state.saveCommonActions(workspace.id, [{
      ...state.activeWorkspace()!.commonActions![0], terminalId: replacement.id,
    }]);
    const stop = vi.spyOn(actions, 'stop').mockResolvedValue(undefined);
    await flow.controlCommonAction({ terminalId: terminal.id, operation: 'stop' });
    expect(stop).not.toHaveBeenCalled();
  });

  it('ignores action requests in read-only mode or while another operation is pending', async () => {
    const { workspace, terminal } = await actionConsole();
    const stop = vi.spyOn(actions, 'stop').mockResolvedValue(undefined);
    const readOnly = vi.spyOn(TestBed.inject(RemoteConnectionService), 'readOnly').mockReturnValue(true);
    await flow.controlCommonAction({ terminalId: terminal.id, operation: 'stop' });
    readOnly.mockReturnValue(false);
    actions.busy.set(new Set([workspace.id]));
    await flow.controlCommonAction({ terminalId: terminal.id, operation: 'stop' });
    expect(stop).not.toHaveBeenCalled();
  });

  it('reports launch errors without leaving an unhandled button rejection', async () => {
    const { terminal } = await actionConsole();
    vi.spyOn(actions, 'run').mockRejectedValue(new Error('Port is unavailable'));
    const toast = vi.spyOn(flow, 'showToast');
    await flow.controlCommonAction({ terminalId: terminal.id, operation: 'restart' });
    expect(toast).toHaveBeenCalledWith('Port is unavailable', 'error');
  });

  async function advanceDelivery(ms: number) {
    // Lazy loading the prompt uses the real event loop, outside the simulated PTY timers.
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(ms);
  }

  it('returns from launching and sends recognition only after the Agent is ready', async () => {
    const write = vi.spyOn(TestBed.inject(TerminalGatewayService), 'write').mockResolvedValue(undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { terminal, request } = await launch();
    expect(flow.workspaceView()).toBe('common-actions');
    const review = actions.reviews()[state.activeWorkspace()!.id];
    expect(review).toMatchObject({ waiting: true, terminalId: terminal.id, phase: 'starting' });
    expect(write).not.toHaveBeenCalled();
    const sending = request.submit();
    await advanceDelivery(1_500);
    expect(write.mock.calls.map(([, data]) => data)).toEqual(['\x15', expect.stringContaining(review.requestId)]);
    flow.handleTerminalOutput({ terminalId: terminal.id, data: '[Pasted Content 1788 chars]' });
    await vi.advanceTimersByTimeAsync(TERMINAL_INPUT_SETTLE_MS);
    await sending;
    expect(write.mock.calls.map(([, data]) => data)).toEqual(['\x15', expect.stringContaining(review.requestId), '\r']);
    expect(actions.reviews()[state.activeWorkspace()!.id].phase).toBe('reading');
  });

  it('does not send the queued prompt if the user cancels while the Agent starts', async () => {
    const write = vi.spyOn(TestBed.inject(TerminalGatewayService), 'write').mockResolvedValue(undefined);
    const { request } = await launch();
    actions.discard(state.activeWorkspace()!.id);
    await request.submit();
    expect(write).not.toHaveBeenCalled();
  });

  describe('submitting the recognition prompt to the PTY', () => {
    function readyAgent(agentType: 'codex' | 'claude' = 'codex') {
      vi.spyOn(flow, 'reportFailure').mockImplementation(() => undefined);
      const workspaceId = state.activeWorkspace()!.id;
      const terminal = state.createTerminal({ agentType })!;
      const terminalId = terminal.id;
      state.updateTerminalStatus(terminalId, 'IDLE');
      const gateway = TestBed.inject(TerminalGatewayService);
      const live = new Map([[terminalId, terminal.runtimeRevision ?? 0]]);
      vi.spyOn(gateway, 'liveTerminals').mockResolvedValue(live);
      const write = vi.spyOn(gateway, 'write').mockResolvedValue(undefined);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      return {
        workspaceId, terminalId, live, write,
        send: () => flow.recognizeCommonActions({ workspaceId, terminalId }),
        writes: () => write.mock.calls.map(([, data]) => data),
        output: (data: string) => flow.handleTerminalOutput({ terminalId, data }),
      };
    }

    it('does not write a new recognition request to an upgrading Codex marked idle', async () => {
      const { workspaceId, send, write } = readyAgent();
      vi.spyOn(TestBed.inject(CodexUpdateService), 'current').mockReturnValue({
        revision: 0, phase: 'installing', message: 'Updating Codex',
      });
      const sending = send();
      await advanceDelivery(6_000);
      await sending;
      expect(write).not.toHaveBeenCalled();
      expect(actions.reviews()[workspaceId].waiting).toBe(false);
    });

    it('waits for an idle Codex to finish the actual long paste and submits exactly once', async () => {
      const { workspaceId, send, writes, output } = readyAgent();
      const sending = send();
      await advanceDelivery(TERMINAL_INPUT_SETTLE_MS);
      const request = actions.reviews()[workspaceId];
      const prompt = recognitionPrompt('D:/project', workspaceId, request.requestId).replaceAll('\n', ' ');
      expect(writes()).toEqual(terminalPromptWrites(prompt, false));
      output('请只读分析当前项目，识别常用开发操作。');
      flow.handleTerminalOutput({ terminalId: 'other', data: '[Pasted Content 1788 chars]' });
      await vi.advanceTimersByTimeAsync(1_700);
      expect(writes()).toHaveLength(2);
      output('\x1b[2m[Pasted Cont');
      output('ent 1465chars]\x1b[0m');
      await vi.advanceTimersByTimeAsync(TERMINAL_INPUT_SETTLE_MS);
      await sending;
      expect(writes()).toEqual(terminalPromptWrites(prompt, true));
      output('[Pasted Content 1465 chars]');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(writes()).toHaveLength(3);
    });

    it('still submits if the Codex version does not paint a paste marker', async () => {
      const { send, writes } = readyAgent();
      const sending = send();
      await advanceDelivery(6_000);
      await sending;
      expect(writes()).toEqual(['\x15', expect.stringContaining('common_action_propose'), '\r']);
    });

    it('observes a fast PTY before the write resolves and still separates Enter from the paste', async () => {
      const { write, send, writes, output, terminalId } = readyAgent();
      write.mockImplementation(async (_, data) => {
        if (data.startsWith('\x1b[200~')) output('[Pasted Content 1,788 chars]');
      });
      const sending = send();
      await advanceDelivery(TERMINAL_INPUT_SETTLE_MS + TERMINAL_PASTE_SETTLE_MS - 1);
      expect(writes()).toHaveLength(2);
      flow.handleTerminalInput({ terminalId, data: '\x1b[12;8R' });
      await vi.advanceTimersByTimeAsync(1);
      await sending;
      expect(writes()).toEqual(['\x15', expect.stringContaining('common_action_propose'), '\r']);
    });

    it('reports a failed paste without an Enter and allows a clean retry', async () => {
      const { workspaceId, send, writes, write } = readyAgent();
      write.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('PTY disconnected'));
      const failed = send();
      await advanceDelivery(6_000);
      await failed;
      expect(writes()).toHaveLength(2);
      expect(actions.reviews()[workspaceId]).toMatchObject({ waiting: false, error: 'PTY disconnected' });
      const retry = send();
      await advanceDelivery(6_000);
      await retry;
      expect(writes().slice(2)).toEqual(['\x15', expect.stringContaining('common_action_propose'), '\r']);
    });

    it.each(['cancel', 'restart', 'manual Enter', 'read only', 'editing', 'interrupt', 'approval'])('suppresses delayed Enter after %s', async (reason) => {
      const { workspaceId, terminalId, send, writes } = readyAgent();
      const sending = send();
      await advanceDelivery(1_500);
      expect(writes()).toHaveLength(2);
      if (reason === 'cancel') actions.discard(workspaceId);
      if (reason === 'restart') state.adoptTerminalRuntime(terminalId, 42);
      if (reason === 'manual Enter') flow.handleTerminalInput({ terminalId, data: '\r' });
      if (reason === 'editing') flow.handleTerminalInput({ terminalId, data: '追加文字' });
      if (reason === 'interrupt') flow.handleTerminalInput({ terminalId, data: '\x03' });
      if (reason === 'approval') state.updateTerminalStatus(terminalId, 'WAITING_APPROVAL');
      if (reason === 'read only') vi.spyOn(TestBed.inject(RemoteConnectionService), 'readOnly').mockReturnValue(true);
      await vi.advanceTimersByTimeAsync(6_000);
      await sending;
      expect(writes()).toHaveLength(2);
      if (reason === 'cancel') expect(flow.reportFailure).not.toHaveBeenCalled();
    });

    it('never pastes over input typed while the clear key is settling', async () => {
      const { terminalId, send, writes } = readyAgent();
      const sending = send();
      await advanceDelivery(TERMINAL_INPUT_SETTLE_MS - 1);
      flow.handleTerminalInput({ terminalId, data: '用户输入' });
      await vi.advanceTimersByTimeAsync(1);
      await sending;
      expect(writes()).toEqual(['\x15']);
      expect(flow.reportFailure).toHaveBeenCalledOnce();
      expect(flow.reportFailure).not.toHaveBeenCalledWith('terminalPrompt.inputChanged');
    });

    it('rejects a replacement process before sending even the clear key', async () => {
      const { terminalId, live, send, write } = readyAgent();
      live.set(terminalId, 42);
      await send();
      expect(write).not.toHaveBeenCalled();
      expect(flow.reportFailure).toHaveBeenCalledOnce();
    });

    it('leaves the normal submit interval in place for other agents', async () => {
      const { send, writes } = readyAgent('claude');
      const sending = send();
      await advanceDelivery(TERMINAL_INPUT_SETTLE_MS + TERMINAL_PASTE_SETTLE_MS);
      await sending;
      expect(writes()).toEqual(['\x15', expect.stringContaining('common_action_propose'), '\r']);
    });
  });

  it('automatically returns from Agent progress to review when suggestions arrive', async () => {
    const { terminal } = await launch();
    const workspaceId = state.activeWorkspace()!.id;
    const review = actions.reviews()[workspaceId];
    flow.viewCommonActionAgent(terminal.id);
    TestBed.tick();
    expect(flow.workspaceView()).toBe('terminal');
    actions.propose(workspaceId, review.requestId, JSON.stringify([
      { name: '测试', command: 'npm test', workingDirectory: 'D:/project', description: '' },
    ]));
    TestBed.tick();
    expect(flow.workspaceView()).toBe('common-actions');
    expect(state.activeWorkspace()!.commonActions).toBeUndefined();
  });

  it('shows launch failure inline and keeps the tab when launch is cancelled', async () => {
    const { request } = await launch();
    request.onFailed('Agent 未就绪');
    expect(actions.reviews()[state.activeWorkspace()!.id]).toMatchObject({ waiting: false, error: 'Agent 未就绪' });
    actions.discard(state.activeWorkspace()!.id);
    await flow.startCommonActionAgent();
    expect(flow.codexLaunchOpen()).toBe(true);
    expect(flow.workspaceTools().map((tab) => tab.tool)).toEqual(['common-actions']);
    flow.closeCodexLaunch();
    expect(flow.workspaceView()).toBe('common-actions');
    expect(actions.reviews()[state.activeWorkspace()!.id]).toBeUndefined();
  });

  it('records successful common commands as completed while ordinary shell exits stay stopped', () => {
    const command = state.createTerminal({ agentType: 'shell', commonActionId: 'test' })!;
    flow.handleTerminalExit({ terminalId: command.id, runtimeRevision: command.runtimeRevision ?? 0, exitCode: 0, success: true });
    expect(state.activeTerminal()?.status).toBe('COMPLETED');
    const shell = state.createTerminal({ agentType: 'shell' })!;
    flow.handleTerminalExit({ terminalId: shell.id, runtimeRevision: shell.runtimeRevision ?? 0, exitCode: 0, success: true });
    expect(state.activeTerminal()?.status).toBe('STOPPED');
  });
});
