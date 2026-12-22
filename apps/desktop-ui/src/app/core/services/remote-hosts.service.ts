import { computed, inject, Injectable, signal } from '@angular/core';

import { open } from '@tauri-apps/plugin-dialog';
import { I18nService } from '../i18n/i18n.service';
import {
  AgentNetworkMode,
  RemoteAgent,
  RemoteAgentProgress,
  RemoteAgentReceipt,
  RemoteAgentTarget,
  RemoteInstallState,
  RemotePlatform,
  parseRemoteAccessLink,
  ProbeOutcome,
  ProbeRemoteHostRequest,
  RemoteHost,
  RemoteHostsSnapshot,
  RemoteHostStatus,
  SaveRemoteHostRequest,
  ServerSetupReply,
  ServerSetupRequest,
} from '../models/remote-host.models';
import { createId } from '../models/identifiers';
import { invoke, listen } from './backend-bridge';
import { isTauriRuntime } from './tauri-runtime';

const PREVIEW_STORAGE_KEY = 'termexo.preview.remote-hosts';
const REMOTE_HOSTS_CHANGED_EVENT = 'remote-hosts-changed';

@Injectable({ providedIn: 'root' })
export class RemoteHostsService {
  private readonly hostsSignal = signal<RemoteHost[]>([]);
  private readonly statusesSignal = signal<RemoteHostStatus[]>([]);
  private readonly loadingSignal = signal(false);
  private initialized = false;
  private readonly i18n = inject(I18nService);
  private readonly installStates = signal<ReadonlyMap<string, RemoteInstallState>>(new Map());
  readonly installs = this.installStates.asReadonly();

  readonly hosts = this.hostsSignal.asReadonly();
  readonly statuses = this.statusesSignal.asReadonly();
  readonly loading = this.loadingSignal.asReadonly();

  readonly statusMap = computed(() => {
    const map = new Map<string, RemoteHostStatus>();
    for (const status of this.statusesSignal()) {
      map.set(status.hostId, status);
    }
    return map;
  });

  readonly onlineCount = computed(
    () => this.statusesSignal().filter((status) => status.health === 'online').length,
  );

  readonly openCount = computed(() => this.statusesSignal().filter((status) => status.open).length);

  constructor() {
    if (isTauriRuntime()) {
      void listen<RemoteHostsSnapshot>(REMOTE_HOSTS_CHANGED_EVENT, (event) => {
        this.applySnapshot(event.payload);
      });
      void listen<RemoteAgentProgress>('remote-agent-progress', ({ payload }) => {
        const job = this.installStates().get(payload.hostId);
        if (job?.progress && job.agent === payload.agent) {
          this.setInstall(payload.hostId, { ...job, progress: payload });
        }
      });
    }
  }

  async ensureLoaded(): Promise<RemoteHostsSnapshot> {
    if (!this.initialized) {
      this.initialized = true;
      try {
        return await this.load();
      } catch (error) {
        this.initialized = false;
        throw error;
      }
    }
    return {
      hosts: this.hostsSignal(),
      statuses: this.statusesSignal(),
    };
  }

  async load(): Promise<RemoteHostsSnapshot> {
    if (!isTauriRuntime()) {
      const snapshot = this.loadPreviewSnapshot();
      this.applySnapshot(snapshot);
      return snapshot;
    }
    this.loadingSignal.set(true);
    try {
      const snapshot = await invoke<RemoteHostsSnapshot>('list_remote_hosts');
      this.applySnapshot(snapshot);
      return snapshot;
    } finally {
      this.loadingSignal.set(false);
    }
  }

  async refreshAll(): Promise<RemoteHostsSnapshot> {
    if (!isTauriRuntime()) {
      const snapshot = this.loadPreviewSnapshot();
      this.applySnapshot(snapshot);
      return snapshot;
    }
    this.loadingSignal.set(true);
    try {
      const snapshot = await invoke<RemoteHostsSnapshot>('refresh_remote_hosts');
      this.applySnapshot(snapshot);
      return snapshot;
    } finally {
      this.loadingSignal.set(false);
    }
  }

  async saveHost(request: SaveRemoteHostRequest): Promise<RemoteHostsSnapshot> {
    if (!isTauriRuntime()) {
      return this.savePreviewHost(request);
    }
    const snapshot = await invoke<RemoteHostsSnapshot>('save_remote_host', { request });
    this.applySnapshot(snapshot);
    return snapshot;
  }

