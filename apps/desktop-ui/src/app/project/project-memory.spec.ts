import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../app';
import { I18nService } from '../core/i18n/i18n.service';
import { AppStateService } from '../core/services/app-state.service';
import { WorkspaceRepository } from '../core/services/workspace.repository';
import { ProjectRecordsService, projectScope } from '../core/services/project-records.service';
import {
  cleanExcerpt,
  composeDecisions,
  isDecision,
  recipients,
  searchEvidence,
  terminalIdentity,
  sessionEvidence,
  type Decision,
} from './project-memory';
import { captureScene, isScene, scenePath } from './work-scene';
import type { AgentSession } from '../core/models/agent.models';
import type { Workspace } from '../core/models/workspace.models';
import { PROJECT_TRANSLATIONS } from './project.i18n';
import { registerTranslations } from '../core/i18n/i18n.service';

registerTranslations(PROJECT_TRANSLATIONS);
const decision: Decision = {
  id: 'choice',
  text: 'Publish beta first.',
  createdAt: 1,
  updatedAt: 1,
  source: {
    kind: 'session',
    id: 'old',
    title: 'sensitive project',
    excerpt: 'old conclusion',
    at: 1,
  },
};

describe('local project memory', () => {
  let app: App, state: AppStateService, records: ProjectRecordsService, ws: Workspace;
  beforeEach(async () => {
    localStorage.clear();
    vi.spyOn(
      App.prototype as unknown as { initialize(): Promise<void> },
      'initialize',
    ).mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        { provide: WorkspaceRepository, useValue: { save: vi.fn().mockResolvedValue(undefined) } },
      ],
    });
    TestBed.overrideComponent(App, { set: { template: '' } });
    await TestBed.compileComponents();
    app = TestBed.createComponent(App).componentInstance;
    state = TestBed.inject(AppStateService);
    records = TestBed.inject(ProjectRecordsService);
    const a = (await state.createWorkspace('Checkout', 'D:/one'))!;
    state.createTerminal({ id: 't', agentType: 'codex', workingDirectory: a.projectPath }, a.id);
    state.createTerminal({ id: 't2', agentType: 'shell' }, a.id);
    state.updateTerminalStatus('t', 'IDLE');
    app['workspacesLoaded'].set(true);
    app['selectTerminal']('t');
    app['openProjectPanel']();
    TestBed.tick();
    ws = state.activeWorkspace()!;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });
  async function preview() {
    const scope = projectScope(ws);
    await records.save(scope, 'memory', 0, [decision]);
    const prompt = composeDecisions(
      [decision],
      ['choice'],
      TestBed.inject(I18nService).t('project.intro'),
    );
    const t = recipients(ws)[0];
    return {
      scope,
      target: t.id,
      identity: terminalIdentity(t, state.statusOccurrence(t.id)?.sequence),
      revision: 1,
      prompt,
      ids: ['choice'],
    };
  }
  it('includes only checked conclusions, never a source or unchecked decision', async () => {
    const p = await preview();
    const writes = vi.spyOn(app['terminalGateway'], 'write').mockResolvedValue(undefined);
    vi.spyOn(
      app as unknown as { settleTerminalInput(): Promise<void> },
      'settleTerminalInput',
    ).mockResolvedValue(undefined);
    expect(composeDecisions([decision], [], 'intro')).toBe('');
    expect(composeDecisions([decision], ['choice', 'choice'], 'intro')).toBe('');
    expect(composeDecisions([decision], ['missing'], 'intro')).toBe('');
    expect(p.prompt).not.toContain('old conclusion');
    expect(p.prompt).not.toContain('sensitive');
    expect(writes).not.toHaveBeenCalled();
    await app['sendDecisions'](p);
    expect(writes.mock.calls.map((v) => v[1]).join('')).toContain(decision.text);
    expect(writes.mock.calls.at(-1)?.[1]).toBe('\r');
    expect(writes.mock.calls.every((v) => v[0].id === 't')).toBe(true);
    expect(app['projectPanel']()).toBeNull();
  });
  it('rejects edited or deleted data and a forged preview before any PTY write', async () => {
    const p = await preview(),
      write = vi.spyOn(app['terminalGateway'], 'write');
    await expect(app['sendDecisions']({ ...p, prompt: 'other' })).rejects.toThrow();
    await records.save(p.scope, 'memory', 1, [{ ...decision, text: 'changed' }]);
    await expect(app['sendDecisions'](p)).rejects.toThrow('documentChanged');
    await records.save(p.scope, 'memory', 2, []);
    await expect(app['sendDecisions'](p)).rejects.toThrow();
    await expect(records.save(p.scope, 'memory', 1, [decision])).rejects.toThrow('documentChanged');
    expect((await records.read(p.scope, 'memory', isDecision)).items).toHaveLength(0);
    expect(write).not.toHaveBeenCalled();
  });
  it('does not reuse an idle target after an intervening approval, even in the same process', async () => {
    const p = await preview(),
      write = vi.spyOn(app['terminalGateway'], 'write');
    state.updateTerminalStatus('t', 'WAITING_APPROVAL');
    expect(recipients(state.activeWorkspace()!)).toHaveLength(0);
    state.updateTerminalStatus('t', 'IDLE');
    await expect(app['sendDecisions'](p)).rejects.toThrow('targetChanged');
    expect(write).not.toHaveBeenCalled();
  });
  it('blocks an approval between paste and submit', async () => {
    const p = await preview();
    const write = vi.spyOn(app['terminalGateway'], 'write').mockImplementation(async (_, value) => {
      if (value.includes(decision.text)) state.updateTerminalStatus('t', 'WAITING_APPROVAL');
    });
    vi.spyOn(
      app as unknown as { settleTerminalInput(): Promise<void> },
      'settleTerminalInput',
    ).mockResolvedValue(undefined);
    await expect(app['sendDecisions'](p)).rejects.toThrow();
    expect(write.mock.calls.some(([, v]) => v === '\r')).toBe(false);
  });
  it('cancels on project switch and leaves a different root empty', async () => {
    const p = await preview();
    await state.createWorkspace('Other', 'D:/other');
    expect(app['projectPanel']()).toBeNull();
    await expect(app['sendDecisions'](p)).rejects.toThrow();
    expect(
      (await records.read({ ...p.scope, projectPath: 'D:/other' }, 'memory', isDecision)).items,
    ).toEqual([]);
  });
  it('preserves invalid documents on disk and never treats them as empty', async () => {
    const scope = projectScope(ws);
    await records.save(scope, 'memory', 0, [{ id: 'broken' }]);
    await expect(records.read(scope, 'memory', isDecision)).rejects.toThrow('invalidDocument');
    await expect(records.save(scope, 'memory', 0, [])).rejects.toThrow();
  });
  it('filters foreign checkout, shell, approval and login targets', () => {
    const base = ws.terminals[0];
    const allowed = recipients({
      ...ws,
      terminals: [
        base,
        { ...base, id: 'other', workingDirectory: 'D:/one-extra' },
        ws.terminals[1],
        { ...base, id: 'login', accountLogin: true },
        { ...base, id: 'q', status: 'WAITING_INPUT' },
      ],
    });
    expect(allowed.map((t) => t.id)).toEqual(['t']);
  });
  it('round-trips a split, without executing work or closing new tabs', async () => {
    app['dock'].arrange('columns');
    app['selectTerminal']('t2');
    TestBed.tick();
    const scene = captureScene(ws, app['dock'].layout(), [], false, 'Bug', 'next');
    expect(isScene(scene)).toBe(true);
    app['dock'].arrange('single');
    app['selectTerminal']('t');
    state.createTerminal({ id: 'added', agentType: 'shell' }, ws.id);
    TestBed.tick();
    const write = vi.spyOn(app['terminalGateway'], 'write');
    await app['restoreScene'](scene);
    TestBed.tick();
    expect(app['dock'].layout().mode).toBe('columns');
    expect(app['dock'].layout().focus).toBe('terminal-tab-t2');
    expect(app['dock'].keys()).toContain('terminal-tab-added');
    expect(write).not.toHaveBeenCalled();
  });
  it('omits untrusted paths and secrets from a saved scene and skips removed sessions', async () => {
    expect(scenePath('D:\\One\\src\\a.ts', 'D:/one')).toBe('src/a.ts');
    for (const path of [
      'D:/one/../secret',
      'D:/one-more/extra',
      'https://example.com',
      'D:/one/X:stream',
    ])
      expect(scenePath(path, 'D:/one')).toBeUndefined();
    const copy = structuredClone(ws);
    copy.terminals[0].environment = { API_KEY: 'never-save' };
    copy.terminals[0].command = 'dangerous-command';
    const scene = captureScene(copy, app['dock'].layout(), [], false, 'A', '');
    expect(JSON.stringify(scene)).not.toMatch(/never-save|dangerous-command/);
    state.removeTerminal('t');
    state.removeTerminal('t2');
    await expect(app['restoreScene'](scene)).rejects.toThrow('noSurvivors');
  });
});

