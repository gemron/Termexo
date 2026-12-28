import { Component, signal } from '@angular/core';

import { registerProjectLinkTranslations } from '../core/i18n/project-links.i18n';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { ExternalLinkDirective } from '../shared/external-link.directive';

registerProjectLinkTranslations();

@Component({
  selector: 'app-project-links',
  imports: [TranslatePipe, ExternalLinkDirective],
  template: `
    <nav [attr.aria-label]="'projectLinks.group' | t">
      @for (address of addresses; track address) {
        <a
          appExternalLink
          [href]="'https://' + address"
          target="_blank"
          rel="noopener noreferrer"
          (openFailed)="error.set($event)"
        >{{ address }}</a>
      }
    </nav>
    @if (error(); as message) {
      <p role="alert">{{ 'projectLinks.openFailed' | t }}: {{ message }}</p>
    }
  `,
  styles: `
    :host { min-width: 0; font-size: var(--ui-text-12); }
    nav { display: flex; flex-wrap: wrap; gap: 0 16px; }
    a {
      color: var(--text-secondary);
      line-height: 2;
      overflow-wrap: anywhere;
      text-decoration: underline;
      text-decoration-color: var(--border-strong);
      text-underline-offset: 3px;
    }
    a:hover, a:focus-visible { color: var(--accent); text-decoration-color: currentColor; }
    a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    p { margin: 0; color: var(--color-error); overflow-wrap: anywhere; }
    @media (max-width: 600px) {
      nav { column-gap: 12px; font-size: var(--ui-text-11); }
      a { line-height: 24px; }
    }
  `,
})
export class ProjectLinksComponent {
  protected readonly addresses = ['www.termexo.com', 'github.com/gemron/Termexo'];
  protected readonly error = signal<string | null>(null);
}
