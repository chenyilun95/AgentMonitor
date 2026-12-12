import type { AgentClientView, AgentQueuedMessage } from '@agent-monitor/shared';

export function mergeSentMessage(
  current: AgentClientView | null,
  result: { agent: AgentClientView; queuedMessage?: AgentQueuedMessage },
): AgentClientView {
  if (!current || current.id !== result.agent.id) return result.agent;
  const currentRevision = current.conversationRevision || 0;
  const responseRevision = result.agent.conversationRevision || 0;
  if (responseRevision < currentRevision) return current;
  if (responseRevision > currentRevision) return result.agent;

  // HTTP responses and socket deltas can arrive in either order. Retain the
  // messages already streamed while also filling any gaps from the response.
  const byId = new Map(result.agent.messages.map(message => [message.id, message]));
  for (const message of current.messages) byId.set(message.id, message);
  const messages = [...byId.values()].sort((a, b) => a.timestamp - b.timestamp);
  const queuedById = new Map((current.queuedMessages || []).map(message => [message.id, message]));
  for (const message of result.agent.queuedMessages || []) queuedById.set(message.id, message);
  if (result.queuedMessage) queuedById.set(result.queuedMessage.id, result.queuedMessage);
  // The queue ID follows the user turn into history. A late HTTP response must
  // not put an already started turn back into the queue.
  for (const message of messages) queuedById.delete(message.id);
  const latest = current.lastActivity > result.agent.lastActivity ? current : result.agent;

  return {
    ...latest,
    messages,
    queuedMessages: [...queuedById.values()].sort((a, b) => a.createdAt - b.createdAt),
    messagePage: current.messagePage ? {
      ...current.messagePage,
      total: Math.max(current.messagePage.total, result.agent.messagePage?.total || 0, messages.length),
    } : result.agent.messagePage,
  };
}
