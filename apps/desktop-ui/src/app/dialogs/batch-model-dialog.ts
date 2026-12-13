import {
  Component,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
} from '@angular/core';
import { FormsModule } from '@angular/forms';

import '../core/i18n/batch-model.i18n';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import {
  type ModelProfile,
  type NativeAgentType,
  needsCredential,
  profileModel,
  profileServes,
} from '../core/models/agent.models';
import {
  type BatchChoice,
  type BatchRequest,
  type BatchTarget,
  customBatchModel,
  matchesBatchChoice,
  safeByDefault,
  sameBatchTarget,
} from '../core/models/batch-model-switch';
import {
  CLI_NATIVE_PROFILE_ID,
  officialModelId,
  OFFICIAL_MODEL_PREFIX,
} from '../core/models/launch-model-choice';
import { AGENT_ICONS, AGENT_LABELS, TERMINAL_STATUS_META } from '../core/models/workspace.models';
import { AgentService } from '../core/services/agent.service';
import { CodexModelCatalogService } from '../core/services/codex-model-catalog.service';
import { ModelCatalogService } from '../core/services/model-catalog.service';
import { IconComponent } from '../shared/icon/icon';
import { ModalFocusDirective } from '../shared/modal-focus.directive';

type Option = { id: string; name: string };
export interface BatchProgress {
  done: number;
  total: number;
}

@Component({
  selector: 'app-batch-model-dialog',
  imports: [FormsModule, IconComponent, ModalFocusDirective, TranslatePipe],
  templateUrl: './batch-model-dialog.html',
  styleUrl: './batch-model-dialog.scss',
})
export class BatchModelDialogComponent {
  private readonly agents = inject(AgentService);
  private readonly codexCatalog = inject(CodexModelCatalogService);
  private readonly catalog = inject(ModelCatalogService);

  readonly targets = input.required<readonly BatchTarget[]>();
  readonly initialAgent = input.required<NativeAgentType>();
  readonly profiles = input.required<readonly ModelProfile[]>();
  readonly activeWorkspaceId = input<string | null | undefined>(null);
  readonly progress = input<BatchProgress | null>(null);
  readonly failures = input<ReadonlyMap<string, string>>(new Map());
  readonly notice = input('');
  readonly destinationChanged = output<void>();
  readonly readOnly = input(false);
  readonly confirmed = output<BatchRequest>();
  readonly cancelled = output<void>();

  protected readonly icons = AGENT_ICONS;
  protected readonly labels = AGENT_LABELS;
  protected readonly statuses = TERMINAL_STATUS_META;
  protected readonly official = OFFICIAL_MODEL_PREFIX;
  protected readonly agent = linkedSignal(this.initialAgent);
  protected readonly scope = signal<{ id: string; name: string } | null>(null);
  protected readonly groups = computed(() => {
    const counts = new Map<NativeAgentType, number>();
    const scope = this.scope();
    for (const {
      workspaceId,
      terminal: { agentType },
    } of this.targets()) {
      if (agentType !== 'shell' && (!scope || scope.id === workspaceId)) {
        counts.set(agentType, (counts.get(agentType) ?? 0) + 1);
      }
    }
    if (!counts.has(this.agent())) counts.set(this.agent(), 0);
    return Array.from(counts, ([agent, count]) => ({ agent, count }));
  });
  private readonly agentTargets = computed(() => {
    const active = this.activeWorkspaceId();
    return this.targets()
      .filter((t) => t.terminal.agentType === this.agent())
      .sort((a, b) => Number(b.workspaceId === active) - Number(a.workspaceId === active));
  });
  protected readonly workspaces = computed(() => {
    const options = new Map<string, { id: string; name: string; count: number }>();
    for (const { workspaceId: id, workspaceName: name } of this.agentTargets()) {
      const option = options.get(id);
      if (option) option.count++;
      else options.set(id, { id, name, count: 1 });
    }
    // A removed workspace must stay visibly selected until the user changes the scope.
    const selected = this.scope();
    if (selected && !options.has(selected.id)) options.set(selected.id, { ...selected, count: 0 });
    return Array.from(options.values());
  });
  protected readonly currentWorkspace = computed(() =>
    this.workspaces().find((w) => w.id === this.activeWorkspaceId() && w.count > 0),
  );
  protected readonly terminals = computed(() => {
    const scope = this.scope();
    return scope
      ? this.agentTargets().filter((t) => t.workspaceId === scope.id)
      : this.agentTargets();
  });
  protected readonly choice = linkedSignal({ source: this.agent, computation: () => '' });
  protected readonly custom = linkedSignal({ source: this.agent, computation: () => '' });
  protected readonly profileAgent = computed(
    () => this.agent() === 'claude' || this.agent() === 'codex',
  );
  protected readonly availableProfiles = computed(() => {
    const agent = this.agent();
    return agent === 'claude' || agent === 'codex'
      ? this.profiles()
          .filter((p) => profileServes(p, agent))
          .map((p) => ({
            id: p.id,
            name: p.name,
            model: profileModel(p, agent),
            missing: needsCredential(p, agent),
          }))
      : [];
  });
  protected readonly profile = computed(() =>
    this.availableProfiles().find((p) => p.id === this.choice()),
  );
  protected readonly invalidModel = computed(
    () => this.choice() === 'custom' && !!this.custom().trim() && !customBatchModel(this.custom()),
  );

