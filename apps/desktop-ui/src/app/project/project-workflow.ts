import { Component, computed, inject, input, output, viewChild } from '@angular/core';
import { I18nService } from '../core/i18n/i18n.service';
import type { TodoTask } from '../core/models/todo.models';
import { AGENT_LABELS, type Workspace } from '../core/models/workspace.models';
import { runtimeMode } from '../core/services/tauri-runtime';
import { TodoService } from '../core/services/todo.service';
import { WorkflowShelfComponent, type DraftRequest } from '../workflows/workflow-shelf';
import type { LocalSource } from '../workflows/workflow-package';
import { approvedTask } from './task-acceptance';
import { saveLocalDocument } from './local-document';

@Component({
  selector: 'app-project-workflow',
  imports: [WorkflowShelfComponent],
  styles: [':host{display:contents}'],
  template: `<workflow-shelf
    [zh]="i18n.locale() === 'zh-CN'"
    [sources]="sources()"
    [targets]="projects()"
    [agents]="agents"
    [draft]="create"
    [save]="save"
    (taskRequested)="taskRequested.emit($event)"
  />`,
})
export class ProjectWorkflowComponent {
  readonly workspace = input.required<Workspace>();
  readonly taskRequested = output<string>();
  protected readonly i18n = inject(I18nService);
  private readonly todos = inject(TodoService);
  private readonly shelf = viewChild(WorkflowShelfComponent);
  protected readonly agents = (Object.keys(AGENT_LABELS) as (keyof typeof AGENT_LABELS)[])
    .filter((key): key is TodoTask['agentType'] => key !== 'shell')
    .map((id) => ({ id, label: AGENT_LABELS[id] }));
  protected readonly projects = computed(() => {
    const w = this.workspace();
    if (this.todos.unavailableBoards().has(w.id)) return [];
    return this.todos
      .projectsFor(w.id)
      .filter((p) => p.workspaceId === w.id)
      .map((p) => ({
        id: p.id,
        caption: p.name,
        label: p.name + ' · ' + (p.path || w.projectPath),
      }));
  });
  protected readonly sources = computed<LocalSource[]>(() => {
    const id = this.workspace().id;
    if (this.todos.unavailableBoards().has(id)) return [];
    return this.todos
      .tasksFor(id)
      .filter((t) => t.workspaceId === id && approvedTask(t))
      .sort((a, b) => b.verifiedAt! - a.verifiedAt!)
      .map((t) => ({
        id: t.id + '@' + t.verifiedAt,
        label: t.title,
        workflow: 'implement_verify_review',
        criteria: t.acceptanceCriteria.trim() ? [t.acceptanceCriteria] : [],
      }));
  });
  allowLeave() {
    return this.shelf()?.allowLeave() ?? true;
  }
  protected readonly save = async (json: string) =>
    saveLocalDocument('termexo-workflow.json', json, 'json');
  protected readonly create = async ({ task, target, agent }: DraftRequest) => {
    const id = this.workspace().id;
    const chosen = this.agents.find((a) => a.id === agent);
    if (runtimeMode() === 'remote' || !chosen || !this.projects().some((p) => p.id === target))
      throw new Error('scope');
    const inserted = this.todos.createTask(id, {
      projectId: target,
      title: task.title,
      description: task.description,
      acceptanceCriteria: task.acceptance,
      priority: 'medium',
      workingDirectory: '',
      profileId: '',
      modelName: '',
      agentType: chosen.id,
    });
    if (!inserted || inserted.stage !== 'todo') throw new Error('draft');
    await this.todos.flush();
    return inserted.id;
  };
}