  async deleteHost(hostId: string): Promise<RemoteHostsSnapshot> {
    if (!isTauriRuntime()) {
      const current = this.hostsSignal().filter((host) => host.id !== hostId);
      this.storePreviewHosts(current);
      const snapshot = this.loadPreviewSnapshot();
      this.applySnapshot(snapshot);
      return snapshot;
    }
    const snapshot = await invoke<RemoteHostsSnapshot>('delete_remote_host', { hostId });
    this.applySnapshot(snapshot);
    return snapshot;
  }

  async reorderHosts(hostIds: string[]): Promise<RemoteHostsSnapshot> {
    if (!isTauriRuntime()) {
      return { hosts: this.hostsSignal(), statuses: this.statusesSignal() };
    }
    const snapshot = await invoke<RemoteHostsSnapshot>('reorder_remote_hosts', { hostIds });
    this.applySnapshot(snapshot);
    return snapshot;
  }

  async probeHost(request: ProbeRemoteHostRequest): Promise<ProbeOutcome> {
    if (!isTauriRuntime()) {
      return {
        health: 'online',
        version: '0.12.1',
        latencyMs: 14,
        readOnly: false,
        error: null,
      };
    }
    return invoke<ProbeOutcome>('probe_remote_host', { request });
  }

  async trustCertificate(host: RemoteHost, fingerprint: string): Promise<RemoteHostsSnapshot> {
    this.requireDesktop();
    const snapshot = await invoke<RemoteHostsSnapshot>('trust_remote_host_certificate', {
      hostId: host.id,
      url: host.url,
      fingerprint,
    });
    this.applySnapshot(snapshot);
    return snapshot;
  }

  async setupServer(request: ServerSetupRequest): Promise<ServerSetupReply> {
    if (!isTauriRuntime()) throw new Error('desktop');
    const reply = await invoke<ServerSetupReply>('remote_host_setup', { request });
    if (reply.stage === 'complete') this.applySnapshot(reply.snapshot);
    return reply;
  }

  async setAgentNetwork(
    host: RemoteHost,
    mode: AgentNetworkMode,
    port?: number,
    open = false,
  ): Promise<void> {
    this.requireDesktop();
    if (open && mode !== 'off') {
      const snapshot = await this.openHost(host.id);
      if (
        !snapshot.statuses.find((s) => s.hostId === host.id)?.network ||
        !snapshot.hosts.some(
          (h) =>
            h.id === host.id &&
            h.url === host.url &&
            !h.readOnly &&
            h.certificateFingerprint === host.certificateFingerprint,
        )
      ) {
        throw new Error(this.i18n.t('remoteHosts.network.error.window'));
      }
    }
    const previous = this.statusMap().get(host.id)?.network;
    const snapshot = await invoke<RemoteHostsSnapshot>('set_remote_agent_network', {
      request: {
        hostId: host.id,
        url: host.url,
        mode,
        port: mode === 'proxy' ? port : null,
        ...(open && mode !== 'off' ? { waitForWindow: true } : {}),
      },
    });
    // A quick connection failure can reach the event listener before the initial
    // "connecting" reply. Never replace the more recent state with that reply.
    if (this.statusMap().get(host.id)?.network === previous) this.applySnapshot(snapshot);
  }

  async agentTarget(hostId: string): Promise<RemoteAgentTarget> {
    this.requireDesktop();
    return invoke<RemoteAgentTarget>('remote_agent_target', { hostId });
  }

  async choosePackage(): Promise<string | null> {
    this.requireDesktop();
    return open({
      directory: false,
      multiple: false,
      title: this.i18n.t('remoteHosts.pickPackage'),
    });
  }

