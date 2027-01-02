import { ComponentFixture, TestBed } from '@angular/core/testing';

import {
  type AccountProfile,
  type AccountProfileInput,
  ModelProfile,
  ModelProfileInput,
  NetworkProfile,
  NetworkProfileInput,
} from '../core/models/agent.models';
import { AgentSettingsDialogComponent } from './agent-settings-dialog';
import { AgentService } from '../core/services/agent.service';
import { UpdateService } from '../core/services/update.service';
import { ModelCatalogService } from '../core/services/model-catalog.service';

const CUSTOM_PROFILE: ModelProfile = {
  id: 'custom-default',
  name: 'Team Claude',
  provider: 'Anthropic',
  isDefault: true,
  hasCredential: true,
  claudeEnabled: true,
  claudeModel: 'claude-sonnet-4-6',
  claudeBaseUrl: 'https://api.example.test',
  codexEnabled: false,
  codexModel: '',
};

const NETWORK_PROFILE: NetworkProfile = {
  id: 'network-workspace',
  name: '内网代理',
  scope: 'workspace',
  workspaceId: 'workspace-1',
  enabled: true,
  isDefault: true,
  httpsProxy: 'http://proxy.internal:8080',
  noProxy: 'localhost,.internal.example',
  npmRegistry: 'https://npm.internal.example/',
  npmStrictSsl: false,
  proxyUsername: 'builder',
  hasCredential: true,
};

