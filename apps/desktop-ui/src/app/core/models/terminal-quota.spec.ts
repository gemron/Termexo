import { describe, expect, it } from 'vitest';

import type { AccountProfile, ModelProfile } from './agent.models';
import { CLI_NATIVE_PROFILE_ID } from './launch-model-choice';
import {
  ANTIGRAVITY_QUOTA_ID,
  GROK_QUOTA_ID,
  OPENCODE_CODEX_QUOTA_ID,
  OPENCODE_GO_QUOTA_ID,
  resolveTerminalQuotaIds,
} from './terminal-quota';
import { OPENCODE_DEFAULT_MODEL } from './workspace.models';

const MODEL_PROFILES: ModelProfile[] = [
  {
    id: 'glm-profile',
    name: 'GLM 5.2',
    provider: 'GLM',
    isDefault: false,
    hasCredential: true,
    claudeEnabled: true,
    claudeModel: 'glm-5.2[1m]',
    claudeBaseUrl: 'https://open.bigmodel.cn/api/anthropic',
    codexEnabled: true,
    codexModel: 'glm-5.2',
    codexBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
  },
  {
    id: 'anthropic-official',
    name: 'Anthropic Official',
    provider: 'Anthropic',
    isDefault: true,
    hasCredential: false,
    claudeEnabled: true,
    claudeModel: 'claude-sonnet-4',
    codexEnabled: false,
    codexModel: '',
  },
];

const ACCOUNT_PROFILES: AccountProfile[] = [
  {
    id: 'claude-system',
    name: 'System Claude',
    agentType: 'claude',
    isDefault: true,
    isSystem: true,
    authenticated: true,
    diagnostic: '',
  },
  {
    id: 'codex-work',
    name: 'Work Codex',
    agentType: 'codex',
    isDefault: true,
    isSystem: false,
    authenticated: true,
    diagnostic: '',
  },
];

describe('resolveTerminalQuotaIds', () => {
  it('returns the model profile id for a third-party compatibility provider', () => {
    expect(
      resolveTerminalQuotaIds(
        {
          agentType: 'claude',
          model: 'glm-5.2[1m]',
          profileId: 'glm-profile',
          accountProfileId: 'claude-system',
        },
        MODEL_PROFILES,
        ACCOUNT_PROFILES,
      ),
    ).toEqual(['glm-profile']);
  });

  it('returns the login account quota id for official and CLI-native sessions', () => {
    expect(
      resolveTerminalQuotaIds(
        {
          agentType: 'claude',
          model: 'claude-sonnet-4',
          profileId: 'anthropic-official',
          accountProfileId: 'claude-system',
        },
        MODEL_PROFILES,
        ACCOUNT_PROFILES,
      ),
    ).toEqual(['agent:claude-system']);

    expect(
      resolveTerminalQuotaIds(
        {
          agentType: 'codex',
          model: 'gpt-5-codex',
          profileId: CLI_NATIVE_PROFILE_ID,
          accountProfileId: undefined,
        },
        MODEL_PROFILES,
        ACCOUNT_PROFILES,
      ),
    ).toEqual(['agent:codex-work']);
  });

  it('maps OpenCode, Grok, Antigravity, and shell sessions to their expected quota ids', () => {
    expect(
      resolveTerminalQuotaIds({ agentType: 'opencode', model: 'openai/gpt-5.2-codex' }),
    ).toEqual([OPENCODE_CODEX_QUOTA_ID]);
    expect(
      resolveTerminalQuotaIds({ agentType: 'opencode', model: 'opencode-go/glm-5.2' }),
    ).toEqual([OPENCODE_GO_QUOTA_ID]);
    expect(
      resolveTerminalQuotaIds({ agentType: 'opencode', model: OPENCODE_DEFAULT_MODEL }),
    ).toEqual([OPENCODE_CODEX_QUOTA_ID, OPENCODE_GO_QUOTA_ID]);
    expect(resolveTerminalQuotaIds({ agentType: 'grok', model: 'Grok Build' })).toEqual([
      GROK_QUOTA_ID,
    ]);
    expect(resolveTerminalQuotaIds({ agentType: 'antigravity', model: 'gemini-3-pro' })).toEqual([
      ANTIGRAVITY_QUOTA_ID,
    ]);
    expect(resolveTerminalQuotaIds({ agentType: 'shell', model: '' })).toEqual([]);
  });
});