  // The service owns progress so dismissing the dialog doesn't orphan a transfer.
  async installAgent(
    host: RemoteHost,
    agent: RemoteAgent,
    target: RemotePlatform,
    file: string | null,
  ): Promise<void> {
    const hostId = host.id;
    if (this.installStates().get(hostId)?.progress) {
      return;
    }
    this.setInstall(hostId, {
      agent,
      file,
      progress: { hostId, agent, phase: 'connect', bytes: 0, total: 0 },
    });
    try {
      this.requireDesktop();
      const receipt = await invoke<RemoteAgentReceipt>('install_remote_agent', {
        request: { hostId, url: host.url, agent, target, file, confirmed: true },
      });
      this.setInstall(hostId, { agent, file, receipt });
    } catch (error) {
      this.setInstall(hostId, {
        agent,
        file,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async cancelInstall(hostId: string): Promise<void> {
    const job = this.installStates().get(hostId);
    if (job?.progress && job.progress.phase !== 'install') {
      await invoke<void>('cancel_remote_agent_install', { hostId });
    }
  }

  clearInstall(hostId: string): void {
    if (!this.installStates().get(hostId)?.progress) {
      this.installStates.update((items) => {
        const next = new Map(items);
        next.delete(hostId);
        return next;
      });
    }
  }

  private setInstall(hostId: string, state: RemoteInstallState): void {
    this.installStates.update((items) => new Map(items).set(hostId, state));
  }

  private requireDesktop(): void {
    if (!isTauriRuntime()) {
      throw new Error(this.i18n.t('remoteHosts.desktopRequired'));
    }
  }

  async openHost(hostId: string): Promise<RemoteHostsSnapshot> {
    if (!isTauriRuntime()) {
      const host = this.hostsSignal().find((item) => item.id === hostId);
      if (host && typeof window !== 'undefined') {
        window.open(host.url, '_blank', 'noopener,noreferrer');
      }
      return { hosts: this.hostsSignal(), statuses: this.statusesSignal() };
    }
    const snapshot = await invoke<RemoteHostsSnapshot>('open_remote_host', { hostId });
    this.applySnapshot(snapshot);
    return snapshot;
  }

  async closeHost(hostId: string): Promise<RemoteHostsSnapshot> {
    if (!isTauriRuntime()) {
      return { hosts: this.hostsSignal(), statuses: this.statusesSignal() };
    }
    const snapshot = await invoke<RemoteHostsSnapshot>('close_remote_host', { hostId });
    this.applySnapshot(snapshot);
    return snapshot;
  }

  private applySnapshot(snapshot: RemoteHostsSnapshot): void {
    for (const old of this.hostsSignal()) {
      if (
        this.installStates().has(old.id) &&
        !snapshot.hosts.some(
          (host) =>
            host.id === old.id &&
            host.url === old.url &&
            host.certificateFingerprint === old.certificateFingerprint,
        )
      ) {
        this.clearInstall(old.id);
      }
    }
    this.hostsSignal.set(snapshot.hosts);
    this.statusesSignal.set(snapshot.statuses);
  }

  private loadPreviewSnapshot(): RemoteHostsSnapshot {
    try {
      const raw =
        typeof localStorage === 'undefined' ? null : localStorage.getItem(PREVIEW_STORAGE_KEY);
      const hosts: RemoteHost[] = raw ? (JSON.parse(raw) as RemoteHost[]) : [];
      const statuses: RemoteHostStatus[] = hosts.map((host) => ({
        hostId: host.id,
        health: 'online',
        version: '0.12.1',
        latencyMs: 12,
        checkedAt: Date.now(),
        error: null,
        open: false,
      }));
      return { hosts, statuses };
    } catch {
      return { hosts: [], statuses: [] };
    }
  }

  private savePreviewHost(request: SaveRemoteHostRequest): RemoteHostsSnapshot {
    const parsed = parseRemoteAccessLink(request.url);
    const normalizedUrl = parsed?.url ?? request.url.trim();
    const kind = parsed?.kind ?? 'lan';
    const current = [...this.hostsSignal()];
    const existingIndex = request.id ? current.findIndex((item) => item.id === request.id) : -1;
    if (existingIndex >= 0) {
      current[existingIndex] = {
        ...current[existingIndex],
        name: request.name.trim(),
        url: normalizedUrl,
        kind,
        group: request.group?.trim() || null,
        color: request.color?.trim() || null,
      };
    } else {
      current.push({
        id: createId(),
        name: request.name.trim(),
        url: normalizedUrl,
        kind,
        readOnly: false,
        group: request.group?.trim() || null,
        color: request.color?.trim() || null,
        sortOrder: current.length,
        createdAt: Date.now(),
        lastConnectedAt: null,
      });
    }
    this.storePreviewHosts(current);
    const snapshot = this.loadPreviewSnapshot();
    this.applySnapshot(snapshot);
    return snapshot;
  }

  private storePreviewHosts(hosts: RemoteHost[]): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(PREVIEW_STORAGE_KEY, JSON.stringify(hosts));
      }
    } catch {
      // Ignore storage errors in browser preview.
    }
  }
}
