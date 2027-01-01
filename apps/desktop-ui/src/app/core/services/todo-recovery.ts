import { signal } from '@angular/core';
import type { TodoWorkspaceSnapshot } from '../models/todo.models';
import { createId } from '../models/identifiers';

export interface RecoveredBoard {
  id: string;
  savedAt: number;
  snapshot: TodoWorkspaceSnapshot;
  volatile?: boolean;
}

/** Never restore a conflict automatically. A user can inspect and export the losing draft. */
export class TodoRecovery {
  private readonly copies = signal<RecoveredBoard[]>([]);
  readonly items = this.copies.asReadonly();
  private readonly prefix = 'termexo.recovery.v1.' + location.pathname + '.';
  private db?: Promise<IDBDatabase>;

  async load(): Promise<void> {
    try {
      const records = await this.transaction<RecoveredBoard[]>('readonly', (store) =>
        store.getAll(),
      );
      this.copies.update((items) =>
        [
          ...items,
          ...records.filter(
            (record) =>
              record.id.startsWith(this.prefix) && !items.some((item) => item.id === record.id),
          ),
        ].sort((a, b) => b.savedAt - a.savedAt),
      );
    } catch {
      // Restricted browser storage still supports recovering a copy during this session.
    }
  }

  keep(snapshot: TodoWorkspaceSnapshot): void {
    const record = { id: this.prefix + createId(), savedAt: Date.now(), snapshot };
    this.copies.update((items) => [record, ...items]);
    void this.transaction('readwrite', (store) => store.put(record)).catch(() => {
      this.copies.update((items) =>
        items.map((item) => (item.id === record.id ? { ...item, volatile: true } : item)),
      );
    });
  }

  async discard(id: string): Promise<void> {
    if (!this.copies().find((item) => item.id === id)?.volatile) {
      await this.transaction('readwrite', (store) => store.delete(id));
    }
    this.copies.update((items) => items.filter((item) => item.id !== id));
  }

  private async transaction<T>(
    mode: IDBTransactionMode,
    request: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('termexo.todo-recovery', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('copies', { keyPath: 'id' });
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const db = await this.db;
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction('copies', mode);
      const operation = request(tx.objectStore('copies'));
      tx.oncomplete = () => resolve(operation.result);
      tx.onabort = () => reject(tx.error);
    });
  }
}
