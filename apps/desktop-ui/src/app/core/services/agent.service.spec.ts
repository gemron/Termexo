import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nService } from '../i18n/i18n.service';
import { type AgentInstallation, type ManagedAgentType } from '../models/agent.models';
import { AgentService } from './agent.service';

const invoke = vi.fn<(command: string) => Promise<unknown>>();

it('refreshes preview accounts once per language change without reacting to its own writes', async () => {
  TestBed.configureTestingModule({});
  const service = TestBed.inject(AgentService);
  const i18n = TestBed.inject(I18nService);
  const original = i18n.preference();
  try {
    TestBed.tick();
    await service.initialize();
    const before = service.accountProfiles();
    i18n.setPreference(i18n.activeLanguage() === 'en' ? 'zh-CN' : 'en');
    TestBed.tick();
    const updated = service.accountProfiles();
    expect(updated.map(item => item.id)).toEqual(before.map(item => item.id));
    expect(updated[0].name).not.toBe(before[0].name);
    TestBed.tick();
    expect(service.accountProfiles()).toBe(updated);
  } finally {
    i18n.setPreference(original);
  }
});

const installed = (agentType: ManagedAgentType): AgentInstallation => ({
  agentType,
  installed: true,
  healthy: true,
  version: '1.2.3',
  diagnostic: 'Available',
});