  // Freeze consent at group selection. A background task starting while the
  // dialog is open must never turn an earlier idle checkmark into a forced restart.
  private readonly checks = linkedSignal({
    source: this.agent,
    computation: () =>
      untracked(
        () =>
          new Map(
            this.agentTargets()
              .filter((t) => safeByDefault(t.terminal))
              .map((t) => [t.terminal.id, t]),
          ),
      ),
  });
  private readonly included = computed(() =>
    this.terminals().filter((target) => {
      const before = this.checks().get(target.terminal.id);
      return before && sameBatchTarget(before, target);
    }),
  );

  // Model lists belong to an account and working directory pair, not to the
  // currently focused tab. Deduplicate identical pairs and ignore late responses.
  private readonly catalogKeys = computed(
    () => {
      if (this.agent() !== 'codex') return [];
      return [
        ...new Set(
          this.included().map(({ terminal }) =>
            JSON.stringify([terminal.accountProfileId ?? '', terminal.workingDirectory]),
          ),
        ),
      ].sort();
    },
    { equal: (a, b) => a.length === b.length && a.every((key, i) => key === b[i]) },
  );
  private readonly loadedModels = signal<Option[]>([]);
  private readonly loadedKeys = signal<readonly string[]>([]);
  // Scoped to this dialog so changing a checkbox doesn't re-run the same CLI probes.
  private readonly codexOptions = new Map<string, Option[]>();
  protected readonly loading = signal(false);
  protected readonly catalogFailed = signal(false);
  protected readonly models = computed(() =>
    this.agent() === 'claude' ? this.catalog.choices('Anthropic', 'claude') : this.loadedModels(),
  );
  protected readonly canType = computed(
    () =>
      !this.profileAgent() &&
      (this.agent() !== 'antigravity' || (!this.loading() && !this.models().length)),
  );

  constructor() {
    effect(() => {
      const selected = officialModelId(this.choice());
      if (selected && !this.loading() && !this.models().some((m) => m.id === selected)) {
        this.choice.set('');
      }
    });
    effect((onCleanup) => {
      const agent = this.agent();
      const keys = this.catalogKeys();
      this.loadedModels.set([]);
      this.catalogFailed.set(false);
      this.loading.set(false);
      if (agent !== 'antigravity' && (agent !== 'codex' || !keys.length)) return;
      let stale = false;
      onCleanup(() => {
        stale = true;
      });
      this.loading.set(true);
      const request =
        agent === 'antigravity'
          ? this.agents
              .listAntigravityModels()
              .then((models) => models.map((m) => ({ id: m.slug, name: m.displayName || m.slug })))
          : this.commonCodexModels(keys, () => stale);
      void request.then(
        (models) => {
          if (stale) return;
          this.loadedKeys.set(keys);
          this.loadedModels.set(models);
          this.loading.set(false);
        },
        () => {
          if (stale) return;
          this.catalogFailed.set(true);
          this.loading.set(false);
        },
      );
    });
  }

