import { NgTemplateOutlet } from '@angular/common';
import { Component, effect, input, signal, untracked } from '@angular/core';

import { TranslatePipe } from '../core/i18n/translate.pipe';
import { AGENT_ICONS, type AgentType } from '../core/models/workspace.models';
import { IconComponent } from '../shared/icon/icon';
import type { TerminalScreenSnapshot } from './terminal-screen-snapshot';

export interface TerminalStackTab {
  readonly id: string;
  readonly title: string;
  readonly agent: AgentType;
  readonly tone: string;
  readonly current: boolean;
  readonly focused: boolean;
  /** True when this tab was ahead of the hovered tab and cycled transparently behind it. */
  readonly cycled?: boolean;
}

export interface TerminalPreviewPage {
  readonly id: string;
  readonly title: string;
  readonly agent: AgentType;
  readonly index: number;
  readonly activeIndex: number;
  readonly screen: TerminalScreenSnapshot | null;
  readonly loading: boolean;
}

interface OutgoingPreviewCard {
  readonly seq: number;
  readonly screen: TerminalScreenSnapshot | null;
  readonly reverse: boolean;
}

@Component({
  selector: 'app-terminal-card-preview',
  imports: [IconComponent, NgTemplateOutlet, TranslatePipe],
  templateUrl: './terminal-card-preview.html',
  styleUrl: './terminal-card-preview.scss',
  host: { 'aria-hidden': 'true' },
})
export class TerminalCardPreviewComponent {
  readonly page = input.required<TerminalPreviewPage>();
  readonly captureOrigin = input.required<() => TerminalScreenSnapshot | null>();

  protected readonly agentIcons = AGENT_ICONS;
  protected readonly outgoingCard = signal<OutgoingPreviewCard | null>(null);
  private lastPage?: TerminalPreviewPage;
  private transitionSeq = 0;

  constructor() {
    effect(() => {
      const page = this.page();
      untracked(() => {
        const previous = this.lastPage;
        this.lastPage = page;
        if (
          previous?.id === page.id ||
          window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ) {
          return;
        }

        // Replace any in-flight outgoing card cleanly with a fresh sequence key so rapid gliding
        // across tabs produces an unbroken, silky chain of transitions instead of dropping frames.
        const seq = ++this.transitionSeq;
        this.outgoingCard.set({
          seq,
          screen: previous ? previous.screen : this.captureOrigin()(),
          reverse: page.index < (previous?.index ?? page.activeIndex),
        });
      });
    });
  }

  protected finishDraw(event: AnimationEvent, seq: number): void {
    if (event.target === event.currentTarget && this.outgoingCard()?.seq === seq) {
      this.outgoingCard.set(null);
    }
  }
}
