import {
  type AccountProfile,
  isAccountAgentType,
  isNativeModel,
  type ModelProfile,
  resolveAccountProfileId,
} from './agent.models';
import { CLI_NATIVE_PROFILE_ID } from './launch-model-choice';
import type { TerminalSession } from './workspace.models';

/** Prefix the backend attaches to signed-in CLI account quota IDs. */
export const ACCOUNT_QUOTA_PREFIX = 'agent:';
export const OPENCODE_CODEX_QUOTA_ID = `${ACCOUNT_QUOTA_PREFIX}opencode:codex`;
export const OPENCODE_GO_QUOTA_ID = `${ACCOUNT_QUOTA_PREFIX}opencode:go`;
export const GROK_QUOTA_ID = `${ACCOUNT_QUOTA_PREFIX}grok`;
export const ANTIGRAVITY_QUOTA_ID = `${ACCOUNT_QUOTA_PREFIX}antigravity`;

/** Explanations the backend writes for an allowance it cannot show, and their i18n keys. */
export const QUOTA_DIAGNOSTIC_KEYS: Readonly<Record<string, string>> = {
  'Claude Code is using your own status line, so Termexo cannot read the allowance from it.':
    'quota.diagnostic.ownStatusLine',
  'No allowance reported yet. It appears after Claude Code answers in a Termexo terminal (Pro and Max plans).':
    'quota.diagnostic.noAllowanceYet',
};

/** Translates known backend quota diagnostic strings into the active UI language. */
export function localizeQuotaDiagnostic(
  text: string,
  translate: (key: string) => string,
): string {
  const key = QUOTA_DIAGNOSTIC_KEYS[text];
  return key ? translate(key) : text;
}

/**
 * Resolves the `ProviderQuota.profileId` values that a terminal actually consumes.
 *
 * Official CLI sessions spend the signed-in account subscription (`agent:<accountId>`),
 * compatibility providers spend the model profile's API key (`<profileId>`), and CLI-native
 * tools (OpenCode, Grok, Antigravity) map onto their dedicated backend quota IDs.
 */
export function resolveTerminalQuotaIds(
  terminal: Pick<TerminalSession, 'agentType' | 'model' | 'profileId' | 'accountProfileId'>,
  modelProfiles: readonly ModelProfile[] = [],
  accountProfiles: readonly AccountProfile[] = [],
): string[] {
  if (terminal.agentType === 'shell') {
    return [];
  }

  const ids = new Set<string>();
  const addProfileId = (id?: string): void => {
    if (id && id !== CLI_NATIVE_PROFILE_ID) {
      ids.add(id);
    }
  };
  const addAccountQuotaId = (accountId?: string): void => {
    if (accountId) {
      ids.add(`${ACCOUNT_QUOTA_PREFIX}${accountId}`);
    }
  };

  const effectiveAccountId =
    isAccountAgentType(terminal.agentType) && accountProfiles.length > 0
      ? (resolveAccountProfileId(accountProfiles, terminal.agentType, terminal.accountProfileId) ??
        terminal.accountProfileId)
      : terminal.accountProfileId;
  const effectiveAccount = effectiveAccountId
    ? accountProfiles.find(
        (profile) => profile.id === effectiveAccountId && profile.agentType === terminal.agentType,
      )
    : undefined;
  const customAccountId =
    effectiveAccount && !effectiveAccount.isSystem ? effectiveAccount.id : undefined;

  if (terminal.agentType === 'opencode') {
    const codexId = customAccountId
      ? `${ACCOUNT_QUOTA_PREFIX}${customAccountId}:codex`
      : OPENCODE_CODEX_QUOTA_ID;
    const goId = customAccountId
      ? `${ACCOUNT_QUOTA_PREFIX}${customAccountId}:go`
      : OPENCODE_GO_QUOTA_ID;
    const model = terminal.model.trim().toLowerCase();
    if (model.startsWith('openai/')) {
      ids.add(codexId);
    } else if (model.startsWith('opencode-go/')) {
      ids.add(goId);
    } else {
      // OpenCode resolves an omitted or unknown provider itself, so either subscription may pay.
      ids.add(codexId);
      ids.add(goId);
    }
    return [...ids];
  }

  if (terminal.agentType === 'grok') {
    ids.add(customAccountId ? `${ACCOUNT_QUOTA_PREFIX}${customAccountId}` : GROK_QUOTA_ID);
    return [...ids];
  }

  if (terminal.agentType === 'antigravity') {
    ids.add(ANTIGRAVITY_QUOTA_ID);
    addProfileId(terminal.profileId);
    return [...ids];
  }

  if (terminal.agentType === 'pi' || terminal.agentType === 'kimi' || terminal.agentType === 'amp') {
    addProfileId(terminal.profileId);
    return [...ids];
  }

  if (terminal.agentType === 'claude' || terminal.agentType === 'codex') {
    if (terminal.profileId === CLI_NATIVE_PROFILE_ID) {
      addAccountQuotaId(effectiveAccountId);
      return [...ids];
    }

    const activeProfile = terminal.profileId
      ? modelProfiles.find((profile) => profile.id === terminal.profileId)
      : undefined;
    if (activeProfile) {
      if (isNativeModel(activeProfile, terminal.agentType)) {
        // Official models spend the subscription belonging to the login account selected for this
        // terminal, not an API-key allowance attached to the model profile.
        addAccountQuotaId(effectiveAccountId);
      } else {
        // Compatibility providers authenticate with the model profile's own API key.
        addProfileId(activeProfile.id);
      }
      return [...ids];
    }
  }

  // Keep restored legacy terminals useful when their old model profile no longer exists.
  addProfileId(terminal.profileId);
  if (terminal.agentType === 'claude' || terminal.agentType === 'codex') {
    addAccountQuotaId(effectiveAccountId);
  }
  return [...ids];
}
