import { Component, computed, effect, ElementRef, inject, signal, viewChild } from '@angular/core';
import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { DIRECT_SHORTCUTS, EDITOR_SHORTCUTS, SHORTCUTS, TAB_SHORTCUTS, TOOL_SHORTCUTS, editingShortcut, shortcutKeys,
  type ShortcutDefinition } from '../core/models/workbench-shortcuts';
import { WorkbenchShortcutsService } from '../core/services/workbench-shortcuts.service';
import { IconComponent } from '../shared/icon/icon';

@Component({
  selector: 'app-shortcuts-panel',
  imports: [TranslatePipe, IconComponent],
  template: `
    <header>
      <h3>{{ 'keys.title' | t }}</h3>
      <button class="btn btn-ghost btn-sm" type="button" [disabled]="!changed()"
        (click)="bindings.reset(); cancel()"><app-icon name="refresh" [size]="13" />{{ 'keys.resetAll' | t }}</button>
    </header>
    <p>{{ 'keys.help' | t }}</p>
    @if (bindings.storageFailed()) { <p role="alert">{{ 'keys.storage' | t }}</p> }
    @for (group of groups; track group.title) {
      <section>
        <h4>{{ group.title | t }}</h4>
        <div class="key-list">
          @for (def of group.items; track def.id) {
            @let active = recording() === def.id;
            @let keys = bindings.bindings()[def.id];
            @let name = label(def);
            <div class="shortcut" [class.recording]="active" [attr.data-shortcut]="def.id">
              <span>{{ name }}</span>
              <button type="button" class="capture" [attr.aria-pressed]="active"
                [attr.aria-label]="name + ' · ' + (active ? ('keys.press' | t) : (keys || ('keys.none' | t)))"
                [title]="(active ? 'keys.cancel' : 'keys.record') | t"
                (click)="toggle(def.id, $event)" (keydown)="capture(def, $event)" (blur)="cancel()">
                @if (active) { {{ 'keys.press' | t }} }
                @else if (!keys) { {{ 'keys.none' | t }} }
                @else {
                  @for (key of keys.split('+'); track $index) { <kbd>{{ key }}</kbd> }
                }
              </button>
              <button type="button" class="icon-action" [disabled]="!keys"
                [attr.aria-label]="('keys.clear' | t) + ' · ' + name" [title]="'keys.clear' | t"
                (click)="assign(def, '')"><app-icon name="x" [size]="14" /></button>
              <button type="button" class="icon-action" [disabled]="keys === def.keys"
                [attr.aria-label]="('keys.reset' | t) + ' · ' + name" [title]="('keys.reset' | t) + ' · ' + def.keys"
                (click)="assign(def, def.keys)"><app-icon name="refresh" [size]="13" /></button>
              @if (error()?.id === def.id) {
                <small #bindingError role="alert">{{ error()?.text }}</small>
              } @else if (!active && editingShortcut(keys)) {
                <small class="key-scope" role="status">{{ 'keys.editScope' | t }}</small>
              } @else if (!active && group.title !== 'keys.editor' && terminalShortcut(keys)) {
                <small class="key-scope" role="status">{{ 'keys.terminalScope' | t }}</small>
              }
            </div>
          }
        </div>
      </section>
    }
  `,
  styles: `
    :host { display: block; container-type: inline-size; color: var(--text); }
    header { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; }
    h3, h4, p { margin: 0; }
    h3 { font-size: var(--ui-text-15); }
    h4 { font-size: var(--ui-text-12); margin: 17px 0 7px; }
    p, small { font-size: var(--ui-text-12); line-height: 1.6; color: var(--text-secondary); }
    p { margin-top: 5px; }
    [role=alert] { color: var(--color-warning); grid-column: 1 / -1; scroll-margin-block: 10px; }
    .key-list { border: 1px solid var(--border); border-radius: var(--radius-field); background: var(--surface-inset); }
    .shortcut { display: grid; grid-template-columns: minmax(0, 1fr) auto 30px 30px; gap: 4px;
      align-items: center; padding: 6px 10px; font-size: var(--ui-text-12); overflow-wrap: anywhere; }
    .shortcut + .shortcut { border-top: 1px solid var(--border); }
    .shortcut.recording { background: color-mix(in srgb, var(--accent) 7%, transparent); }
    .shortcut button { border-radius: var(--radius-field); min-height: 30px; color: var(--text-secondary);
      border: 1px solid transparent; background: transparent; cursor: pointer; display: flex;
      align-items: center; justify-content: center; gap: 4px; }
    .shortcut button:disabled { opacity: .32; cursor: default; }
    .shortcut button:enabled:is(:hover,:focus-visible), .recording .capture {
      color: var(--accent); border-color: var(--border-strong); background: var(--surface-2); }
    .recording .capture { border-color: var(--accent); padding-inline: 12px; }
    kbd { padding: 2px 6px; border: 1px solid var(--border-strong); border-bottom-width: 2px;
      border-radius: 5px; font-size: var(--ui-text-11); color: var(--text); background: var(--surface-2); }
    .capture { flex-wrap: wrap; max-width: min(44cqi, 240px); }
    .key-scope { grid-column: 1 / -1; line-height: 1.45; }
    @container (max-width: 420px) {
      .shortcut { grid-template-columns: minmax(0, 1fr) 34px 34px; padding-block: 10px; }
      .shortcut > span { grid-column: 1 / -1; }
      .shortcut .capture { justify-content: start; padding-inline: 0; max-width: 100%; }
      .shortcut button { min-height: 34px; }
    }
  `,
})
export class ShortcutsPanelComponent {
  protected readonly bindings = inject(WorkbenchShortcutsService);
  protected readonly editingShortcut = editingShortcut;
  protected terminalShortcut(keys: string): boolean {
    return /^(Ctrl|Meta)\+(Shift\+)?W$/.test(keys);
  }
  private readonly i18n = inject(I18nService);
  protected readonly groups = [
    { title: 'keys.tools', items: TOOL_SHORTCUTS },
    { title: 'keys.editor', items: EDITOR_SHORTCUTS },
    { title: 'keys.tabs', items: TAB_SHORTCUTS },
    { title: 'keys.direct', items: DIRECT_SHORTCUTS },
  ];
  protected readonly changed = computed(() => SHORTCUTS.some(def => this.bindings.bindings()[def.id] !== def.keys));
  protected readonly recording = signal('');
  protected readonly error = signal<{ id: string; text: string } | null>(null);
  private readonly bindingError = viewChild<ElementRef<HTMLElement>>('bindingError');

