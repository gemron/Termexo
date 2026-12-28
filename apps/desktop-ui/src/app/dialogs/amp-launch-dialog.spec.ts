import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AmpLaunchDialogComponent } from './amp-launch-dialog';

describe('AmpLaunchDialogComponent', () => {
  afterEach(() => vi.unstubAllGlobals());

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AmpLaunchDialogComponent],
    }).compileComponents();
  });

  async function dialog(healthy = true) {
    const fixture = TestBed.createComponent(AmpLaunchDialogComponent);
    fixture.componentRef.setInput('installation', {
      agentType: 'amp',
      healthy,
      installed: healthy,
      diagnostic: healthy ? 'Amp CLI' : 'Missing',
    });
    fixture.componentRef.setInput('workingDirectory', 'D:/Demo');
    const launch = vi.fn();
    fixture.componentInstance.launched.subscribe(launch);
    fixture.detectChanges();
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const start = root.querySelector<HTMLButtonElement>('button.primary')!;
    return { fixture, launch, root, start };
  }

  it('submits a new thread without account or permission overrides', async () => {
    const { root, launch, start, fixture } = await dialog();
    const name = root.querySelector<HTMLInputElement>('.session-name-field input')!;
    const model = root.querySelector<HTMLInputElement>('.model-field input')!;
    name.value = '  Review  ';
    model.value = '  vendor/model  ';
    for (const input of [name, model]) input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    start.click();
    expect(launch).toHaveBeenCalledWith({
      name: 'Review',
      model: 'vendor/model',
      continueLast: false,
      pickThread: false,
      approvalLevel: 'full',
    });
    expect(root.querySelector('input[type=checkbox]')).toBeNull();
  });

  it('lets the user override the default approval level before starting Amp', async () => {
    const { root, launch, start, fixture } = await dialog();
    const approval = root.querySelector<HTMLSelectElement>('[data-testid="approval-level-select"]')!;
    expect(approval.value).toBe('full');
    approval.value = 'manual';
    approval.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    start.click();
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ approvalLevel: 'manual' }));
  });

  it.each(['last', 'pick'])('drops new-thread model settings when selecting %s', async (choice) => {
    const { root, launch, start, fixture } = await dialog();
    const model = root.querySelector<HTMLInputElement>('.model-field input')!;
    model.value = 'high';
    model.dispatchEvent(new Event('input'));
    const selector = root.querySelector('select')!;
    selector.value = choice;
    selector.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(root.querySelector('.model-field')).toBeNull();
    start.click();
    expect(launch).toHaveBeenCalledWith({
      name: '',
      model: undefined,
      continueLast: choice === 'last',
      pickThread: choice === 'pick',
      approvalLevel: 'full',
    });
  });

  it('routes a missing CLI to installation and blocks repeated starts', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    const { root, launch, start, fixture } = await dialog(false);
    const install = vi.fn();
    fixture.componentInstance.installRequested.subscribe(install);
    expect(start.disabled).toBe(true);
    expect(root.textContent?.match(/Missing/g)).toHaveLength(1);
    expect(start.getAttribute('aria-describedby')).toBe('launch-blocked-reason');
    root.querySelector<HTMLButtonElement>('.install-link')!.click();
    expect(install).toHaveBeenCalledOnce();
    fixture.componentRef.setInput('installation', {
      agentType: 'amp',
      healthy: true,
      installed: true,
    });
    fixture.componentRef.setInput('launching', true);
    fixture.detectChanges();
    start.click();
    expect(launch).not.toHaveBeenCalled();
  });
});
