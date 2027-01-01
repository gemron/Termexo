import { ComponentFixture, TestBed } from '@angular/core/testing';

import { type AgentInstallation } from '../core/models/agent.models';
import {
  OpenCodeLaunchDialogComponent,
  type OpenCodeLaunchDialogValue,
} from './opencode-launch-dialog';

/**
 * The launch shell is exercised through a real form so content projection, keyboard handling and
 * the busy state are covered the way the three launch dialogs actually assemble them.
 */
const INSTALLATION: AgentInstallation = {
  agentType: 'opencode',
  installed: true,
  executablePath: 'opencode',
  version: '1.2.3',
  healthy: true,
  diagnostic: 'OpenCode 可用',
};

describe('LaunchDialogShellComponent', () => {
  let fixture: ComponentFixture<OpenCodeLaunchDialogComponent>;
  let root: HTMLElement;
  const launches: OpenCodeLaunchDialogValue[] = [];
  let cancels = 0;

  function sessionNameInput(): HTMLInputElement {
    return root.querySelector<HTMLInputElement>('.session-name-field input')!;
  }

  function pressKey(key: string, init: KeyboardEventInit = {}): void {
    sessionNameInput().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));
    fixture.detectChanges();
  }

  afterEach(() => Reflect.deleteProperty(window, '__TAURI_INTERNALS__'));

  beforeEach(async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true });
    launches.length = 0;
    cancels = 0;
    await TestBed.configureTestingModule({
      imports: [OpenCodeLaunchDialogComponent],
    }).compileComponents();
    fixture = TestBed.createComponent(OpenCodeLaunchDialogComponent);
    fixture.componentRef.setInput('installation', INSTALLATION);
    fixture.componentRef.setInput('workingDirectory', 'D:/devlop/Termexo');
    fixture.detectChanges();
    await fixture.whenStable();
    root = fixture.nativeElement as HTMLElement;
    fixture.componentInstance.launched.subscribe((value) => launches.push(value));
    fixture.componentInstance.cancelled.subscribe(() => (cancels += 1));
  });

  it('focuses the session name so the dialog is ready to type into', () => {
    expect(document.activeElement).toBe(sessionNameInput());
  });

  it('starts the session on Enter instead of forcing a trip to the button', () => {
    pressKey('Enter');

    expect(launches).toHaveLength(1);
  });

  it('leaves Enter to the IME while a candidate list is open', () => {
    pressKey('Enter', { isComposing: true });

    expect(launches).toHaveLength(0);
  });

  it('commits directory edits without launching, including after IME composition', () => {
    const dirs: string[] = [];
    fixture.componentInstance.directoryEdited.subscribe((value) => dirs.push(value));
    const field = root.querySelector<HTMLInputElement>('.launch-directory-input')!;
    expect(field.tabIndex).toBe(0);
    field.focus();
    field.value = '  D:/项目二  ';
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }),
    );
    expect(dirs).toEqual([]);
    expect(document.activeElement).toBe(field);
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(dirs).toEqual(['D:/项目二']);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('D:/项目二');
    expect(launches).toHaveLength(0);
    fixture.componentRef.setInput('workingDirectory', dirs[0]);
    fixture.detectChanges();
    field.focus();
    field.value = 'D:/third';
    field.blur();
    expect(dirs).toEqual(['D:/项目二', 'D:/third']);
    expect(launches).toHaveLength(0);
  });

  it('leaves Enter on the approval picker to its native select', () => {
    const select = root.querySelector<HTMLSelectElement>('[data-testid="approval-level-select"]')!;
    select.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(launches).toHaveLength(0);
  });

  it('keeps Escape with the candidate list when the browser reports legacy IME key 229', () => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
    Object.defineProperty(event, 'keyCode', { value: 229 });
    sessionNameInput().dispatchEvent(event);
    expect(cancels).toBe(0);
  });

  it('closes on Escape', () => {
    pressKey('Escape');

    expect(cancels).toBe(1);
  });

  it('reports the launch in progress and refuses a second one', () => {
    fixture.componentRef.setInput('launching', true);
    fixture.detectChanges();

    const start = root.querySelector<HTMLButtonElement>('footer .primary')!;
    expect(start.disabled).toBe(true);
    start.click();
    pressKey('Enter');

    expect(launches).toHaveLength(0);
  });

  it('keeps the dialog open while a launch is in flight', () => {
    fixture.componentRef.setInput('launching', true);
    fixture.detectChanges();

    pressKey('Escape');
    root
      .querySelector<HTMLDivElement>('.backdrop')!
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));

    expect(cancels).toBe(0);
  });

  it('explains why launching is blocked rather than greying the button out in silence', () => {
    fixture.componentRef.setInput('installation', {
      ...INSTALLATION,
      healthy: false,
      diagnostic: '未检测到 OpenCode',
    });
    fixture.detectChanges();

    expect(root.querySelector('footer .primary')?.getAttribute('title')).toBe('未检测到 OpenCode');
    expect(root.querySelector('#launch-blocked-reason')?.textContent?.trim()).toBe(
      '未检测到 OpenCode',
    );
    expect(root.querySelector('footer .primary')?.getAttribute('aria-describedby')).toBe(
      'launch-blocked-reason',
    );

    fixture.componentRef.setInput('installation', INSTALLATION);
    fixture.detectChanges();
    expect(root.querySelector('#launch-blocked-reason')).toBeNull();
  });

  /** A missing CLI used to leave the user to find the installer on their own. */
  it('offers the installer when the CLI is not usable', () => {
    const installs: number[] = [];
    fixture.componentInstance.installRequested.subscribe(() => installs.push(1));
    expect(root.querySelector('.install-link')).toBeNull();

    fixture.componentRef.setInput('installation', {
      ...INSTALLATION,
      installed: false,
      healthy: false,
      diagnostic: '未检测到 OpenCode',
    });
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('.install-link')!.click();
    expect(installs).toHaveLength(1);
  });

  /** Detection has not answered yet, and it is about to say the CLI is there. */
  it('does not offer native installation in a browser preview', () => {
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    fixture.componentRef.setInput('installation', {
      ...INSTALLATION,
      installed: false,
      healthy: false,
    });
    fixture.detectChanges();
    expect(root.querySelector('.install-link')).toBeNull();
  });

  it('offers nothing while detection is still running', () => {
    fixture.componentRef.setInput('installation', null);
    fixture.detectChanges();

    expect(root.querySelector('.install-link')).toBeNull();
  });
});
