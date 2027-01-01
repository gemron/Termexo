import { Component, computed, inject, input, output, signal } from '@angular/core';
import { remoteRuntimeInfo } from '../core/services/tauri-runtime';
import { ServerQueueComponent } from './server-queue';
import { FormsModule } from '@angular/forms';
import '../core/i18n/remote-read-only.i18n';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { AppStateService } from '../core/services/app-state.service';
import { TerminalPanelComponent } from '../terminal/terminal-panel';
import { LanguageSelectorComponent } from '../shared/language-selector/language-selector';
import { RemoteConnectionBadgeComponent } from './remote-connection-badge';

/** A viewing link has no editing controls or process lifecycle actions. Navigation stays local. */
@Component({
  selector: 'app-remote-read-only-view',
  imports: [ServerQueueComponent, FormsModule, TranslatePipe, TerminalPanelComponent, LanguageSelectorComponent, RemoteConnectionBadgeComponent],
  template: `
    <section class="viewer">
      <header>
        @if (phone()) {
          <button type="button" class="phone-attention" (click)="attention.emit()">{{ 'mobile.title' | t }}</button>
        }
        <strong>Termexo</strong><span class="badge">{{ 'remote.viewing' | t }}</span>
        <label>{{ 'remote.workspace' | t }}
          <select [ngModel]="state.activeWorkspace()?.id" (ngModelChange)="selectWorkspace($event)">
            @for (workspace of state.workspaces(); track workspace.id) {
              <option [value]="workspace.id">{{ workspace.name }}</option>
            }
          </select>
        </label>
        @if (standalone) { <app-server-queue /> }
        <app-remote-connection-badge /><app-language-selector />
      </header>
      <nav [attr.aria-label]="'terminal.tabs' | t">
        @for (terminal of state.activeWorkspace()?.terminals ?? []; track terminal.id) {
          <button type="button" [class.active]="selected()?.id === terminal.id"
            [title]="terminal.name" [attr.aria-pressed]="selected()?.id === terminal.id" (click)="selectedId.set(terminal.id)">
            {{ terminal.name }}
          </button>
        }
      </nav>
      @if (selected(); as terminal) {
        @for (item of [terminal]; track item.id) {
          <app-terminal-panel [session]="item" [active]="true" [visible]="visible()" />
        }
      } @else {
        <p role="status">{{ 'remote.viewingEmpty' | t }}</p>
      }
    </section>
  `,
  styles: `
    :host { display: block; height: 100dvh; color: var(--text); background: var(--surface-0); }
    .viewer { height: 100%; display: flex; flex-direction: column; min-width: 0; }
    header { display: flex; align-items: center; gap: 12px; padding: 12px 16px; flex-wrap: wrap;
      border-bottom: 1px solid var(--border); }
    label { display: flex; align-items: center; gap: 8px; margin-right: auto; }
    select, button { color: inherit; background: var(--surface-1); border: 1px solid var(--border);
      border-radius: 6px; padding: 6px 10px; max-width: 55vw; }
    .badge { color: var(--color-success); font-size: var(--ui-text-12); }
    nav { display: flex; gap: 6px; padding: 8px 12px; overflow-x: auto; flex: 0 0 auto; }
    nav {scrollbar-width:thin;overscroll-behavior-x:contain;}
    nav button { flex:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis; }
    button:focus-visible, select:focus-visible { outline:2px solid var(--accent);outline-offset:-2px; }
    @media(max-width:640px) {
      button,select {min-height:44px;min-width:44px;}
      header {gap:4px 6px;padding:calc(6px + env(safe-area-inset-top)) 10px 6px;}
      header strong {display:none;}
      header .badge {margin-inline-end:auto;}
      header app-remote-connection-badge {margin-right:0;}
      header label {order:2;min-width:0;flex:1 1 calc(100% - 110px);}
      header app-language-selector {order:4;}
      header select {flex:1;max-width:100%;min-width:44px;}
      header app-server-queue {order:3;}
      nav {padding:6px 10px;}
      nav button {max-width:min(78vw,260px);}
      .phone-attention {color:var(--accent);}
    }
    nav button.active { border-color: var(--color-primary); }
    app-terminal-panel { flex: 1; min-height: 0; display: block; }
    p { padding: 24px; color: var(--text-muted); }
  `,
})
export class RemoteReadOnlyViewComponent {
  readonly visible = input(true);
  readonly phone = input(false);
  readonly attention = output<void>();
  protected readonly standalone = !!remoteRuntimeInfo()?.headless;
  protected readonly state = inject(AppStateService);
  protected readonly selectedId = signal('');
  protected readonly selected = computed(() => {
    const terminals = this.state.activeWorkspace()?.terminals ?? [];
    return terminals.find((terminal) => terminal.id === this.selectedId()) ?? terminals[0];
  });
  protected selectWorkspace(id: string): void {
    this.state.selectWorkspace(id);
    this.selectedId.set('');
  }
}
