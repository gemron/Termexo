import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TerminalSession, Workspace } from '../models/workspace.models';
import { PromptAssetService } from './prompt-asset.service';

const workspace: Workspace = {
  id: 'workspace-1',
  name: 'Termexo',
  projectPath: 'D:/devlop/Termexo',
  projectType: 'Angular + Rust',
  activeBranch: 'main',
  favorite: false,
  lastOpenedAt: 1,
  layout: 'columns',
  terminals: [],
};
const claude: TerminalSession = {
  id: 'claude-1',
  name: 'Claude 1',
  workingDirectory: workspace.projectPath,
  shell: 'pwsh',
  agentType: 'claude',
  status: 'RUNNING',
  model: 'sonnet',
  branch: 'main',
};
const codex: TerminalSession = { ...claude, id: 'codex-1', name: 'Codex 1', agentType: 'codex' };
const EMERGENCY_DRAFT_STORAGE_KEY = 'termexo.pendingPromptDrafts.v1';

describe('PromptAssetService', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useFakeTimers();
    TestBed.configureTestingModule({});
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  it('isolates live drafts per terminal and commits history on Enter', async () => {
    const service = TestBed.inject(PromptAssetService);
    await service.initialize();

    service.captureInput(workspace, claude, '修复光标');
    service.captureInput(workspace, codex, '继续开发');
    await vi.advanceTimersByTimeAsync(300);

    expect(service.draftForTerminal(claude.id)?.content).toBe('修复光标');
    expect(service.draftForTerminal(codex.id)?.content).toBe('继续开发');

    service.captureInput(workspace, claude, '\r');
    await vi.runAllTimersAsync();

    expect(service.draftForTerminal(claude.id)).toBeUndefined();
    expect(
      service.assets().some((asset) => asset.kind === 'history' && asset.content === '修复光标'),
    ).toBe(true);
    expect(service.draftForTerminal(codex.id)?.content).toBe('继续开发');
  });

  it('recovers the latest unsent draft after the service is recreated', async () => {
    const first = TestBed.inject(PromptAssetService);
    await first.initialize();
    first.captureInput(workspace, claude, '不要丢失这个草稿');

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({});
    const restored = TestBed.inject(PromptAssetService);
    await restored.initialize();

    expect(restored.draftForTerminal(claude.id)?.content).toBe('不要丢失这个草稿');
  });

  it('keeps the emergency draft store off the keystroke path', async () => {
    const service = TestBed.inject(PromptAssetService);
    await service.initialize();

    service.captureInput(workspace, claude, '草稿');

    // Typing must not touch localStorage: the synchronous write is what made input stutter.
    expect(window.localStorage.getItem(EMERGENCY_DRAFT_STORAGE_KEY)).toBeNull();

    await vi.advanceTimersByTimeAsync(300);

    expect(window.localStorage.getItem(EMERGENCY_DRAFT_STORAGE_KEY)).toContain('草稿');
  });

  it('never records shell input as a prompt asset', async () => {
    const service = TestBed.inject(PromptAssetService);
    await service.initialize();
    service.captureInput(
      workspace,
      { ...claude, id: 'shell-1', agentType: 'shell' },
      'git status\r',
    );
    await vi.runAllTimersAsync();
    expect(service.assets()).toEqual([]);
  });

  it('exposes pending typing before a save and ignores login terminals', async () => {
    const service = TestBed.inject(PromptAssetService);
    await service.initialize();
    service.captureInput(workspace, claude, 'unfinished');
    expect(service.hasDraft(claude.id)).toBe(true);
    expect(service.draftForTerminal(claude.id)).toBeUndefined();
    service.captureInput(workspace, claude, '\x15');
    expect(service.hasDraft(claude.id)).toBe(false);
    const login = { ...codex, accountLogin: true };
    service.captureInput(workspace, login, 'login code\r');
    await service.setDraft(workspace, login, 'login code');
    await vi.runAllTimersAsync();
    expect(service.assets()).toEqual([]);
  });

  it('keeps manually saved favorites separate from the live draft, redacted and scoped', async () => {
    const service = TestBed.inject(PromptAssetService);
    await service.initialize();
    await service.setDraft(workspace, claude, 'in progress');
    await service.saveFavorite(workspace, 'Inspect\napi_key=abcdefghijklmnop');
    expect(service.draftForTerminal(claude.id)?.content).toBe('in progress');
    service.captureInput(workspace, claude, '\r');
    await vi.runAllTimersAsync();
    TestBed.resetTestingModule();
    const restored = TestBed.inject(PromptAssetService);
    await restored.initialize();
    expect(restored.forWorkspace('unrelated')).toEqual([]);
    const [saved, sent] = restored.forWorkspace(workspace.id);
    expect(saved).toMatchObject({
      agentType: 'manual', favorite: true, content: 'Inspect\napi_key=[REDACTED]', redacted: true,
    });
    expect(saved.terminalId).toBeUndefined();
    expect(sent).toMatchObject({ content: 'in progress', kind: 'history' });
    expect(window.localStorage.getItem('termexo.promptAssets.v1')).not.toContain('abcdefghijklmnop');
  });

  it('keeps protecting terminal input when only its saved draft is deleted', async () => {
    const service = TestBed.inject(PromptAssetService);
    await service.setDraft(workspace, claude, 'unsent');
    service.captureInput(workspace, claude, ' input');
    await service.delete(service.draftForTerminal(claude.id)!.id);
    await vi.runAllTimersAsync();
    expect(service.draftForTerminal(claude.id)).toBeUndefined();
    expect(service.hasDraft(claude.id)).toBe(true);
    service.captureInput(workspace, claude, '\r');
    service.captureInput(workspace, claude, 'next');
    await vi.runAllTimersAsync();
    expect(service.draftForTerminal(claude.id)?.content).toBe('next');
    expect(service.assets().some(asset => asset.content === 'unsent input')).toBe(true);
  });

  it('rejects blank and oversized UTF-8 favorites before storage', async () => {
    const service = TestBed.inject(PromptAssetService);
    await expect(service.saveFavorite(workspace, '   ')).rejects.toThrow();
    await expect(service.saveFavorite(workspace, '字'.repeat(90000))).rejects.toThrow('256 KiB');
    expect(service.assets()).toEqual([]);
  });

  it('does not report a new favorite as saved when browser storage is full', async () => {
    const service = TestBed.inject(PromptAssetService);
    const write = vi.spyOn(Storage.prototype, 'setItem')
      .mockImplementationOnce(() => { throw new DOMException('Storage full', 'QuotaExceededError'); });
    try {
      await expect(service.saveFavorite(workspace, 'Review')).rejects.toThrow('Storage full');
      expect(service.assets()).toEqual([]);
      const id = await service.saveFavorite(workspace, 'Review');
      expect(service.assets().map(item => item.id)).toEqual([id]);
    } finally {
      write.mockRestore();
    }
  });
});
