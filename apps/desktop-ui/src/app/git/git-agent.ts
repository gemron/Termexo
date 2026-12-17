import { Component, computed, ElementRef, inject, input, signal, viewChild } from '@angular/core';

import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { type GitTask, isGitAgent, matchesGitTask } from '../core/models/git-agent';
import type { RepositoryOverview } from '../core/models/git.models';
import { AGENT_LABELS, type Workspace } from '../core/models/workspace.models';
import { IconComponent } from '../shared/icon/icon';

const TASKS = [
  { key: 'review', icon: 'shield' },
  { key: 'message', icon: 'edit' },
  { key: 'commit', icon: 'check' },
  { key: 'pull', icon: 'arrow-down' },
  { key: 'push', icon: 'arrow-up' },
  { key: 'custom', icon: 'wrench' },
] as const;
type TaskKey = (typeof TASKS)[number]['key'];

@Component({
  selector: 'app-git-agent',
  imports: [IconComponent, TranslatePipe],
  templateUrl: './git-agent.html',
  styleUrl: './git-agent.scss',
})
export class GitAgentComponent {
  readonly workspace = input.required<Workspace>();
  readonly repository = input.required<RepositoryOverview>();
  readonly activeTerminal = input('');
  readonly send = input.required<(task: GitTask) => Promise<void>>();
  private readonly i18n = inject(I18nService);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly tasks = TASKS;
  protected readonly labels = AGENT_LABELS;
  protected readonly agents = computed(() =>
    this.workspace().terminals.filter((t) => isGitAgent(t, this.repository().root)),
  );
  protected readonly key = signal<TaskKey>('review');
  protected readonly task = signal<GitTask | null>(null);
  protected readonly instructions = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly validation = computed(() => {
    const task = this.task();
    if (!task) return '';
    if (task.workspaceId !== this.workspace().id || !matchesGitTask(task, this.repository())) {
      return this.i18n.t('git.ui.taskChanged');
    }
    if (task.agent && !this.agents().some((agent) =>
      agent.id === task.agent!.id && (agent.runtimeRevision ?? 0) === task.agent!.revision)) {
      return this.i18n.t('git.ui.agentUnavailable');
    }
    return '';
  });
  private readonly drafts = new Map<TaskKey, string>();

  protected open(): void {
    const { root, branch, head, detached } = this.repository();
    this.task.set({ root, branch, head, detached, workspaceId: this.workspace().id, agent: null, prompt: '' });
    const active = this.agents().find((t) => t.id === this.activeTerminal());
    this.selectAgent(active?.id ?? this.agents()[0]?.id ?? '');
    this.drafts.clear();
    this.choose('review');
    this.dialog().nativeElement.showModal();
  }

  protected selectAgent(id: string): void {
    const terminal = this.agents().find((agent) => agent.id === id);
    if (id && !terminal) return;
    const agent = terminal ? { id, revision: terminal.runtimeRevision ?? 0 } : null;
    this.task.update((task) => task && { ...task, agent });
    this.error.set('');
  }

  protected choose(key: TaskKey): void {
    this.key.set(key);
    this.instructions.set(this.drafts.get(key) ?? (key === 'custom' ? '' : this.i18n.t('git.ui.prompt.' + key)));
    this.error.set('');
  }

  protected edit(text: string): void {
    this.instructions.set(text);
    this.drafts.set(this.key(), text);
    this.error.set('');
  }

  protected async submit(): Promise<void> {
    const task = this.task();
    const instructions = this.instructions().trim();
    if (!task || !instructions || this.validation() || this.busy()) return;
    const dialog = this.dialog().nativeElement;
    this.busy.set(true);
    this.error.set('');
    try {
      // Keep the verified target outside the editable instruction. Encode names as data.
      const prompt = this.i18n.t('git.ui.taskScope', {
        root: JSON.stringify(task.root),
        branch: JSON.stringify(task.detached ? 'HEAD' : task.branch),
        head: task.head || 'unborn',
      }) + '\n\n' + instructions;
      await this.send()({ ...task, prompt });
      dialog.close();
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    } finally {
      this.busy.set(false);
    }
  }
}
