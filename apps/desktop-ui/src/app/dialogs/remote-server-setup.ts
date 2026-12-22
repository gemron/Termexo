import {
  afterNextRender,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  OnDestroy,
  OnInit,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslatePipe } from '../core/i18n/translate.pipe';
import '../core/i18n/remote-server-setup.i18n';
import {
  isRouterAddress,
  ServerSetupReply,
  ServerSetupRequest,
} from '../core/models/remote-host.models';
import { RemoteHostsService } from '../core/services/remote-hosts.service';
import { IconComponent } from '../shared/icon/icon';

const MIN_FREE_MIB = 75;

type Phase = Extract<ServerSetupReply, { stage: 'key' | 'plan' }>;
type Complete = Extract<ServerSetupReply, { stage: 'complete' }>;

@Component({
  selector: 'app-remote-server-setup',
  imports: [IconComponent, TranslatePipe, FormsModule],
  templateUrl: './remote-server-setup.html',
  styleUrl: './remote-server-setup.scss',
})
export class RemoteServerSetupComponent implements OnInit, OnDestroy {
  private readonly remote = inject(RemoteHostsService);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private destroyed = false;
  readonly initialAddress = input('');
  readonly back = output<void>();
  readonly working = output<boolean>();
  readonly completed = output<Complete>();

  protected readonly ip = signal('');
  protected readonly port = signal('22');
  protected readonly phase = signal<Phase | null>(null);
  protected readonly pending = signal(false);
  protected readonly error = signal('');
  protected readonly confirmed = signal(false);
  protected readonly hasPassword = signal(false);
  protected readonly create = signal(true);
  protected readonly blocked = computed(() => {
    const phase = this.phase();
    if (phase?.stage !== 'plan' || phase.operation === 'pair') return '';
    return phase.busy ? 'busy' : phase.freeMib < MIN_FREE_MIB ? 'space' : '';
  });

  ngOnInit(): void {
    this.ip.set(this.initialAddress());
    this.focus();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.release(this.phase());
  }

  private release(phase: Phase | null): void {
    if (phase) void this.remote.setupServer({ action: 'cancel', id: phase.id }).catch(() => {});
  }

  private focus(): void {
    afterNextRender(
      () => {
        if (!this.destroyed)
          this.element.nativeElement.querySelector<HTMLElement>('[data-focus]')?.focus();
      },
      { injector: this.injector },
    );
  }

  protected reset(): void {
    this.release(this.phase());
    this.phase.set(null);
    this.confirmed.set(false);
    this.hasPassword.set(false);
    this.error.set('');
    this.focus();
  }

  protected identify(): void {
    if (this.pending()) return;
    const ip = this.ip().trim();
    const port = this.port().trim();
    if (!isRouterAddress(ip) || !/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535) {
      this.error.set('address');
      return;
    }
    this.ip.set(ip);
    this.port.set(port);
    void this.run({ action: 'identify', ip, port: Number(port) });
  }

  protected inspect(input: HTMLInputElement): void {
    const phase = this.phase();
    if (
      this.pending() ||
      phase?.stage !== 'key' ||
      (!phase.known && !this.confirmed()) ||
      !input.value
    )
      return;
    const password = input.value;
    input.value = '';
    this.hasPassword.set(false);
    void this.run({ action: 'inspect', id: phase.id, fingerprint: phase.fingerprint, password });
  }

  protected apply(): void {
    const phase = this.phase();
    if (this.pending() || phase?.stage !== 'plan' || this.blocked()) return;
    void this.run({
      action: 'apply',
      id: phase.id,
      createProject: phase.project === 'missing' && this.create(),
    });
  }

  private async run(request: ServerSetupRequest): Promise<void> {
    this.pending.set(true);
    this.error.set('');
    if (request.action === 'apply') this.working.emit(true);
    try {
      const reply = await this.remote.setupServer(request);
      if (reply.stage === 'cancelled') return;
      if (reply.stage === 'complete') {
        this.phase.set(null);
        if (!this.destroyed) this.completed.emit(reply);
      } else if (this.destroyed) {
        this.release(reply);
      } else {
        this.phase.set(reply);
        this.focus();
      }
    } catch (error) {
      if (this.destroyed) return;
      this.reset();
      const code = error instanceof Error ? error.message : String(error);
      this.error.set(
        /^(address|connect|auth|changed|platform|layout|tools|directory|stopped|stale|busy|space|locked|download|hash|account|backup|start|stop|cert|token|rollback|restored|timeout|verify|save|version|conflict|open|desktop)$/.test(
          code,
        )
          ? code
          : 'script',
      );
    } finally {
      this.pending.set(false);
      if (request.action === 'apply' && !this.destroyed) this.working.emit(false);
    }
  }
}
