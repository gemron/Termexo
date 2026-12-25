import type { AgentLaunchSpec } from '../models/agent.models';
import type { BatchChoice, BatchTarget } from '../models/batch-model-switch';
import { CLI_NATIVE_PROFILE_ID } from '../models/launch-model-choice';
import type { AgentService } from './agent.service';

/** Keep account and launch options local to each terminal, including background workspaces. */
export function prepareModelLaunch(
  agents: AgentService,
  target: BatchTarget,
  choice: BatchChoice,
  sessionId?: string,
  initialPrompt?: string,
): Promise<AgentLaunchSpec> {
  const { terminal, workspaceId } = target;
  const shared = {
    terminalId: terminal.id,
    workspaceId,
    sessionId,
    model:
      choice.profileId && choice.profileId !== CLI_NATIVE_PROFILE_ID ? undefined : choice.model,
  };
  const account = { ...shared, accountProfileId: terminal.accountProfileId };
  const options = { ...account, autoConfirm: terminal.autoConfirm };
  switch (choice.agent) {
    case 'claude':
      return agents.prepareLaunch({
        ...options,
        profileId: choice.profileId,
        mcpProfileId: terminal.mcpProfileId,
        ...(terminal.claudePermissionMode && { claudePermissionMode: terminal.claudePermissionMode }),
        initialPrompt,
      });
    case 'codex':
      return agents.prepareCodexLaunch({ ...options, profileId: choice.profileId, initialPrompt });
    case 'antigravity':
      return agents.prepareAntigravityLaunch({
        ...shared,
        workingDirectory: terminal.workingDirectory,
        autoConfirm: terminal.autoConfirm,
        initialPrompt,
      });
    case 'opencode':
      return agents.prepareOpenCodeLaunch({ ...options, initialPrompt });
    case 'pi':
      return agents.preparePiLaunch(account);
    case 'kimi':
      return agents.prepareKimiLaunch(options);
    case 'amp':
      return agents.prepareAmpLaunch(shared);
    case 'grok':
      return agents.prepareGrokLaunch(options);
  }
}
