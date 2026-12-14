import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  OnInit,
  signal,
} from '@angular/core';

import { TranslatePipe } from '../core/i18n/translate.pipe';
import {
  RemoteAgent,
  RemoteAgentProgress,
  RemoteAgentTarget,
  RemoteHost,
} from '../core/models/remote-host.models';
import { RemoteHostsService } from '../core/services/remote-hosts.service';
import { IconComponent } from '../shared/icon/icon';

@Component({
  selector: 'app-remote-agent-install',
  imports: [IconComponent, TranslatePipe],
  templateUrl: './remote-agent-install.html',
  styleUrl: './remote-agent-install.scss',
})
export class RemoteAgentInstallComponent implements OnInit {
  readonly host = input.required<RemoteHost>();
  private readonly remote = inject(RemoteHostsService);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly job = computed(() => this.remote.installs().get(this.host().id));
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly detail = signal<RemoteAgentTarget | null>(null);
  protected readonly agent = signal<RemoteAgent>('codex');
  protected readonly offline = signal(false);
  protected readonly file = signal<string | null>(null);
  protected readonly picking = signal(false);
  protected readonly cancelling = signal(false);
  protected readonly labels = { codex: 'Codex CLI', claude: 'Claude Code' };
  protected readonly agents = ['codex', 'claude'] as const;
  protected readonly freeMiB = computed(() => {
    const bytes = this.detail()?.availableBytes;
    return bytes == null ? null : Math.floor(bytes / (1024 * 1024));
  });
  protected readonly platform = computed(() => {
    const target = this.detail()?.target;
    if (!target) {
      return '';
    }
    const os = { linux: 'Linux', macos: 'macOS', windows: 'Windows' }[target.os];
    const arch = target.arch === 'aarch64' ? 'ARM64' : 'x64';
    return [os, arch, target.libc === 'native' ? '' : target.libc].filter(Boolean).join(' · ');
  });

  ngOnInit(): void {
    const current = this.job();
    this.agent.set(current?.agent ?? 'codex');
    this.file.set(current?.file ?? null);
    this.offline.set(!!current?.file);
    // The job may have started in a previously closed instance of this panel.
    let lastReceipt = current?.receipt;
    effect(
      () => {
        const receipt = this.job()?.receipt;
        if (receipt && receipt !== lastReceipt) {
          void this.loadTarget();
        }
        lastReceipt = receipt;
      },
      { injector: this.injector },
    );
    void this.loadTarget();
  }

  protected async loadTarget(): Promise<void> {
    this.loading.set(true);
    this.error.set('');
    try {
      this.detail.set(await this.remote.agentTarget(this.host().id));
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    } finally {
      this.loading.set(false);
      this.reveal();
    }
  }

  private reveal(): void {
    if (!this.destroyRef.destroyed) {
      afterNextRender(
        () => {
          this.element.nativeElement.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        },
        { injector: this.injector },
      );
    }
  }

  protected select(agent: RemoteAgent, offline: boolean): void {
    if (this.job()?.progress || this.picking()) {
      return;
    }
    if (agent !== this.agent()) {
      this.file.set(null);
    }
    this.agent.set(agent);
    this.offline.set(offline);
    this.reveal();
    this.error.set('');
    this.remote.clearInstall(this.host().id);
  }

  protected installed(agent: RemoteAgent): boolean {
    return this.detail()?.installed.includes(agent) || this.job()?.receipt?.agent === agent;
  }

  protected async choose(): Promise<void> {
    this.picking.set(true);
    this.error.set('');
    try {
      const selected = await this.remote.choosePackage();
      if (selected) {
        this.remote.clearInstall(this.host().id);
        this.file.set(selected);
        this.reveal();
      }
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    } finally {
      this.picking.set(false);
    }
  }

  protected async start(): Promise<void> {
    const detail = this.detail();
    const agent = this.agent();
    const host = this.host();
    const file = this.offline() ? this.file() : null;
    if (
      !detail ||
      (this.offline() && !file) ||
      this.job()?.progress ||
      host.readOnly ||
      this.picking() ||
      this.loading()
    ) {
      return;
    }
    this.error.set('');
    await this.remote.installAgent(host, agent, detail.target, file);
    this.reveal();
  }

  protected async cancel(): Promise<void> {
    this.cancelling.set(true);
    try {
      await this.remote.cancelInstall(this.host().id);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    } finally {
      this.cancelling.set(false);
    }
  }

  protected amount(progress: RemoteAgentProgress): string {
    const mib = (n: number) => (n / (1024 * 1024)).toFixed(1);
    if (progress.total > 0) {
      return (
        mib(progress.bytes) +
        ' / ' +
        mib(progress.total) +
        ' MiB · ' +
        Math.floor((progress.bytes / progress.total) * 100) +
        '%'
      );
    }
    return progress.bytes > 0 ? mib(progress.bytes) + ' MiB' : '';
  }
}
