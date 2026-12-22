export type RemoteHostKind = 'lan' | 'relay';

export type RemoteHostHealth =
  | 'unknown'
  | 'probing'
  | 'online'
  | 'offline'
  | 'unauthorized'
  | 'untrusted-certificate'
  | 'incompatible';

export interface RemoteHost {
  id: string;
  name: string;
  kind: RemoteHostKind;
  /** Always ends with `/`: `http(s)://host[:port]/` or `http(s)://relay[:port]/d/<deviceId>/`. */
  url: string;
  readOnly: boolean;
  group: string | null;
  color: string | null;
  sortOrder: number;
  createdAt: number;
  lastConnectedAt: number | null;
  certificateFingerprint?: string | null;
}

export type AgentNetworkMode = 'off' | 'direct' | 'proxy';

export type ServerSetupRequest =
  | { action: 'identify'; ip: string; port: number }
  | { action: 'inspect'; id: string; fingerprint: string; password: string }
  | { action: 'apply'; id: string; createProject: boolean }
  | { action: 'cancel'; id: string };

export type ServerSetupReply =
  | { stage: 'key'; id: string; fingerprint: string; known: boolean }
  | {
      stage: 'plan';
      id: string;
      arch: string;
      version: string | null;
      targetVersion: string;
      operation: 'install' | 'upgrade' | 'pair';
      freeMib: number;
      project: 'ready' | 'missing' | 'blocked';
      busy: boolean;
    }
  | { stage: 'complete'; hostId: string; snapshot: RemoteHostsSnapshot; backup: string | null }
  | { stage: 'cancelled' };

export interface AgentNetworkStatus {
  mode: AgentNetworkMode;
  port: number | null;
  connecting: boolean;
  error: 'busy' | 'localProxy' | 'connection' | 'window' | 'upgrade' | 'disconnected' | null;
}

export interface RemoteHostStatus {
  /** Older servers only identify themselves after the authenticated handshake. */
  headless?: boolean | null;
  /** Only available for an open, controllable HTTPS Termexo Server window. */
  network?: AgentNetworkStatus | null;
  hostId: string;
  health: RemoteHostHealth;
  version: string | null;
  latencyMs: number | null;
  checkedAt: number | null;
  error: string | null;
  presentedFingerprint?: string | null;
  open: boolean;
}

export function supportsAgentSharing(version: string | null): boolean {
  const parts = /^v?(\d+)\.(\d+)(?:\.\d+)?(?:\+.*)?$/.exec(version ?? '');
  return !!parts && (Number(parts[1]) > 0 || Number(parts[2]) >= 27);
}

export function isRouterAddress(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4 || parts.some((x) => !/^(0|[1-9]\d{0,2})$/.test(x) || Number(x) > 255))
    return false;
  const [a, b] = parts.map(Number);
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

export function routerAddress(host: RemoteHost): string | null {
  if (host.kind !== 'lan' || host.readOnly || !host.url.startsWith('https://')) return null;
  const ip = /^https:\/\/([\d.]+):7420\/?$/.exec(host.url)?.[1];
  return ip && isRouterAddress(ip) ? ip : null;
}

export interface RemoteHostsSnapshot {
  hosts: RemoteHost[];
  statuses: RemoteHostStatus[];
}

export interface SaveRemoteHostRequest {
  id?: string | null;
  name: string;
  url: string;
  token?: string | null;
  group?: string | null;
  color?: string | null;
}

export interface ProbeRemoteHostRequest {
  hostId?: string | null;
  url?: string | null;
  token?: string | null;
  verifyToken?: boolean;
}

export interface ProbeOutcome {
  health: RemoteHostHealth;
  version: string | null;
  latencyMs: number | null;
  readOnly: boolean | null;
  error: string | null;
  presentedFingerprint?: string | null;
}

export type RemoteAgent = 'codex' | 'claude';
export interface RemotePlatform {
  os: 'linux' | 'macos' | 'windows';
  arch: 'aarch64' | 'x86_64';
  libc: 'gnu' | 'musl' | 'native';
}

export interface RemoteAgentTarget {
  target: RemotePlatform;
  installed: RemoteAgent[];
  availableBytes?: number | null;
}

export interface RemoteAgentProgress {
  hostId: string;
  agent: RemoteAgent;
  phase: 'connect' | 'download' | 'verify' | 'transfer' | 'install';
  bytes: number;
  total: number;
}

export interface RemoteAgentReceipt {
  agent: RemoteAgent;
  version: string;
  path: string;
  sha256: string;
}

export interface RemoteInstallState {
  agent: RemoteAgent;
  /** Session only. Reopening a failed offline job must not switch to a network download. */
  file: string | null;
  progress?: RemoteAgentProgress;
  receipt?: RemoteAgentReceipt;
  error?: string;
}

export function formatFingerprint(value: string): string {
  return (
    value
      .replace(/:/g, '')
      .toUpperCase()
      .match(/.{1,2}/g)
      ?.join(':') ?? ''
  );
}

export interface ParsedRemoteAccessLink {
  url: string;
  token: string | null;
  suggestedName: string;
  kind: RemoteHostKind;
}

const RELAY_PATH_PATTERN = /^\/d\/([a-z0-9]{26})\/?$/;

/**
 * Extracts a remote Termexo base URL, its `#token=` / `?token=` secret, and a sensible default
 * display name from a pasted access link. Returns `null` when the text is not an `http(s)` URL.
 */
export function parseRemoteAccessLink(raw: string): ParsedRemoteAccessLink | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  let parsed: URL;
  try {
    // A bare host:port in the address field defaults to HTTPS, including bracketed IPv6.
    const bare = /^(?:[a-z0-9.-]+|\[[a-f0-9:]+\]):\d{1,5}(?:[/?#]|$)/i.test(trimmed);
    parsed = new URL(bare ? 'https://' + trimmed : trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  const fragmentParams = new URLSearchParams(parsed.hash.replace(/^#/, ''));
  const queryParams = new URLSearchParams(parsed.search);
  const rawToken = fragmentParams.get('token')?.trim() || queryParams.get('token')?.trim() || null;

  const relayMatch = RELAY_PATH_PATTERN.exec(parsed.pathname);
  if (!relayMatch && parsed.pathname !== '/') {
    return null;
  }
  const kind: RemoteHostKind = relayMatch ? 'relay' : 'lan';
  const normalizedPath = relayMatch ? `/d/${relayMatch[1]}/` : '/';
  const baseUrl = `${parsed.origin}${normalizedPath}`;
  const suggestedName = relayMatch
    ? `${parsed.hostname} (${relayMatch[1].slice(0, 6)})`
    : parsed.host;

  return {
    url: baseUrl,
    token: rawToken,
    suggestedName,
    kind,
  };
}
