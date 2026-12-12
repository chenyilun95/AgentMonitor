import type { AgentClientView } from '@agent-monitor/shared';

// Both revision names have shipped independently. Honor either persisted value
// while the server keeps them in sync on subsequent history changes.
export function getHistoryRevision(agent: { historyRevision?: number; conversationRevision?: number } | null | undefined): number {
  return Math.max(agent?.historyRevision ?? 0, agent?.conversationRevision ?? 0);
}

export function getHistoryTurns(agent: AgentClientView | null) {
  const currentTurns = agent?.messages.filter(message => message.role === 'user') ?? [];
  const pageOffset = agent?.messagePage?.userTurnOffset ?? 0;
  return {
    turns: agent?.preRestoreUserTurns ?? currentTurns,
    offset: agent?.preRestoreUserTurns ? 0 : pageOffset,
    currentTurnCount: pageOffset + currentTurns.length,
  };
}
