import { Component, computed, input, output, signal } from '@angular/core';
import '../core/i18n/about.i18n';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { writeClipboardText } from '../core/services/clipboard-text';
import { IconComponent } from '../shared/icon/icon';
import { ProjectLinksComponent } from './project-links';

@Component({
  selector: 'app-about-panel',
  imports: [IconComponent, TranslatePipe, ProjectLinksComponent],
  template: `
    <section aria-labelledby="about-name">
      <header>
        <img src="termexo-mark.svg" alt="" width="56" height="56" draggable="false" />
        <div class="identity">
          <h2 id="about-name">Termexo</h2>
          @if (version(); as number) {
            <div class="version">
              <code>v{{ number }}</code>
              <button
                type="button"
                (click)="copyVersion(number)"
                [title]="'about.copy' | t"
                [attr.aria-label]="'about.copy' | t"
              >
                <app-icon [name]="copied() === number ? 'check' : 'copy'" [size]="14" />
              </button>
            </div>
          } @else {
            <small>{{ 'about.unavailable' | t }}</small>
          }
          <small role="status">{{
            copied() === version() && version()
              ? ('about.copied' | t)
              : failed()
                ? ('about.failed' | t)
                : ''
          }}</small>
        </div>
        <button class="updates" type="button" (click)="updatesRequested.emit()">
          <app-icon name="download" [size]="14" />{{ 'update.section' | t }}
        </button>
      </header>
      <p class="intro">{{ 'about.summary' | t }}</p>
      <ul>
        @for (item of features; track item.key) {
          <li>
            <span><app-icon [name]="item.icon" [size]="17" /></span>
            <div>
              <h3>{{ 'about.' + item.key | t }}</h3>
              <p>{{ 'about.' + item.key + 'Text' | t }}</p>
            </div>
          </li>
        }
      </ul>
      <app-project-links />
    </section>
  `,
  styleUrl: './about-panel.scss',
})
export class AboutPanelComponent {
  readonly installedVersion = input.required<string>();
  readonly updatesRequested = output<void>();
  protected readonly version = computed(() =>
    this.installedVersion()
      .trim()
      .replace(/^v(?=\d)/i, ''),
  );
  protected readonly copied = signal('');
  protected readonly failed = signal(false);
  protected readonly features = [
    { key: 'projects', icon: 'folder-tree' },
    { key: 'agents', icon: 'terminal' },
    { key: 'tasks', icon: 'activity' },
  ];

  protected async copyVersion(version: string): Promise<void> {
    this.copied.set('');
    this.failed.set(false);
    try {
      await writeClipboardText(version);
      this.copied.set(version);
    } catch {
      this.failed.set(true);
    }
  }
}
