import type { AgentClientView, AgentQueuedMessage } from '@agent-monitor/shared';
import { getHistoryRevision } from './historyTurns';

export function mergeQueueState(current: AgentClientView, incoming: AgentClientView) {
  const currentRevision = current.queueRevision ?? 0;
  const incomingRevision = incoming.queueRevision ?? 0;
  const latest = currentRevision === incomingRevision
    ? (current.lastActivity > incoming.lastActivity ? current : incoming)
    : (currentRevision > incomingRevision ? current : incoming);
  return {
    queuedMessages: latest.queuedMessages ?? [],
    queuePaused: latest.queuePaused,
    queueRevision: latest.queueRevision,
  };
}

export function mergeSentMessage(
  current: AgentClientView | null,
  result: { agent: AgentClientView; queuedMessage?: AgentQueuedMessage },
): AgentClientView {
  if (!current || current.id !== result.agent.id) return result.agent;
  const currentRevision = getHistoryRevision(current);
  const responseRevision = getHistoryRevision(result.agent);
  if (currentRevision > responseRevision) return current;
  if (currentRevision < responseRevision) return result.agent;

  // HTTP responses and socket deltas can arrive in either order. Retain the
  // messages already streamed while also filling any gaps from the response.
  const byId = new Map(result.agent.messages.map(message => [message.id, message]));
  for (const message of current.messages) byId.set(message.id, message);
  const messages = [...byId.values()].sort((a, b) => a.timestamp - b.timestamp);
  const queue = mergeQueueState(current, {
    ...result.agent,
    queuedMessages: result.agent.queuedMessages ?? (result.queuedMessage ? [result.queuedMessage] : []),
  });
  const queuedById = new Map(queue.queuedMessages.map(message => [message.id, message]));
  // The queue ID follows the user turn into history. A late HTTP response must
  // not put an already started turn back into the queue.
  for (const message of messages) queuedById.delete(message.id);
  const latest = current.lastActivity > result.agent.lastActivity ? current : result.agent;
  const earliest = !result.agent.messagePage ? result.agent
    : !current.messagePage ? current
      : (current.messagePage.userTurnOffset ?? 0) <= (result.agent.messagePage.userTurnOffset ?? 0) ? current : result.agent;

  return {
    ...latest,
    ...queue,
    messages,
    queuedMessages: [...queuedById.values()].sort((a, b) => a.createdAt - b.createdAt),
    messagePage: {
      ...(earliest.messagePage ?? { hasMore: false, userTurnOffset: 0, oldestMessageId: messages[0]?.id }),
      total: Math.max(current.messagePage?.total ?? 0, result.agent.messagePage?.total ?? 0, messages.length),
    },
  };
}