  private async commonCodexModels(keys: string[], stale: () => boolean): Promise<Option[]> {
    let common: Option[] | undefined;
    for (const key of keys) {
      if (stale()) return [];
      let models = this.codexOptions.get(key);
      if (!models) {
        const [account, directory] = JSON.parse(key) as [string, string];
        const catalog = await this.codexCatalog.load(account, directory);
        models = catalog.models.map((m) => ({ id: m.id, name: m.displayName || m.id }));
        this.codexOptions.set(key, models);
      }
      const ids = new Set(models.map((m) => m.id));
      common = common ? common.filter((m) => ids.has(m.id)) : models;
      if (!common.length) break;
    }
    return common ?? [];
  }

  private readonly destination = computed<BatchChoice | null>(() => {
    const agent = this.agent();
    const profile = this.profile();
    if (profile) return { agent, profileId: profile.id, model: profile.model || undefined };
    if (this.choice() === 'custom' && this.canType()) {
      const model = customBatchModel(this.custom());
      return model ? { agent, model } : null;
    }
    const id = officialModelId(this.choice());
    if (id && agent === 'codex' && this.loadedKeys() !== this.catalogKeys()) return null;
    if (id === undefined || (id && !this.models().some((m) => m.id === id))) return null;
    return {
      agent,
      profileId: this.profileAgent() ? CLI_NATIVE_PROFILE_ID : undefined,
      model: id || undefined,
    };
  });

  protected readonly rows = computed(() => {
    const destination = this.destination();
    const checked = new Set(this.included().map((t) => t.terminal.id));
    return this.terminals().map((target) => {
      const { terminal } = target;
      const same = !!destination && matchesBatchChoice(terminal, destination, this.profiles());
      const stopped = ['STOPPED', 'DISCONNECTED', 'FAILED'].includes(terminal.status);
      const busy = !stopped && !safeByDefault(terminal);
      return { target, terminal, same, stopped, busy, checked: !same && checked.has(terminal.id) };
    });
  });
  protected readonly selected = computed(() => this.rows().filter((row) => row.checked));
  protected readonly selectable = computed(() => this.rows().some((row) => !row.same));
  protected readonly retrying = computed(
    () =>
      this.failures().size > 0 &&
      this.selected().length > 0 &&
      this.selected().every((row) => this.failures().has(row.terminal.id)),
  );
  protected readonly interrupted = computed(() => this.selected().filter((row) => row.busy).length);
  protected readonly hasBusy = computed(() => this.rows().some((row) => row.busy && !row.same));
  protected readonly hasStopped = computed(() =>
    this.rows().some((row) => row.stopped && !row.same),
  );
  protected readonly allChecked = computed(() =>
    this.rows().every((row) => row.same || row.checked),
  );
  protected readonly canConfirm = computed(
    () =>
      !this.readOnly() &&
      !this.progress() &&
      !!this.destination() &&
      !this.profile()?.missing &&
      this.selected().length > 0,
  );

  protected toggle(target: BatchTarget, checked: boolean): void {
    const next = new Map(this.checks());
    if (checked) next.set(target.terminal.id, target);
    else next.delete(target.terminal.id);
    this.checks.set(next);
  }

  protected changeScope(id: string): void {
    if (this.progress() || id === (this.scope()?.id ?? '')) return;
    const next = this.workspaces().find((w) => w.id === id);
    if (id && !next) return;
    // Keep visible selections, but never carry a hidden interruption back into a wider scope.
    if (next) {
      this.checks.update(
        (checks) =>
          new Map(
            [...checks].filter(([, t]) => t.workspaceId === next.id || safeByDefault(t.terminal)),
          ),
      );
    }
    this.scope.set(next ? { id: next.id, name: next.name } : null);
  }

  protected toggleAll(): void {
    const next = new Map(this.checks());
    const clear = this.allChecked();
    for (const row of this.rows()) {
      if (clear || row.same) next.delete(row.terminal.id);
      else next.set(row.terminal.id, row.target);
    }
    this.checks.set(next);
  }

  protected confirm(): void {
    const destination = this.destination();
    if (!destination || !this.canConfirm()) return;
    this.confirmed.emit({ ...destination, targets: this.selected().map((row) => row.target) });
  }
}