  constructor() {
    effect(() => {
      if (this.error()) this.bindingError()?.nativeElement.scrollIntoView?.({ block: 'nearest' });
    });
  }

  protected label(def: ShortcutDefinition): string {
    return this.i18n.t(def.label, def.command.action === 'selectTab' ? { number: def.command.index + 1 } : {});
  }

  protected toggle(id: string, event: MouseEvent): void {
    (event.currentTarget as HTMLElement).focus();
    this.error.set(null);
    this.recording.update(current => current === id ? '' : id);
  }

  protected cancel(): void {
    this.recording.set('');
    this.error.set(null);
  }

  protected capture(def: ShortcutDefinition, event: KeyboardEvent): void {
    if (this.recording() !== def.id) return;
    if (event.isComposing || event.keyCode === 229 || event.getModifierState('AltGraph')) return;
    if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') return this.cancel();
    if (event.repeat || ['Control', 'Shift', 'Meta', 'Alt', 'AltGraph'].includes(event.key)) return;
    const keys = shortcutKeys(event);
    if (!keys) this.error.set({ id: def.id, text: this.i18n.t('keys.invalid') });
    else this.assign(def, keys);
  }

  protected assign(def: ShortcutDefinition, keys: string): void {
    const conflict = this.bindings.assign(def.id, keys);
    if (!conflict) return this.cancel();
    const other = SHORTCUTS.find(item => item.id === conflict);
    this.error.set({ id: def.id, text: other
      ? this.i18n.t('keys.taken', { name: this.label(other) })
      : this.i18n.t(conflict === 'editorReserved' ? 'keys.editorReserved' : 'keys.invalid') });
  }
}