describe('AgentService CLI detection', () => {
  let service: AgentService;

  beforeEach(() => {
    invoke.mockReset();
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: { invoke }, configurable: true });
    TestBed.configureTestingModule({});
    service = TestBed.inject(AgentService);
  });

  afterEach(() => {
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    vi.restoreAllMocks();
  });

  it('does not silently start in the default mode when an older host ignores a permission', async () => {
    const request = { terminalId: 'tab', claudePermissionMode: 'acceptEdits' as const };
    invoke.mockResolvedValueOnce({ command: 'claude', executablePath: 'claude' });
    await expect(service.prepareLaunch(request)).rejects.toThrow(/acceptEdits/);
    invoke.mockResolvedValueOnce({
      command: 'claude --permission-mode acceptEdits', executablePath: 'claude',
    });
    await expect(service.prepareLaunch(request)).resolves.toMatchObject({ command: 'claude --permission-mode acceptEdits' });
  });

  it('rejects an old host silently changing Auto to acceptEdits on a gateway', async () => {
    vi.spyOn(service, 'modelProfiles').mockReturnValue([{
      id: 'glm', name: 'GLM', provider: 'GLM', claudeEnabled: true, claudeModel: 'glm',
      claudeBaseUrl: 'https://open.bigmodel.cn/api/anthropic', codexEnabled: false,
      codexModel: '', isDefault: false, hasCredential: true,
    }]);
    invoke.mockResolvedValueOnce({ command: 'claude --permission-mode acceptEdits', executablePath: 'claude' });
    await expect(service.prepareLaunch({ terminalId: 'tab', profileId: 'glm', autoConfirm: true }))
      .rejects.toThrow(/auto/);
    invoke.mockResolvedValueOnce({ command: "claude --permission-mode acceptEdits -- 'use --permission-mode auto here'", executablePath: 'claude' });
    await expect(service.prepareLaunch({ terminalId: 'tab', profileId: 'glm', approvalLevel: 'auto' }))
      .rejects.toThrow(/auto/);
  });

  it('prepares native and edit-only resumes without leaking stale overrides to the host', async () => {
    const base = { terminalId: 'tab', sessionId: 'saved', profileId: 'glm' };
    const legacy = { ...base, autoConfirm: true, skipPermissions: true, claudePermissionMode: 'dontAsk' as const };
    invoke.mockResolvedValueOnce({ command: "claude --resume saved -- 'example --permission-mode auto text'" });
    await service.prepareLaunch({ ...legacy, approvalLevel: 'native' });
    expect(invoke).toHaveBeenLastCalledWith('prepare_claude_launch', { request: base }, undefined);
    invoke.mockResolvedValueOnce({ command: 'claude --permission-mode acceptEdits --resume saved' });
    await service.prepareLaunch({ ...legacy, approvalLevel: 'acceptEdits' });
    expect(invoke).toHaveBeenLastCalledWith('prepare_claude_launch', {
      request: { ...base, claudePermissionMode: 'acceptEdits' },
    }, undefined);
    invoke.mockResolvedValueOnce({ command: 'claude --dangerously-skip-permissions --resume saved' });
    await expect(service.prepareLaunch({ ...base, approvalLevel: 'native' })).rejects.toThrow(/native/);
  });

  it('rejects a missing Auto flag, but leaves permission selection to Claude by default', async () => {
    const request = { terminalId: 'tab', autoConfirm: true };
    invoke.mockResolvedValueOnce({ command: 'claude --permission-mode acceptEdits', executablePath: 'claude' });
    await expect(service.prepareLaunch(request)).rejects.toThrow(/auto/);
    invoke.mockResolvedValueOnce({ command: 'claude --permission-mode auto', executablePath: 'claude' });
    await expect(service.prepareLaunch(request)).resolves.toMatchObject({ command: 'claude --permission-mode auto' });
    invoke.mockResolvedValueOnce({ command: 'claude', executablePath: 'claude' });
    await expect(service.prepareLaunch({ terminalId: 'tab' })).resolves.toMatchObject({ command: 'claude' });
  });

  it('loads tool data without duplicating the primary event loop in secondary windows', async () => {
    invoke.mockImplementation(async (command) => command.startsWith('detect_')
      ? installed(command.replace('detect_', '') as ManagedAgentType)
      : [] as unknown as AgentInstallation);
    await service.initialize({ secondary: true });
    const commands = invoke.mock.calls.map(([command]) => command);
    expect(commands).toContain('list_model_profiles');
    expect(commands).toContain('list_agent_sessions');
    expect(commands.some(command => command.includes('event') || command.includes('quota'))).toBe(false);
  });

  it('keeps each result when another CLI probe fails, then recovers on retry', async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === 'detect_codex') throw new Error('Codex probe timed out');
      return installed(command.replace('detect_', '') as ManagedAgentType);
    });

    await service.refreshInstallations();

    expect(service.detectionStates().codex).toEqual({
      status: 'error',
      message: 'Codex probe timed out',
    });
    expect(service.codexInstallation()).toBeNull();
    expect(service.installation()?.healthy).toBe(true);
    expect(service.openCodeInstallation()?.healthy).toBe(true);
    expect(service.grokInstallation()?.healthy).toBe(true);
    expect(service.piInstallation()?.healthy).toBe(true);
    expect(service.antigravityInstallation()?.healthy).toBe(true);
    expect(service.busy()).toBe(false);

    vi.mocked(invoke).mockResolvedValueOnce(installed('codex'));
    await service.detectCodex();
    expect(service.detectionStates().codex).toEqual({ status: 'complete' });
    expect(service.codexInstallation()?.healthy).toBe(true);
    expect(service.error()).toBeNull();
  });

  it('deduplicates a pending probe and clears stale readiness until it answers', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(installed('codex'));
    await service.detectCodex();
    let resolve!: (value: AgentInstallation) => void;
    vi.mocked(invoke).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );

    const pending = service.detectCodex();
    expect(service.detectCodex()).toBe(pending);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(service.detectionStates().codex).toEqual({ status: 'checking' });
    expect(service.codexInstallation()).toBeNull();
    expect(service.busy()).toBe(true);

    resolve({ ...installed('codex'), installed: false, healthy: false });
    await pending;
    expect(service.detectionStates().codex).toEqual({ status: 'complete' });
    expect(service.codexInstallation()?.installed).toBe(false);
    expect(service.busy()).toBe(false);
  });

  it('does not report simulated preview CLIs as installed or invoke a backend', async () => {
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    await service.refreshInstallations();
    expect(invoke).not.toHaveBeenCalled();
    expect(service.codexInstallation()?.healthy).toBe(false);
    expect(service.detectionStates().codex).toEqual({ status: 'complete' });
  });

  it('previews the official updater for an installed Antigravity and the script for a new install', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows NT 10.0');
    invoke.mockResolvedValueOnce({
      ...installed('antigravity'),
      executablePath: "C:\\ag y's\\agy.exe",
    });
    await service.detectAntigravity();
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');

    const upgrade = await service.previewCliOperation({
      agentType: 'antigravity',
      installer: 'script',
    });
    expect(upgrade.action).toBe('upgrade');
    expect(upgrade.commandPreview).toContain("& 'C:\\ag y''s\\agy.exe' update");
    expect(upgrade.commandPreview).not.toContain('install.ps1');
    expect(upgrade.supportsVersion).toBe(false);

    await service.detectAntigravity();
    const install = await service.previewCliOperation({
      agentType: 'antigravity',
      installer: 'script',
    });
    expect(install.action).toBe('install');
    expect(install.commandPreview).toContain(
      'irm https://antigravity.google/cli/install.ps1 | iex',
    );
  });

  it('previews Bash installers on Linux and preserves quoted native update paths', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('X11; Linux x86_64');
    invoke.mockResolvedValueOnce({ ...installed('antigravity'), executablePath: "/home/me/agy's tools/agy" });
    await service.detectAntigravity();
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    const upgrade = await service.previewCliOperation({ agentType: 'antigravity', installer: 'script' });
    expect(upgrade.commandPreview).toBe("'/home/me/agy'\\''s tools/agy' update");
    const install = await service.previewCliOperation({ agentType: 'claude', installer: 'script' });
    expect(install.packageSpec).toBe('https://claude.ai/install.sh');
    expect(install.commandPreview).toContain('bash -o pipefail');
    expect(install.commandPreview).not.toMatch(/powershell|\.ps1/);
  });
});
