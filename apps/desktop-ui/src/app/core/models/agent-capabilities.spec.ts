import { it, expect } from 'vitest';
import { AGENT_CAPABILITIES } from './agent-capabilities';
import { resolveTerminalQuotaIds } from './terminal-quota';
import { AGENT_LABELS, type AgentType } from './workspace.models';

it('classifies every terminal against the default quota resolver', () => {
  for (const agentType of Object.keys(AGENT_LABELS) as AgentType[]) {
    const capability = AGENT_CAPABILITIES[agentType];
    const ids = resolveTerminalQuotaIds({ agentType, model: '', accountProfileId: 'login' });
    if (capability.quotaSource === 'none') expect(ids).toEqual([]);
    if (capability.quotaSource === 'account') expect(ids).toEqual(['agent:login']);
    if (capability.quotaSource === 'cli') expect(ids[0]).toContain('agent:');
    if (capability.quotaSource === 'profile') {
      expect(resolveTerminalQuotaIds({ agentType, model: '', profileId: 'p' })).toEqual(['p']);
    }
  }
});
