import type { AgentClientView } from '@agent-monitor/shared';

export function getHistoryTurns(agent: AgentClientView | null) {
  const currentTurns = agent?.messages.filter(message => message.role === 'user') ?? [];
  const pageOffset = agent?.messagePage?.userTurnOffset ?? 0;
  return {
    turns: agent?.preRestoreUserTurns ?? currentTurns,
    offset: agent?.preRestoreUserTurns ? 0 : pageOffset,
    currentTurnCount: pageOffset + currentTurns.length,
  };
}