describe('conversation evidence', () => {
  it('redacts terminal controls, tokens and multi-line private blocks', () => {
    expect(
      cleanExcerpt(
        '\u001b[31mABC\u001b[0m passWORD=abcd api_key=superprivate token=12345678\n-----BEGIN PRIVATE KEY-----\nhidden\n-----END PRIVATE KEY-----',
      ),
    ).not.toMatch(/hidden|abcd|superprivate|12345678|\u001b/);
  });
  it('scans in bounded pages, skips unexpected IDs and ignores results after cancellation', async () => {
    const sessions = Array.from(
      { length: 22 },
      (_, i) =>
        ({ id: 's' + i, agentType: 'codex', title: 'sample', lastUsedAt: i }) as AgentSession,
    );
    let active = true;
    const report = vi.fn();
    const fetch = vi.fn(async (ids: string[]) => {
      if (ids.length === 2) active = false;
      return {
        scanned: ids.length,
        partial: false,
        unavailable: 0,
        hits: [...ids, 'foreign'].map((sessionId) => ({
          sessionId,
          role: 'user' as const,
          text: 'decision',
        })),
      };
    });
    await searchEvidence(sessions, 'decision', fetch, () => active, report);
    expect(fetch.mock.calls.map((v) => v[0].length)).toEqual([20, 2]);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0][0]).toHaveLength(20);
    expect(report.mock.calls[0][0][0]).toEqual(sessionEvidence(sessions[0], 'decision', 'user'));
  });
});
