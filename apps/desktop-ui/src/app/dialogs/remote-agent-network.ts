import { Component, computed, inject, input, signal } from '@angular/core';

import { TranslatePipe } from '../core/i18n/translate.pipe';
import {
  AgentNetworkMode,
  AgentNetworkStatus,
  RemoteHost,
} from '../core/models/remote-host.models';
import { RemoteHostsService } from '../core/services/remote-hosts.service';
import { IconComponent } from '../shared/icon/icon';

@Component({
  selector: 'app-remote-agent-network',
  imports: [IconComponent, TranslatePipe],
  templateUrl: './remote-agent-network.html',
  styleUrl: './remote-agent-network.scss',
})
export class RemoteAgentNetworkComponent {
  private readonly remote = inject(RemoteHostsService);
  readonly host = input.required<RemoteHost>();
  readonly status = input.required<AgentNetworkStatus>();
  readonly open = input(true);

  protected readonly expanded = signal(false);
  protected readonly mode = signal<'direct' | 'proxy'>('direct');
  protected readonly port = signal('7890');
  protected readonly validPort = computed(
    () => /^\d{1,5}$/.test(this.port()) && Number(this.port()) > 0 && Number(this.port()) <= 65535,
  );
  protected readonly pending = signal(false);
  protected readonly failed = signal(false);

  protected async change(mode: AgentNetworkMode): Promise<void> {
    if (this.pending() || (mode === 'proxy' && !this.validPort())) return;
    this.pending.set(true);
    this.failed.set(false);
    try {
      await this.remote.setAgentNetwork(
        this.host(),
        mode,
        mode === 'proxy' ? Number(this.port()) : undefined,
        !this.open(),
      );
      this.expanded.set(mode !== 'off');
    } catch {
      this.failed.set(true);
    } finally {
      this.pending.set(false);
    }
  }
}