describe('AgentSettingsDialogComponent', () => {
  let fixture: ComponentFixture<AgentSettingsDialogComponent>;
  let component: AgentSettingsDialogComponent;
  let root: HTMLElement;

  beforeEach(async () => {
    window.localStorage.setItem('termexo.language', 'zh-CN');
    await TestBed.configureTestingModule({
      imports: [AgentSettingsDialogComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(AgentSettingsDialogComponent);
    component = fixture.componentInstance;
    root = fixture.nativeElement as HTMLElement;
  });

  it('shows the running version on About and navigates to application updates', async () => {
    fixture.componentRef.setInput('initialTab', 'about');
    fixture.detectChanges();
    await fixture.whenStable();
    const panel = root.querySelector('app-about-panel')!;
    expect(panel.querySelector('code')).toBeNull();
    expect(panel.textContent).toContain('暂时无法读取版本号');
    fixture.componentRef.setInput('installedVersion', '0.31.2-beta.4');
    fixture.detectChanges();
    expect(panel.querySelector('code')?.textContent).toBe('v0.31.2-beta.4');
    expect(panel.querySelectorAll('app-project-links a')).toHaveLength(2);
    expect(panel.querySelectorAll('li')).toHaveLength(3);
    panel.querySelector<HTMLButtonElement>('.updates')!.click();
    fixture.detectChanges();
    expect(root.querySelector('app-update-panel')).toBeTruthy();
  });

  it('keeps project URLs with the version and leaves other settings free of a persistent footer', async () => {
    fixture.componentRef.setInput('initialTab', 'updates');
    fixture.componentRef.setInput('installedVersion', '1.2.3');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelector('.settings-dialog > app-project-links')).toBeNull();
    const line = root.querySelector('.update-heading .version-line')!;
    expect(line.textContent).toContain('1.2.3');
    const links = Array.from(line.querySelectorAll<HTMLAnchorElement>('a'));
    expect(links.map((a) => a.textContent?.trim())).toEqual(['www.termexo.com', 'github.com/gemron/Termexo']);
    for (const link of links) {
      expect(link.getAttribute('href')).toBe('https://' + link.textContent?.trim());
      expect(link.relList.contains('noopener')).toBe(true);
    }
    component['selectTab']('window');
    fixture.detectChanges();
    expect(root.querySelector('app-project-links')).toBeNull();
  });

  it('shows the failed quota checks, keeps general probes collapsed and returns once repaired', async () => {
    const agents=TestBed.inject(AgentService);
    vi.spyOn(agents,'modelProfiles').mockReturnValue([CUSTOM_PROFILE]);
    const test=vi.spyOn(agents,'testNetworkProfile')
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({healthy:true,target:'test',latencyMs:19,message:'OK'} as Awaited<ReturnType<AgentService['testNetworkProfile']>>);
    const cli=vi.spyOn(agents,'checkInstallation');
    const returnTo={kind:'task',workspaceId:'workspace-1',id:'example'};
    const goBack=vi.fn();
    component.diagnosticReturn.subscribe(goBack);
    fixture.componentRef.setInput('initialTab','diagnostics');
    fixture.componentRef.setInput('diagnosticContext',{source:'quota',focusChecks:['account','network'],
      quotaProfileId:CUSTOM_PROFILE.id,networkProfileId:NETWORK_PROFILE.id,returnTo});
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelectorAll('[data-check]')).toHaveLength(2);
    expect(root.querySelector('.diagnostic-list')).toBeNull();
    await vi.waitFor(() => expect(root.querySelector('[data-check=network]')?.textContent).toContain('timeout'));
    root.querySelector<HTMLButtonElement>('[data-testid=retest-failures]')!.click();
    await fixture.whenStable();
    await vi.waitFor(() => expect(root.querySelector('[data-testid=return-to-issue]')).toBeTruthy());
    expect(test).toHaveBeenCalledTimes(2);
    expect(cli).not.toHaveBeenCalled();
    root.querySelector<HTMLButtonElement>('[data-testid=return-to-issue]')!.click();
    expect(goBack).toHaveBeenCalledWith(returnTo);
  });

  it('keeps diagnostics compact, displays the Antigravity path and routes repair to the right installer', async () => {
    fixture.componentRef.setInput('antigravityInstallation', {
      agentType: 'antigravity', installed: true, healthy: true, executablePath: '/opt/bin/agy',
      diagnostic: 'Antigravity is available', version: '1.6.0',
    });
    fixture.componentRef.setInput('kimiInstallation', {
      agentType: 'kimi', installed: false, healthy: false, diagnostic: 'Missing CLI',
    });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelectorAll('.diagnostic-list li')).toHaveLength(8);
    const ready = root.querySelector('[data-agent=antigravity]')!;
    expect(ready.textContent).toContain('1.6.0');
    expect(ready.textContent).not.toContain('Antigravity is available');
    expect(ready.getAttribute('data-state')).toBe('ready');
    expect(root.querySelector('.diagnostic-details')?.textContent).toContain('/opt/bin/agy');
    const missing = root.querySelector('[data-agent=kimi]')!;
    expect(missing.textContent).toContain('Missing CLI');
    missing.querySelector('button')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelector('.agent-card.selected')?.textContent).toContain('Kimi Code');
  });

  it('shows detection errors, suppresses stale results and allows a new check after failure', () => {
    const states = TestBed.inject(AgentService)['detectionState'];
    const detect = vi.fn();
    component.detectRequested.subscribe(detect);
    fixture.componentRef.setInput('codexInstallation', {
      agentType: 'codex', healthy: true, installed: true, version: 'old version',
    });
    states.set({ codex: { status: 'checking' } });
    fixture.detectChanges();
    const button = root.querySelector<HTMLButtonElement>('.maintenance-action')!;
    expect(button.disabled).toBe(true);
    expect(root.textContent).not.toContain('old version');
    button.click();
    expect(detect).not.toHaveBeenCalled();
    states.set({ codex: { status: 'error', message: 'Probe failed' } });
    fixture.detectChanges();
    expect(button.disabled).toBe(false);
    expect(root.textContent).toContain('Probe failed');
    expect(root.textContent).not.toContain('old version');
    button.click();
    expect(detect).toHaveBeenCalledOnce();
  });

  it('separates the update result from preferences and prevents duplicate checks', async () => {
    const updates = TestBed.inject(UpdateService);
    Object.assign(updates, { desktop: true });
    const check = vi.spyOn(updates, 'check').mockResolvedValue(null);
    updates['resultValue'].set({
      currentVersion: '1.0.0', latestVersion: '1.0.0', updateAvailable: false,
      releaseUrl: '', installMethod: 'manual', installedViaNpm: false,
    });
    fixture.componentRef.setInput('initialTab', 'updates');
    fixture.detectChanges();
    await fixture.whenStable();
    const button = root.querySelector<HTMLButtonElement>('.update-heading .maintenance-action')!;
    expect(root.querySelector('.feedback.current')).toBeTruthy();
    expect(root.querySelector('.update-options .feedback')).toBeNull();
    button.click();
    updates['checkingValue'].set(true);
    fixture.detectChanges();
    button.click();
    expect(check).toHaveBeenCalledOnce();
    expect(button.disabled).toBe(true);
    expect(root.querySelector('.feedback.current')).toBeNull();
    updates['checkingValue'].set(false);
    updates['errorValue'].set('Check failed');
    fixture.detectChanges();
    expect(root.querySelector('.feedback[role=alert]')?.textContent).toContain('Check failed');
    expect(button.disabled).toBe(false);
    button.click();
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('finds categories by familiar terms and keeps every category in the narrow-screen picker', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    const search = root.querySelector<HTMLInputElement>('.settings-search input')!;
    const setQuery = (value: string) => {
      search.value = value;
      search.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    setQuery('密钥');
    expect(root.querySelectorAll('.settings-navigation button')).toHaveLength(1);
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(component['tab']()).toBe('models');
    setQuery('xyzxyzxyz');
    expect(root.querySelector('.settings-navigation [role="status"]')).toBeTruthy();
    const options = Array.from(root.querySelectorAll<HTMLOptionElement>('.settings-category-select option'));
    expect(options).toHaveLength(17);
    expect(options.map((option) => option.value)).toEqual(expect.arrayContaining(['workbench', 'shortcuts']));
    expect(options.map((option) => option.value)).toContain('approval');
    expect(options.map((option) => option.value)).toContain('email');
    setQuery('审批');
    expect(root.querySelector('.settings-navigation button')?.textContent?.trim()).toBe('审批级别');
    setQuery('SMTP');
    expect(root.querySelector('.settings-navigation button')?.textContent?.trim()).toBe('邮箱通知');
    expect(options.map((option) => option.value)).toContain('updates');
    setQuery('字体');
    expect(root.querySelector('.settings-navigation button')?.textContent?.trim()).toBe('外观');
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(root.querySelectorAll('.settings-navigation button')).toHaveLength(options.length);
  });

  it('restores, applies and resets interface typography from the appearance page', async () => {
    const key = 'termexo.appearance';
    const style = document.documentElement.style;
    localStorage.setItem(key, JSON.stringify({ family: 'Arial', size: 15 }));
    try {
      fixture.componentRef.setInput('initialTab', 'appearance');
      fixture.detectChanges();
      await fixture.whenStable();

      const panel = root.querySelector('app-appearance-panel')!;
      const family = panel.querySelector('select')!;
      expect(family.selectedOptions[0].textContent?.trim()).toBe('Arial');
      expect(panel.querySelector('[name="ui-font-size"]:checked')?.nextElementSibling?.textContent?.trim()).toBe('15 px');
      expect(panel.querySelector<HTMLInputElement>('[name="ui-theme"]:checked')?.value).toBe('tide');
      expect(style.getPropertyValue('--ui-font-choice')).toContain('"Arial"');

      family.selectedIndex = 1;
      family.dispatchEvent(new Event('change'));
      const large = Array.from(panel.querySelectorAll<HTMLInputElement>('[name="ui-font-size"]')).at(-1)!;
      large.click();
      panel.querySelector<HTMLInputElement>('[name="ui-theme"][value="iris"]')!.click();
      panel.querySelector<HTMLInputElement>('[type="checkbox"]')!.click();
      fixture.detectChanges();
      expect(JSON.parse(localStorage.getItem(key)!)).toEqual({
        family: 'system-ui', size: 16, theme: 'iris', useWorkspaceAccent: false,
      });
      expect(style.getPropertyValue('--accent')).toBe('#c3abf5');
      expect(style.getPropertyValue('--ui-text-scale')).toBe(String(16 / 13));

      panel.querySelector('button')!.click();
      fixture.detectChanges();
      expect(JSON.parse(localStorage.getItem(key)!)).toEqual({
        family: null, size: 13, theme: 'tide', useWorkspaceAccent: true,
      });
      expect(style.getPropertyValue('--ui-font-choice')).toBe('');
      expect(style.getPropertyValue('--ui-text-scale')).toBe('1');
    } finally {
      localStorage.removeItem(key);
      style.removeProperty('--ui-font-choice');
      style.removeProperty('--ui-text-scale');
    }
  });

  it('does not infer the host credential store from a browser user agent', async () => {
    const userAgent = vi
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (X11; Linux x86_64)');
    try {
      fixture.detectChanges();
      await fixture.whenStable();
      expect(component['credentialStorage']()).toBe('宿主操作系统凭据存储');
      expect(root.textContent).not.toContain('Secret Service (GNOME Keyring / KWallet)');
    } finally {
      userAgent.mockRestore();
    }
  });

  it('offers newly discovered models when adding a profile and saves the selected id', async () => {
    const catalog = TestBed.inject(ModelCatalogService);
    catalog['items'].set([
      {
        provider: 'Anthropic',
        id: 'claude-sonnet-new',
        name: 'New Sonnet',
        family: 'claude-sonnet',
        releaseDate: '2026-01-01',
        retired: false,
      },
    ]);
    fixture.componentRef.setInput('initialTab', 'models');
    fixture.detectChanges();
    await fixture.whenStable();
    component['newModel']();
    fixture.detectChanges();
    await fixture.whenStable();
    const choice = root.querySelector<HTMLSelectElement>('[data-testid="claude-model-choice"]')!;
    expect(Array.from(choice.options).some((option) => option.value === 'claude-sonnet-new')).toBe(
      true,
    );
    choice.value = 'claude-sonnet-new';
    choice.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    const saved: ModelProfileInput[] = [];
    component.modelSaved.subscribe((input) => saved.push(input));
    component['saveModel']();
    expect(saved[0].claudeModel).toBe('claude-sonnet-new');
  });

  it('applies a default-model upgrade to the draft and preserves other profile settings', async () => {
    const original = {
      ...CUSTOM_PROFILE,
      claudeBaseUrl: '',
      claudeEffort: 'high',
      planAlertThreshold: 82,
    };
    const agents = TestBed.inject(AgentService);
    agents['modelProfileItems'].set([original]);
    TestBed.inject(ModelCatalogService)['items'].set([
      {
        provider: 'Anthropic',
        id: original.claudeModel,
        name: 'Old Sonnet',
        family: 'claude-sonnet',
        releaseDate: '2025-01-01',
        retired: false,
      },
      {
        provider: 'Anthropic',
        id: 'claude-sonnet-new',
        name: 'New Sonnet',
        family: 'claude-sonnet',
        releaseDate: '2026-01-01',
        retired: false,
      },
    ]);
    fixture.componentRef.setInput('modelProfiles', [original]);
    fixture.componentRef.setInput('initialTab', 'models');
    fixture.detectChanges();
    await fixture.whenStable();
    const saved: ModelProfileInput[] = [];
    component.modelSaved.subscribe((input) => saved.push(input));
    expect(root.querySelector('[data-testid="model-upgrade"]')?.textContent).toContain(
      'claude-sonnet-new',
    );
    clickButton('采用新模型');
    fixture.detectChanges();
    expect(saved).toEqual([]);
    expect(agents.modelProfiles()[0].claudeModel).toBe(original.claudeModel);
    clickButton('保存模型配置');
    expect(saved[0]).toMatchObject({
      id: original.id,
      isDefault: true,
      claudeModel: 'claude-sonnet-new',
      claudeEffort: 'high',
      planAlertThreshold: 82,
    });
    expect(saved[0].apiKey).toBeUndefined();
    expect(saved[0].clearCredential).toBe(false);
  });

  it('loads the persisted default profile into the editor', async () => {
    fixture.componentRef.setInput('modelProfiles', [CUSTOM_PROFILE]);
    fixture.detectChanges();
    await fixture.whenStable();

    clickButton('模型配置');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector<HTMLDetailsElement>('.model-advanced')?.open).toBe(false);
    expect(labeledInput('名称').value).toBe('Team Claude');
    expect(labeledInput('模型 ID（可修改） · Claude Code').value).toBe('claude-sonnet-4-6');
    expect(labeledInput('Anthropic 兼容 Endpoint').value).toBe('https://api.example.test');
    expect(root.querySelector<HTMLInputElement>('input[type=password]')?.placeholder).toContain('已安全保存');
  });

  it('reuses the generated id when a new profile is saved more than once', async () => {
    fixture.componentRef.setInput('modelProfiles', [CUSTOM_PROFILE]);
    fixture.detectChanges();
    await fixture.whenStable();

    clickButton('模型配置');
    clickButton('添加模型配置');
    await fixture.whenStable();
    expect(component['modelId']()).toBe('');
    component['selectTab']('diagnostics');
    component['selectTab']('models');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component['modelId']()).toBe('');
    setLabeledInputValue('名称', 'New Profile');

    const savedIds: string[] = [];
    component.modelSaved.subscribe((profile) => savedIds.push(profile.id));
    clickButton('保存模型配置');
    clickButton('保存模型配置');

    expect(savedIds).toHaveLength(2);
    expect(savedIds[0]).toBeTruthy();
    expect(savedIds[0]).not.toBe(CUSTOM_PROFILE.id);
    expect(savedIds[1]).toBe(savedIds[0]);
  });

  it('fills Claude-compatible settings from a provider preset', async () => {
    fixture.componentRef.setInput('modelProfiles', [CUSTOM_PROFILE]);
    fixture.detectChanges();
    await fixture.whenStable();

    clickButton('模型配置');
    clickButton('添加模型配置');
    const provider = root.querySelector<HTMLSelectElement>('.profile-editor select');
    expect(provider).toBeTruthy();
    provider!.value = 'DeepSeek';
    provider!.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(labeledInput('名称').value).toBe('DeepSeek 深度求索');
    expect(labeledInput('模型 ID（可修改） · Claude Code').value).toBe('deepseek-v4-pro[1m]');
    expect(labeledInput('Anthropic 兼容 Endpoint').value).toBe('https://api.deepseek.com/anthropic');
    expect(labeledInput('模型 ID（可修改） · Codex CLI').value).toBe('deepseek-v4');
    expect(labeledInput('OpenAI 兼容 Endpoint').value).toBe('https://api.deepseek.com/v1');
    setLabeledInputValue('API 密钥（必填）', 'test-deepseek-key');

    const saved: ModelProfileInput[] = [];
    component.modelSaved.subscribe((profile) => saved.push(profile));
    clickButton('保存模型配置');
    expect(saved[0]).toEqual(
      expect.objectContaining({
        provider: 'DeepSeek',
        claudeEnabled: true,
        claudeModel: 'deepseek-v4-pro[1m]',
        claudeBaseUrl: 'https://api.deepseek.com/anthropic',
        codexEnabled: true,
        codexModel: 'deepseek-v4',
        codexBaseUrl: 'https://api.deepseek.com/v1',
      }),
    );
  });

  it('requires the new provider’s key when editing a profile with a saved credential', async () => {
    fixture.componentRef.setInput('initialTab', 'models');
    fixture.componentRef.setInput('modelProfiles', [CUSTOM_PROFILE]);
    fixture.detectChanges();
    await fixture.whenStable();
    component['selectProvider']('DeepSeek');
    expect(component['canSaveModel']()).toBe(false);
    const saved = vi.fn();
    component.modelSaved.subscribe(saved);
    component['saveModel']();
    expect(saved).not.toHaveBeenCalled();
    component['apiKey'] = 'new-provider-key';
    component['saveModel']();
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({
      apiKey: 'new-provider-key', provider: 'DeepSeek', clearCredential: false,
    }));
  });

  it('opens a requested third-party profile and requires its missing API key', async () => {
    const minimax: ModelProfile = {
      id: 'minimax-m3',
      name: 'MiniMax M3',
      provider: 'MiniMax',
      isDefault: false,
      hasCredential: false,
      claudeEnabled: true,
      claudeModel: 'MiniMax-M3',
      claudeBaseUrl: 'https://api.minimaxi.com/anthropic',
      codexEnabled: true,
      codexModel: 'MiniMax-M3',
      codexBaseUrl: 'https://api.minimaxi.com/v1',
    };
    fixture.componentRef.setInput('modelProfiles', [CUSTOM_PROFILE, minimax]);
    fixture.componentRef.setInput('initialTab', 'models');
    fixture.componentRef.setInput('initialModelProfileId', minimax.id);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(root.querySelector('.credential-warning')?.textContent).toContain('尚无可用 API Key');
    const saveButton = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
      (candidate) => candidate.textContent?.includes('保存模型配置'),
    );
    expect(saveButton?.disabled).toBe(true);

    setLabeledInputValue('API 密钥（必填）', 'test-minimax-key');
    expect(saveButton?.disabled).toBe(false);
    const saved: ModelProfileInput[] = [];
    component.modelSaved.subscribe((profile) => saved.push(profile));
    clickButton('保存模型配置');

    expect(saved).toEqual([
      expect.objectContaining({ id: minimax.id, apiKey: 'test-minimax-key' }),
    ]);
  });

  it('edits and saves a workspace network and npm proxy profile', async () => {
    fixture.componentRef.setInput('activeWorkspaceId', 'workspace-1');
    fixture.componentRef.setInput('activeWorkspaceName', 'Termexo');
    fixture.componentRef.setInput('networkProfiles', [NETWORK_PROFILE]);
    fixture.detectChanges();
    await fixture.whenStable();

    clickButton('网络与 npm');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(labeledInput('HTTPS_PROXY').value).toBe('http://proxy.internal:8080');
    expect(labeledInput('registry').value).toBe('https://npm.internal.example/');
    expect(labeledInput('密码').placeholder).toContain('已安全保存');

    setLabeledInputValue('NO_PROXY', 'localhost,.corp.example');
    const saved: NetworkProfileInput[] = [];
    component.networkSaved.subscribe((profile) => saved.push(profile));
    clickButton('保存代理 Profile');

    expect(saved[0]).toEqual(
      expect.objectContaining({
        id: 'network-workspace',
        scope: 'workspace',
        workspaceId: 'workspace-1',
        httpsProxy: 'http://proxy.internal:8080',
        noProxy: 'localhost,.corp.example',
        npmStrictSsl: false,
      }),
    );
  });

  it('requests a connectivity test for a saved network profile', async () => {
    fixture.componentRef.setInput('networkProfiles', [NETWORK_PROFILE]);
    fixture.detectChanges();
    await fixture.whenStable();

    clickButton('网络与 npm');
    const testedIds: string[] = [];
    component.networkTestRequested.subscribe((profileId) => testedIds.push(profileId));
    clickButton('测试连接');

    expect(testedIds).toEqual(['network-workspace']);
  });

  it('opens the simplified installer on the requested agent', async () => {
    fixture.componentRef.setInput('initialTab', 'cli');
    fixture.componentRef.setInput('initialCliAgent', 'antigravity');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('app-agent-install-panel')).toBeTruthy();
    expect(root.querySelector('.agent-card.selected')?.textContent).toContain('Antigravity');
    expect(root.querySelector('.advanced')?.hasAttribute('open')).toBe(false);
  });

  it('retains separate drafts across profiles and categories, including a new profile', async () => {
    const second = { ...CUSTOM_PROFILE, id: 'second', name: 'Second', isDefault: false };
    fixture.componentRef.setInput('modelProfiles', [CUSTOM_PROFILE, second]);
    fixture.detectChanges();
    await fixture.whenStable();
    component['editModel'](CUSTOM_PROFILE);
    component['modelName'] = 'Unsaved first';
    component['editModel'](second);
    component['modelName'] = 'Unsaved second';
    component['editModel'](CUSTOM_PROFILE);
    expect(component['modelName']).toBe('Unsaved first');
    component['editModel'](second);
    expect(component['modelName']).toBe('Unsaved second');
    component['newModel']();
    component['modelName'] = 'New draft';
    component['selectTab']('diagnostics');
    component['selectTab']('models');
    expect(component['modelName']).toBe('New draft');
    component['requestClose']();
    expect(component['confirmClose']()).toBe(true);
  });

  it('keeps an unacknowledged save dirty and clears it only after a successful save', async () => {
    fixture.componentRef.setInput('modelProfiles', [CUSTOM_PROFILE]);
    fixture.detectChanges();
    await fixture.whenStable();
    component['modelName'] = 'Saved name';
    component['apiKey'] = 'test-credential';
    component['saveModel']();
    expect(component['modelDirty']()).toBe(true);
    expect(component['apiKey']).toBe('test-credential');
    fixture.componentRef.setInput('profileSaveCompleted', {
      kind: 'models',
      id: CUSTOM_PROFILE.id,
    });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component['modelDirty']()).toBe(false);
    expect(component['apiKey']).toBe('');
    component['editModel'](CUSTOM_PROFILE);
    expect(component['modelName']).toBe('Saved name');
    let closed = false;
    component.cancelled.subscribe(() => (closed = true));
    component['requestClose']();
    expect(closed).toBe(true);
  });

  it('does not overwrite edits made while a save is awaiting acknowledgement', async () => {
    fixture.componentRef.setInput('modelProfiles', [CUSTOM_PROFILE]);
    fixture.detectChanges();
    await fixture.whenStable();
    component['modelName'] = 'Submitted';
    component['saveModel']();
    component['modelName'] = 'Typed later';
    fixture.componentRef.setInput('profileSaveCompleted', {
      kind: 'models',
      id: CUSTOM_PROFILE.id,
    });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component['modelName']).toBe('Typed later');
    expect(component['modelDirty']()).toBe(true);
  });

  it('rejects malformed MCP JSON and a non-object root before emitting a save', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    const saves: unknown[] = [];
    component.mcpSaved.subscribe((value) => saves.push(value));
    component['mcpName'] = 'MCP';
    for (const json of ['{broken', 'null', '[]']) {
      component['mcpConfig'] = json;
      component['saveMcp']();
      expect(component['mcpError']()).toBeTruthy();
    }
    expect(saves).toHaveLength(0);
    component['mcpConfig'] = '{"mcpServers":{}}';
    component['saveMcp']();
    expect(saves).toHaveLength(1);
  });

  it('retains account and MCP drafts across records, refreshes and category changes', async () => {
    const accounts: AccountProfile[] = ['a', 'b'].map((id) => ({
      id,
      name: id,
      agentType: 'claude',
      isDefault: id === 'a',
      isSystem: false,
      authenticated: false,
      diagnostic: '',
    }));
    const mcps = ['a', 'b'].map((id) => ({ id, name: id, configJson: '{}' }));
    fixture.componentRef.setInput('accountProfiles', accounts);
    fixture.componentRef.setInput('mcpProfiles', mcps);
    fixture.detectChanges();
    await fixture.whenStable();
    component['accountName'] = 'Account draft';
    component['editAccount'](accounts[1]);
    component['editAccount'](accounts[0]);
    expect(component['accountName']).toBe('Account draft');
    component['mcpConfig'] = '{unfinished';
    component['editMcp'](mcps[1]);
    component['editMcp'](mcps[0]);
    expect(component['mcpConfig']).toBe('{unfinished');
    fixture.componentRef.setInput(
      'accountProfiles',
      accounts.map((a) => ({ ...a, diagnostic: 'Refreshed' })),
    );
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component['accountName']).toBe('Account draft');
    component['newMcp']();
    component['mcpName'] = 'New draft';
    component['selectTab']('diagnostics');
    component['selectTab']('mcp');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component['mcpId']()).toBe('');
    expect(component['mcpName']).toBe('New draft');
    component['requestClose']();
    expect(component['confirmClose']()).toBe(true);
  });

  it('acknowledges account and MCP saves independently without discarding later edits', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    component['accountName'] = 'Submitted account';
    component['saveAccount']();
    const accountId = component['accountId']();
    component['mcpName'] = 'Submitted MCP';
    component['saveMcp']();
    const mcpId = component['mcpId']();
    expect(component['accountDirty']()).toBe(true);
    expect(component['mcpDirty']()).toBe(true);
    component['mcpName'] = 'Typed after save';
    fixture.componentRef.setInput('profileSaveCompleted', { kind: 'accounts', id: accountId });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component['accountDirty']()).toBe(false);
    expect(component['mcpDirty']()).toBe(true);
    fixture.componentRef.setInput('profileSaveCompleted', { kind: 'mcp', id: mcpId });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component['mcpName']).toBe('Typed after save');
    expect(component['mcpDirty']()).toBe(true);
  });

  it('keeps network passwords and drafts until successful persistence and clears only submitted credentials', async () => {
    fixture.componentRef.setInput('networkProfiles', [
      { ...NETWORK_PROFILE, hasCredential: false },
    ]);
    fixture.detectChanges();
    await fixture.whenStable();
    component['proxyPassword'] = 'test-only-password';
    component['saveNetwork']();
    expect(component['hasNetworkCredential']()).toBe(false);
    expect(component['proxyPassword']).toBe('test-only-password');
    expect(component['networkDirty']()).toBe(true);
    component['networkName'] = 'Typed while saving';
    fixture.componentRef.setInput('networkProfiles', [NETWORK_PROFILE]);
    fixture.componentRef.setInput('profileSaveCompleted', {
      kind: 'network',
      id: NETWORK_PROFILE.id,
    });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component['proxyPassword']).toBe('');
    expect(component['hasNetworkCredential']()).toBe(true);
    expect(component['networkName']).toBe('Typed while saving');
    expect(component['networkDirty']()).toBe(true);
  });

  it('does not test stale saved network settings while the form contains edits', async () => {
    fixture.componentRef.setInput('networkProfiles', [NETWORK_PROFILE]);
    fixture.detectChanges();
    await fixture.whenStable();
    clickButton('网络与 npm');
    setLabeledInputValue('HTTPS_PROXY', 'http://changed.example:8080');
    const tested: string[] = [];
    component.networkTestRequested.subscribe((id) => tested.push(id));
    clickButton('测试连接');
    expect(tested).toEqual([]);
    clickButton('保存代理 Profile');
    fixture.componentRef.setInput('profileSaveCompleted', {
      kind: 'network',
      id: NETWORK_PROFILE.id,
    });
    fixture.detectChanges();
    await fixture.whenStable();
    clickButton('测试连接');
    expect(tested).toEqual([NETWORK_PROFILE.id]);
  });

  it('protects an unedited new default after a failed creation, and forgets drafts of deleted profiles', async () => {
    fixture.componentRef.setInput('networkProfiles', [NETWORK_PROFILE]);
    fixture.detectChanges();
    await fixture.whenStable();
    component['networkName'] = 'About to be deleted';
    component['editNetwork']({ ...NETWORK_PROFILE, id: 'second', name: 'Second' });
    fixture.componentRef.setInput('networkProfiles', [
      { ...NETWORK_PROFILE, id: 'second', name: 'Second' },
    ]);
    fixture.detectChanges();
    await fixture.whenStable();
    let closed = false;
    component.cancelled.subscribe(() => (closed = true));
    component['requestClose']();
    expect(closed).toBe(true);
    component['newNetwork']();
    component['saveNetwork']();
    expect(component['networkDirty']()).toBe(true);
    component['requestClose']();
    expect(component['confirmClose']()).toBe(true);
  });

  it('closes while agents are being detected, but not while a profile save is in flight', () => {
    let closed = false;
    component.cancelled.subscribe(() => (closed = true));

    fixture.componentRef.setInput('busy', true);
    fixture.componentRef.setInput('saving', true);
    fixture.detectChanges();
    component['requestClose']();
    expect(closed).toBe(false);

    fixture.componentRef.setInput('saving', false);
    fixture.detectChanges();
    component['requestClose']();
    expect(closed).toBe(true);
  });

  it('offers only compatible login methods and saves the current choice before signing in', async () => {
    fixture.componentRef.setInput('activeWorkspaceId', 'workspace-1');
    fixture.detectChanges();
    await fixture.whenStable();
    component['selectTab']('accounts');
    component['newAccount']();
    component['accountName'] = 'Device account';
    fixture.detectChanges();
    await fixture.whenStable();
    const methods = (): HTMLSelectElement =>
      root.querySelector('[data-testid="account-login-method"]')!;
    expect(Array.from(methods().options, (option) => option.value)).toEqual([
      'browser',
      'console',
      'sso',
    ]);
    component['accountLoginMethod'] = 'sso';
    component['changeAccountAgentType']('codex');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component['accountLoginMethod']).toBe('browser');
    expect(Array.from(methods().options, (option) => option.value)).toEqual([
      'browser',
      'device-code',
    ]);
    methods().value = 'device-code';
    methods().dispatchEvent(new Event('change'));
    fixture.detectChanges();
    const logins: AccountProfileInput[] = [];
    component.accountLoginRequested.subscribe((input) => logins.push(input));
    root.querySelector<HTMLButtonElement>('[data-testid="account-login-submit"]')!.click();
    expect(logins).toEqual([
      expect.objectContaining({
        name: 'Device account',
        agentType: 'codex',
        loginMethod: 'device-code',
      }),
    ]);
    expect(logins[0].id).toBeTruthy();
  });

  it('keeps per-account login drafts through switching records and status refreshes', async () => {
    const profiles: AccountProfile[] = [
      {
        id: 'claude-account',
        name: 'Claude',
        agentType: 'claude',
        loginMethod: 'console',
        isDefault: true,
        isSystem: false,
        authenticated: false,
        diagnostic: '',
      },
      {
        id: 'codex-account',
        name: 'Codex',
        agentType: 'codex',
        loginMethod: 'device-code',
        isDefault: false,
        isSystem: false,
        authenticated: false,
        diagnostic: '',
      },
    ];
    fixture.componentRef.setInput('accountProfiles', profiles);
    fixture.detectChanges();
    await fixture.whenStable();
    component['editAccount'](profiles[0]);
    component['accountLoginMethod'] = 'sso';
    component['editAccount'](profiles[1]);
    expect(component['accountLoginMethod']).toBe('device-code');
    component['editAccount'](profiles[0]);
    expect(component['accountLoginMethod']).toBe('sso');
    fixture.componentRef.setInput(
      'accountProfiles',
      profiles.map((profile) => ({ ...profile, authenticated: true })),
    );
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component['accountLoginMethod']).toBe('sso');
    expect(component['accountDirty']()).toBe(true);
  });

  it('supports OpenCode, Pi, and Grok login methods in the account editor', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    component['selectTab']('accounts');
    component['newAccount']();
    fixture.detectChanges();
    await fixture.whenStable();

    const methods = (): string[] =>
      Array.from(
        root.querySelector<HTMLSelectElement>('[data-testid="account-login-method"]')!.options,
        (option) => option.value,
      );

    const selectAgent = async (value: string) => {
      const cliSelect = Array.from(root.querySelectorAll<HTMLLabelElement>('label'))
        .find((label) =>
          label.querySelector('span')?.textContent?.includes('CLI 类型') ||
          label.querySelector('span')?.textContent?.includes('CLI type'),
        )
        ?.querySelector<HTMLSelectElement>('select');
      expect(cliSelect).toBeTruthy();
      cliSelect!.value = value;
      cliSelect!.dispatchEvent(new Event('change'));
      fixture.detectChanges();
      await fixture.whenStable();
    };

    await selectAgent('opencode');
    expect(methods()).toEqual(['browser']);

    await selectAgent('pi');
    expect(methods()).toEqual(['interactive']);

    await selectAgent('grok');
    expect(methods()).toEqual(['browser', 'device-code']);
  });

  it('fetches available models from the provider API and shows them in the model pickers', async () => {
    const agents = TestBed.inject(AgentService);
    const fetchSpy = vi
      .spyOn(agents, 'fetchProviderModels')
      .mockImplementation(async (request) =>
        request.protocol === 'anthropic'
          ? [{ id: 'deepseek-chat-api', name: 'DeepSeek Chat (API)' }]
          : [{ id: 'deepseek-reasoner-api', name: 'DeepSeek Reasoner (API)' }],
      );

    fixture.detectChanges();
    await fixture.whenStable();
    component['selectTab']('models');
    component['newModel']();
    component['selectProvider']('DeepSeek');
    component['apiKey'] = 'sk-test-key';
    fixture.detectChanges();
    await fixture.whenStable();

    const fetchButton = root.querySelector<HTMLButtonElement>('[data-testid="fetch-provider-models"]')!;
    expect(fetchButton.disabled).toBe(false);
    fetchButton.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const claudeOptions = Array.from(
      root.querySelector<HTMLSelectElement>('[data-testid="claude-model-choice"]')!.options,
      (option) => option.value,
    );
    const codexOptions = Array.from(
      root.querySelector<HTMLSelectElement>('[data-testid="codex-model-choice"]')!.options,
      (option) => option.value,
    );
    expect(claudeOptions).toContain('deepseek-chat-api');
    expect(codexOptions).toContain('deepseek-reasoner-api');
  });

  function clickButton(label: string): void {
    const button = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
      (candidate) => candidate.textContent?.trim().includes(label),
    );
    expect(button).toBeTruthy();
    button!.click();
    fixture.detectChanges();
  }

  function labeledInput(label: string): HTMLInputElement {
    const field = Array.from(root.querySelectorAll<HTMLLabelElement>('label')).find((candidate) =>
      candidate.querySelector('span')?.textContent?.trim().includes(label),
    );
    const input = field?.querySelector<HTMLInputElement>('input');
    expect(input).toBeTruthy();
    return input!;
  }

  function setLabeledInputValue(label: string, value: string): void {
    const input = labeledInput(label);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }
});
