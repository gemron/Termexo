import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteHostsDialogComponent } from './remote-hosts-dialog';
import {
  RemoteAgentProgress,
  RemoteHost,
  RemoteHostsSnapshot,
  RemoteHostStatus,
} from '../core/models/remote-host.models';
import { RemoteHostsService } from '../core/services/remote-hosts.service';

const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  open: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: native.listen }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: native.open }));

const target = { os: 'linux', arch: 'aarch64', libc: 'musl' };
const pin = 'ab'.repeat(32);
const host: RemoteHost = {
  id: 'test-router',
  name: 'Router',
  kind: 'lan',
  url: 'https://192.0.2.10:7420/',
  group: null,
  color: null,
  sortOrder: 0,
  createdAt: 1,
  lastConnectedAt: null,
  readOnly: false,
};
const status: RemoteHostStatus = {
  hostId: host.id,
  health: 'online',
  version: '1.0',
  latencyMs: 4,
  checkedAt: 1,
  error: null,
  open: false,
};
const receipt = {
  agent: 'claude',
  version: '2.1.3 (Claude Code)',
  path: '/home/test/agents/claude/bin/claude',
  sha256: pin,
};
const online = { hosts: [host], statuses: [status] };

describe('Remote host connection and package delivery', () => {
  let component: ComponentFixture<RemoteHostsDialogComponent>;
  let snapshot: RemoteHostsSnapshot;
  let progress: (event: { payload: RemoteAgentProgress }) => void;
  let changed: (event: { payload: RemoteHostsSnapshot }) => void;
  let install: () => Promise<unknown>;

  function find(name: string): HTMLElement | null {
    return component.nativeElement.querySelector('[data-testid="' + name + '"]');
  }

  function button(name: string): HTMLButtonElement {
    const element = find(name);
    expect(element, name).toBeTruthy();
    return element as HTMLButtonElement;
  }

  async function click(name: string): Promise<void> {
    button(name).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await component.whenStable();
    component.detectChanges();
  }

  async function render(): Promise<void> {
    component = TestBed.createComponent(RemoteHostsDialogComponent);
    expect('__TAURI_INTERNALS__' in window).toBe(true);
    component.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await component.whenStable();
    component.detectChanges();
    expect(native.invoke).toHaveBeenCalledWith('refresh_remote_hosts', undefined);
    expect(TestBed.inject(RemoteHostsService).hosts().length).toBe(1);
  }

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    snapshot = online;
    install = async () => receipt;
    native.listen.mockImplementation((name, fn) => {
      if (name === 'remote-agent-progress') progress = fn;
      if (name === 'remote-hosts-changed') changed = fn;
      return Promise.resolve(() => {});
    });
    native.invoke.mockImplementation(async (name: string) => {
      switch (name) {
        case 'list_remote_hosts':
        case 'refresh_remote_hosts':
        case 'open_remote_host':
        case 'set_remote_agent_network':
          return snapshot;
        case 'trust_remote_host_certificate':
          return (snapshot = {
            hosts: [{ ...host, certificateFingerprint: pin }],
            statuses: [status],
          });
        case 'remote_agent_target':
          return { target, installed: ['codex'], availableBytes: 1024 * 1024 * 980 };
        case 'install_remote_agent':
          return install();
        case 'cancel_remote_agent_install':
          return;
        default:
          throw Error(name);
      }
    });
    TestBed.configureTestingModule({
      imports: [RemoteHostsDialogComponent],
      providers: [RemoteHostsService],
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shares only on explicit action and reflects connection and disconnect events', async () => {
    const off = { mode: 'off', connecting: false, port: null, error: null } as const;
    const opened = { ...status, open: true, network: off };
    snapshot = { hosts: [host], statuses: [opened] };
    await render();
    await click('network-expand');
    expect(find('network-port')).toBeNull();
    expect(native.invoke).not.toHaveBeenCalledWith('set_remote_agent_network', expect.anything());
    snapshot = {
      hosts: [host],
      statuses: [{ ...opened, network: { ...off, mode: 'direct', connecting: true } }],
    };
    await click('network-start');
    expect(native.invoke).toHaveBeenCalledWith('set_remote_agent_network', {
      request: { hostId: host.id, url: host.url, mode: 'direct', port: null },
    });
    expect(find('network-stop')).toBeTruthy();
    changed({
      payload: { hosts: [host], statuses: [{ ...opened, network: { ...off, mode: 'direct' } }] },
    });
    component.detectChanges();
    expect(find('network-start')).toBeNull();
    changed({
      payload: {
        hosts: [host],
        statuses: [{ ...opened, network: { ...off, error: 'disconnected' } }],
      },
    });
    component.detectChanges();
    expect(
      component.nativeElement.querySelector('app-remote-agent-network [role="alert"]'),
    ).toBeTruthy();
    await click('network-proxy');
    const port = find('network-port') as HTMLInputElement;
    for (const value of ['0', '', '65536', '1e4', 'foo:7890', '-123']) {
      port.value = value;
      port.dispatchEvent(new Event('input'));
      component.detectChanges();
      expect(button('network-start').disabled).toBe(true);
    }
    port.value = '8901';
    port.dispatchEvent(new Event('input'));
    component.detectChanges();
    snapshot = {
      hosts: [host],
      statuses: [{ ...opened, network: { ...off, mode: 'proxy', port: 8901 } }],
    };
    await click('network-start');
    expect(native.invoke).toHaveBeenCalledWith('set_remote_agent_network', {
      request: { hostId: host.id, url: host.url, mode: 'proxy', port: 8901 },
    });
    expect(component.nativeElement.textContent).toContain('127.0.0.1:8901');
    snapshot = { hosts: [host], statuses: [opened] };
    await click('network-stop');
    expect(native.invoke).toHaveBeenCalledWith('set_remote_agent_network', {
      request: { hostId: host.id, url: host.url, mode: 'off', port: null },
    });
    expect(find('network-expand')).toBeTruthy();
  });

  it('never offers sharing for a closed host, viewer, HTTP host or unsupported workbench', async () => {
    await render();
    const network = { mode: 'off', connecting: false, port: null, error: null } as const;
    for (const payload of [
      { hosts: [host], statuses: [{ ...status, network }] },
      { hosts: [{ ...host, readOnly: true }], statuses: [{ ...status, open: true, network }] },
      {
        hosts: [{ ...host, url: 'http://example.com/' }],
        statuses: [{ ...status, open: true, network }],
      },
      { hosts: [host], statuses: [{ ...status, open: true }] },
    ]) {
      changed({ payload });
      component.detectChanges();
      expect(find('network-expand')).toBeNull();
    }
  });

  it('shows both fingerprints before pinning exactly the displayed certificate and opening', async () => {
    snapshot = {
      hosts: [{ ...host, certificateFingerprint: '00'.repeat(32) }],
      statuses: [
        { ...status, health: 'untrusted-certificate', presentedFingerprint: pin, error: 'Review' },
      ],
    };
    await render();
    expect(find('remote-host-agent')).toBeNull();
    await click('remote-host-open');
    expect(find('remote-certificate-review')?.textContent).toContain('00:00:00:00');
    expect(find('remote-fingerprint')?.textContent).toBe('AB:'.repeat(32).slice(0, -1));
    expect(native.invoke).not.toHaveBeenCalledWith('open_remote_host', expect.anything());
    await click('remote-trust-open');
    expect(native.invoke).toHaveBeenCalledWith('trust_remote_host_certificate', {
      hostId: host.id,
      url: host.url,
      fingerprint: pin,
    });
    expect(native.invoke).toHaveBeenCalledWith('open_remote_host', { hostId: host.id });
    expect(find('remote-trust-open')).toBeNull();
    expect(find('remote-host-agent')).toBeTruthy();
  });

  it('invalidates an open review immediately on a different fingerprint', async () => {
    const untrusted = {
      ...status,
      health: 'untrusted-certificate' as const,
      presentedFingerprint: pin,
    };
    snapshot = { hosts: [host], statuses: [untrusted] };
    await render();
    await click('remote-host-open');
    changed({
      payload: {
        hosts: [host],
        statuses: [{ ...untrusted, presentedFingerprint: 'cc'.repeat(32) }],
      },
    });
    component.detectChanges();
    expect(find('remote-trust-open')).toBeNull();
    expect(native.invoke).not.toHaveBeenCalledWith(
      'trust_remote_host_certificate',
      expect.anything(),
    );
  });

  it('does not re-use a stored token when the address changes or offer installation to a viewer', async () => {
    snapshot = { hosts: [{ ...host, readOnly: true }], statuses: [status] };
    await render();
    expect(find('remote-host-agent')).toBeNull();
    await click('remote-host-edit');
    const url = find('remote-host-url') as HTMLInputElement;
    url.value = '192.0.2.11:7420';
    url.dispatchEvent(new Event('input'));
    component.detectChanges();
    expect(button('remote-host-save').disabled).toBe(true);
    url.value = '192.0.2.10:7420';
    url.dispatchEvent(new Event('input'));
    component.detectChanges();
    expect(button('remote-host-save').disabled).toBe(false);
  });

  it('limits local transfer to the selected native file and the discovered platform', async () => {
    await render();
    await click('remote-host-agent');
    expect(find('remote-platform')?.textContent).toBe('Linux · ARM64 · musl');
    expect(component.nativeElement.textContent).toContain('980 MiB');
    await click('remote-agent-claude');
    await click('remote-source-file');
    expect(button('remote-install-confirm').disabled).toBe(true);
    native.open.mockResolvedValueOnce(null).mockResolvedValueOnce('D:/offline/claude.tgz');
    await click('remote-choose-package');
    expect(button('remote-install-confirm').disabled).toBe(true);
    await click('remote-choose-package');
    await click('remote-install-confirm');
    expect(native.invoke).toHaveBeenCalledWith('install_remote_agent', {
      request: {
        hostId: host.id,
        url: host.url,
        agent: 'claude',
        target,
        file: 'D:/offline/claude.tgz',
        confirmed: true,
      },
    });
    expect(find('remote-install-success')?.textContent).toContain(receipt.version);
    await click('remote-agent-codex');
    expect(button('remote-install-confirm').disabled).toBe(true);
  });

  it('keeps a local retry offline if the panel was closed mid-transfer', async () => {
    await render();
    await click('remote-host-agent');
    await click('remote-agent-claude');
    await click('remote-source-file');
    native.open.mockResolvedValueOnce('D:/offline/claude.tgz');
    await click('remote-choose-package');
    let fail!: (error: string) => void;
    install = () =>
      new Promise((_, reject) => {
        fail = reject;
      });
    await click('remote-install-confirm');
    component.destroy();
    progress({
      payload: { hostId: host.id, agent: 'claude', phase: 'transfer', bytes: 1, total: 2 },
    });
    await render();
    await click('remote-host-agent');
    expect(button('remote-source-file').getAttribute('aria-pressed')).toBe('true');
    fail('retry-offline');
    await vi.waitFor(() => {
      component.detectChanges();
      expect(component.nativeElement.textContent).toContain('retry-offline');
    });
    expect(component.nativeElement.textContent).toContain('D:/offline/claude.tgz');
    install = async () => receipt;
    await click('remote-install-confirm');
    expect(
      native.invoke.mock.calls
        .filter(([name]) => name === 'install_remote_agent')
        .map(([, args]) => args.request.file),
    ).toEqual(['D:/offline/claude.tgz', 'D:/offline/claude.tgz']);
    expect(find('remote-install-success')?.textContent).toContain(receipt.version);
  });

  it('retains transfer progress on re-open, supports cancellation, and can retry a failed download', async () => {
    await render();
    await click('remote-host-agent');
    await click('remote-agent-claude');
    let fail!: (error: string) => void;
    install = () =>
      new Promise((_, reject) => {
        fail = reject;
      });
    await click('remote-install-confirm');
    expect(native.invoke).toHaveBeenCalledWith('install_remote_agent', {
      request: {
        hostId: host.id,
        url: host.url,
        agent: 'claude',
        target,
        file: null,
        confirmed: true,
      },
    });
    expect(button('remote-host-delete').disabled).toBe(true);
    component.destroy();
    progress({
      payload: { hostId: host.id, agent: 'claude', phase: 'transfer', bytes: 5, total: 10 },
    });
    await render();
    await click('remote-host-agent');
    expect(component.nativeElement.textContent).toContain('50%');
    await click('remote-cancel-install');
    expect(native.invoke).toHaveBeenCalledWith('cancel_remote_agent_install', { hostId: host.id });
    fail('cancelled-test');
    await component.whenStable();
    await vi.waitFor(() => {
      component.detectChanges();
      expect(component.nativeElement.textContent).toContain('cancelled-test');
    });
    install = async () => receipt;
    await click('remote-install-confirm');
    expect(find('remote-install-success')?.textContent).toContain(receipt.path);
  });
});
