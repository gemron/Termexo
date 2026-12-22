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

  it('opens a closed server before sharing and only on an explicit click', async () => {
    const network = { mode: 'off', port: null, connecting: false, error: null } as const;
    await render();
    expect(find('network-quick')).toBeTruthy();
    expect(native.invoke).not.toHaveBeenCalledWith('set_remote_agent_network', expect.anything());
    snapshot = { hosts: [host], statuses: [{ ...status, open: true, network, headless: true }] };
    await click('network-quick');
    expect(native.invoke).toHaveBeenCalledWith('open_remote_host', { hostId: host.id });
    expect(native.invoke).toHaveBeenCalledWith('set_remote_agent_network', {
      request: { hostId: host.id, url: host.url, port: null, mode: 'direct', waitForWindow: true },
    });
  });

  it('opens with the selected local proxy without starting a direct connection first', async () => {
    await render();
    await click('network-expand');
    await click('network-proxy');
    const port = find('network-port') as HTMLInputElement;
    port.value = '8123';
    port.dispatchEvent(new Event('input'));
    component.detectChanges();
    const network = { mode: 'off', port: null, connecting: false, error: null } as const;
    snapshot = { hosts: [host], statuses: [{ ...status, open: true, network }] };
    await click('network-start');
    expect(
      native.invoke.mock.calls.filter(([name]) => name === 'set_remote_agent_network'),
    ).toEqual([
      [
        'set_remote_agent_network',
        {
          request: {
            hostId: host.id,
            url: host.url,
            mode: 'proxy',
            port: 8123,
            waitForWindow: true,
          },
        },
      ],
    ]);
  });

  it('does not share when the server identity changes during open', async () => {
    await render();
    snapshot = {
      hosts: [{ ...host, certificateFingerprint: pin }],
      statuses: [
        {
          ...status,
          open: true,
          network: { mode: 'off', port: null, connecting: false, error: null },
        },
      ],
    };
    await click('network-quick');
    expect(native.invoke).not.toHaveBeenCalledWith('set_remote_agent_network', expect.anything());
  });

  it('verifies a new SSH key before inspection and pairs without enabling sharing', async () => {
    const router = { ...host, url: 'https://192.168.1.1:7420/' };
    snapshot = { hosts: [router], statuses: [{ ...status, version: '0.21.9' }] };
    await render();
    expect(find('network-quick')).toBeNull();
    await click('setup-host');
    expect((find('setup-ip') as HTMLInputElement).value).toBe('192.168.1.1');
    const id = 'test-session',
      fingerprint = 'SHA256:sample';
    native.invoke.mockResolvedValueOnce({ stage: 'key', id, fingerprint, known: false });
    await click('setup-identify');
    expect(native.invoke).toHaveBeenCalledWith('remote_host_setup', {
      request: { action: 'identify', ip: '192.168.1.1', port: 22 },
    });
    const password = find('setup-password') as HTMLInputElement;
    password.value = 'fixture';
    password.dispatchEvent(new Event('input'));
    component.detectChanges();
    expect(button('setup-inspect').disabled).toBe(true);
    await click('setup-check');
    native.invoke.mockResolvedValueOnce({
      stage: 'plan',
      id,
      arch: 'aarch64',
      version: '0.21.9',
      targetVersion: '0.27.0',
      freeMib: 140,
      project: 'missing',
      busy: false,
      operation: 'upgrade',
    });
    await click('setup-inspect');
    expect(password.value).toBe('');
    expect(native.invoke).toHaveBeenCalledWith('remote_host_setup', {
      request: { action: 'inspect', id, fingerprint, password: 'fixture' },
    });
    expect((find('setup-project') as HTMLInputElement).checked).toBe(true);
    await click('setup-project');
    native.invoke.mockResolvedValueOnce({
      stage: 'complete',
      hostId: host.id,
      snapshot,
      backup: '/opt/termexo/backup-test',
    });
    await click('setup-apply');
    expect(native.invoke).toHaveBeenCalledWith('remote_host_setup', {
      request: { action: 'apply', id, createProject: false },
    });
    expect(native.invoke).toHaveBeenCalledWith('open_remote_host', { hostId: host.id });
    expect(native.invoke).not.toHaveBeenCalledWith('set_remote_agent_network', expect.anything());
    expect(component.nativeElement.textContent).toContain('/opt/termexo/backup-test');
  });

  it('blocks public IPs and allows retrying a failed SSH connection', async () => {
    await render();
    await click('setup-ssh');
    const ip = find('setup-ip') as HTMLInputElement;
    ip.value = '8.8.8.8';
    ip.dispatchEvent(new Event('input'));
    component.detectChanges();
    await click('setup-identify');
    expect(native.invoke).not.toHaveBeenCalledWith('remote_host_setup', expect.anything());
    ip.value = '192.168.1.1';
    ip.dispatchEvent(new Event('input'));
    component.detectChanges();
    native.invoke.mockRejectedValueOnce('changed');
    await click('setup-identify');
    expect(component.nativeElement.querySelector('[role="alert"]').textContent).toContain(
      'known_hosts',
    );
    expect(find('setup-password')).toBeNull();
    native.invoke.mockResolvedValueOnce({
      stage: 'key',
      id: 'retry',
      known: true,
      fingerprint: 'SHA256:test',
    });
    await click('setup-identify');
    expect(find('setup-password')).toBeTruthy();
    expect(find('setup-check')).toBeNull();
  });

  it('blocks upgrade when remote server is busy or low on space, and cancels on destroy', async () => {
    await render();
    await click('setup-ssh');
    const ip = find('setup-ip') as HTMLInputElement;
    ip.value = '192.168.1.1';
    ip.dispatchEvent(new Event('input'));
    component.detectChanges();
    native.invoke.mockResolvedValueOnce({
      stage: 'key',
      id: 'sess-block',
      known: true,
      fingerprint: 'SHA256:test',
    });
    await click('setup-identify');
    const password = find('setup-password') as HTMLInputElement;
    password.value = 'fixture';
    password.dispatchEvent(new Event('input'));
    component.detectChanges();
    native.invoke.mockResolvedValueOnce({
      stage: 'plan',
      id: 'sess-block',
      arch: 'aarch64',
      version: '0.21.9',
      targetVersion: '0.27.0',
      freeMib: 40,
      project: 'missing',
      busy: true,
      operation: 'upgrade',
    });
    await click('setup-inspect');
    expect(find('setup-apply')).toBeNull();
    expect(component.nativeElement.textContent).toContain('Stop active terminals');
    component.destroy();
    expect(native.invoke).toHaveBeenCalledWith('remote_host_setup', {
      request: { action: 'cancel', id: 'sess-block' },
    });
  });

  it('never offers sharing for a stale window, viewer, HTTP host or unsupported workbench', async () => {
    await render();
    const network = { mode: 'off', connecting: false, port: null, error: null } as const;
    for (const payload of [
      { hosts: [host], statuses: [{ ...status, network }] },
      { hosts: [host], statuses: [{ ...status, headless: false }] },
      { hosts: [host], statuses: [{ ...status, version: '0.26.9' }] },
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
