import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { KimiLaunchDialogComponent, type KimiLaunchDialogValue } from './kimi-launch-dialog';

describe('KimiLaunchDialogComponent', () => {
  it('emits optional model, account, continueLast, and approvalLevel when healthy', async () => {
    await TestBed.configureTestingModule({
      imports: [KimiLaunchDialogComponent],
    }).compileComponents();

    const fixture = TestBed.createComponent(KimiLaunchDialogComponent);
    fixture.componentRef.setInput('installation', {
      agentType: 'kimi',
      installed: true,
      healthy: true,
      version: '0.9.0',
      diagnostic: 'Kimi Code CLI 可用',
    });
    fixture.componentRef.setInput('accountProfiles', [
      {
        id: 'kimi-system',
        name: '系统 Kimi Code 账号',
        agentType: 'kimi',
        isDefault: true,
        isSystem: true,
        authenticated: true,
        diagnostic: '已登录',
      },
    ]);
    fixture.componentRef.setInput('workingDirectory', 'D:/dev/Termexo');
    fixture.detectChanges();

    const emitted: KimiLaunchDialogValue[] = [];
    fixture.componentInstance.launched.subscribe((value) => emitted.push(value));

    const component = fixture.componentInstance as unknown as {
      name: { set(v: string): void };
      model: { set(v: string): void };
      continueLast: { set(v: boolean): void };
      approvalLevel: { set(v: 'full' | 'auto' | 'manual'): void };
      submit(): void;
    };
    component.name.set('  Kimi review  ');
    component.model.set('  kimi-k3-pro  ');
    component.continueLast.set(true);
    component.approvalLevel.set('auto');
    component.submit();

    expect(emitted).toEqual([
      {
        name: 'Kimi review',
        model: 'kimi-k3-pro',
        accountProfileId: 'kimi-system',
        continueLast: true,
        approvalLevel: 'auto',
      },
    ]);
  });

  it('blocks launch when Kimi Code CLI is unavailable', async () => {
    await TestBed.configureTestingModule({
      imports: [KimiLaunchDialogComponent],
    }).compileComponents();

    const fixture = TestBed.createComponent(KimiLaunchDialogComponent);
    fixture.componentRef.setInput('installation', {
      agentType: 'kimi',
      installed: false,
      healthy: false,
      diagnostic: '未检测到 Kimi Code CLI，请先安装后重试。',
    });
    fixture.detectChanges();

    const emitted: KimiLaunchDialogValue[] = [];
    fixture.componentInstance.launched.subscribe((value) => emitted.push(value));

    const component = fixture.componentInstance as unknown as { submit(): void };
    component.submit();

    expect(emitted).toHaveLength(0);
  });
});
