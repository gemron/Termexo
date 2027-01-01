import { Injectable } from '@angular/core';

import type { TodoWorkspaceSnapshot } from '../models/todo.models';
import { invoke, listen, type UnlistenFn } from './backend-bridge';
import { hasBackend, runtimeClientId } from './tauri-runtime';

export type StoredTodoBoard = TodoWorkspaceSnapshot | { workspaceId: string; unavailable: true };

export interface DeliveryRequest {
  operationId: string;
  workspaceId: string;
  taskId: string;
  terminalId: string;
  runtimeRevision: number;
  contentHash: string;
  expectedRevision?: number;
}

export type OpenDelivery = Omit<DeliveryRequest, 'contentHash' | 'expectedRevision'> & {
  createdAt: number;
  state: 'claimed' | 'unconfirmed';
};

export type ClaimResult =
  { kind: 'claimed'; createdAt: number } | { kind: 'busy' | 'duplicate' | 'conflict' };

export type BoardWrite =
  | { kind: 'saved'; revisions: number[] }
  | {
      kind: 'conflict';
      workspaceId: string;
      snapshot: TodoWorkspaceSnapshot | null;
      revision: number;
    };

export interface TodoSnapshotChange {
  revision?: number;
  workspaceId: string;
  snapshot: TodoWorkspaceSnapshot | null;
}

@Injectable({ providedIn: 'root' })
export class TodoRepository {
  private legacy = false;

  /** Only a missing command on a previous host can disable registration. Never downgrade on I/O errors. */
  private async registered<T>(
    command: string,
    args: Record<string, unknown>,
    fallback: T,
  ): Promise<T> {
    if (!hasBackend() || this.legacy) return fallback;
    try {
      return await invoke<T>(command, args);
    } catch (error) {
      if (
        !/unknown command|command .+ not found|command not found|该命令不支持远程调用/i.test(
          String(error),
        )
      )
        throw error;
      console.debug('Host has no task delivery registry', command);
      this.legacy = true;
      return fallback;
    }
  }

  claim(delivery: DeliveryRequest): Promise<ClaimResult> {
    return this.registered<ClaimResult>(
      'claim_todo_delivery',
      { delivery },
      { kind: 'claimed', createdAt: Date.now() },
    );
  }

  settle(operationId: string, state: 'failed' | 'delivered' | 'unconfirmed'): Promise<boolean> {
    return this.registered('settle_todo_delivery', { operationId, state }, true);
  }

  openDeliveries(): Promise<OpenDelivery[]> {
    return this.registered<OpenDelivery[]>('list_open_todo_deliveries', {}, []);
  }

  enabled(): boolean {
    return hasBackend();
  }

  list(): Promise<StoredTodoBoard[]> {
    return invoke('list_todo_snapshots', { allowPartial: true, withRevision: true });
  }

  save(snapshot: TodoWorkspaceSnapshot, expectedRevision = 0): Promise<BoardWrite | void> {
    return invoke('save_todo_snapshot', {
      snapshot,
      expectedRevision,
      originId: runtimeClientId(),
    });
  }

  saveBatch(
    boards: { snapshot: TodoWorkspaceSnapshot; expectedRevision: number }[],
    confirmedOperationId?: string,
  ): Promise<BoardWrite> {
    return invoke('save_todo_boards', {
      boards,
      originId: runtimeClientId(),
      confirmedOperationId,
    });
  }

  hasDeliveryRegistry(): boolean {
    return this.enabled() && !this.legacy;
  }

  delete(workspaceId: string): Promise<void> {
    return invoke('delete_todo_snapshot', { workspaceId, originId: runtimeClientId() });
  }

  async watch(
    onChange: (change: TodoSnapshotChange) => void,
    onInterrupted?: () => void,
  ): Promise<UnlistenFn> {
    const snapshots = await listen<TodoSnapshotChange & { originId?: string | null }>(
      'todo-snapshot-changed',
      (event) => {
        if (event.payload.originId !== runtimeClientId()) onChange(event.payload);
      },
    );
    if (!onInterrupted) return snapshots;
    try {
      const interruptions = await listen('todo-delivery-interrupted', onInterrupted);
      return () => {
        snapshots();
        interruptions();
      };
    } catch (error) {
      snapshots();
      throw error;
    }
  }
}
