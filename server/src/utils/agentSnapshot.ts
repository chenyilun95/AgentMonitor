import fs from 'fs';
import type { Agent, AgentClientView } from '../models/Agent.js';
import { normalizeUserPath } from './pathUtils.js';

const DASHBOARD_MESSAGE_PREVIEW_LIMIT = 500;

function truncateText(text: string): string {
  return text.length > DASHBOARD_MESSAGE_PREVIEW_LIMIT
    ? `${text.slice(0, DASHBOARD_MESSAGE_PREVIEW_LIMIT)}...`
    : text;
}

/**
 * Normalize persisted context window values for UI/transport safety.
 * Older data may contain cumulative tokens in `used`, which can exceed `total`.
 */
export function sanitizeAgentSnapshot(agent: Agent): Agent {
  // Logs have a dedicated paginated endpoint and are not used by the client
  // agent view. Excluding them avoids sending hundreds of KB on page entry and
  // every socket snapshot.
  const { preRestoreSnapshot, logs: _logs, ...rest } = agent;
  let result = rest as Agent;

  if (preRestoreSnapshot) {
    (result as any).preRestoreUserTurns = preRestoreSnapshot.messages
      .filter(m => m.role === 'user')
      .map(m => ({ id: m.id, content: m.content, timestamp: m.timestamp }));
  }

  if (result.config?.directory) {
    result = { ...result, config: { ...result.config, directory: normalizeUserPath(result.config.directory) } };
  }

  if (result.workspaceMode === 'direct' && result.worktreePath) {
    try {
      result = { ...result, worktreePath: fs.realpathSync(result.worktreePath) };
    } catch { /* symlink gone — keep as-is */ }
  }

  const context = result.contextWindow;
  if (!context) return result;

  const total = Number(context.total);
  const used = Number(context.used);
  if (!Number.isFinite(total) || total <= 0) {
    const { contextWindow: _drop, ...r } = result;
    return r;
  }

  const normalizedUsed = Math.min(total, Math.max(0, Number.isFinite(used) ? used : 0));
  if (normalizedUsed === used && total === context.total) {
    return result;
  }

  return {
    ...result,
    contextWindow: {
      used: Math.round(normalizedUsed),
      total: Math.round(total),
    },
  };
}

export function sanitizeAgentListSnapshot(agent: Agent): Agent {
  const safeAgent = sanitizeAgentSnapshot(agent);
  const lastMessage = safeAgent.messages.at(-1);
  const { logs: _logs, ...summary } = safeAgent;

  return {
    ...summary,
    messages: lastMessage
      ? [{
        id: lastMessage.id,
        role: lastMessage.role,
        content: truncateText(lastMessage.content || ''),
        timestamp: lastMessage.timestamp,
        toolName: lastMessage.toolName,
      }]
      : [],
    structuredOutput: undefined,
    restoredConversationSeed: undefined,
    codeSnapshots: undefined,
  };
}

export function sanitizeAgentSnapshotPage(
  agent: Agent,
  options: { messageLimit: number; beforeMessageId?: string },
): AgentClientView {
  const safeAgent = sanitizeAgentSnapshot(agent) as AgentClientView;
  const limit = Math.max(1, Math.min(Math.floor(options.messageLimit), 200));
  const beforeIndex = options.beforeMessageId
    ? safeAgent.messages.findIndex(message => message.id === options.beforeMessageId)
    : safeAgent.messages.length;
  const end = beforeIndex >= 0 ? beforeIndex : 0;
  const start = Math.max(0, end - limit);
  const messages = safeAgent.messages.slice(start, end);

  return {
    ...safeAgent,
    messages,
    messagePage: {
      hasMore: start > 0,
      total: safeAgent.messages.length,
      oldestMessageId: messages[0]?.id,
      userTurnOffset: safeAgent.messages.slice(0, start).filter(message => message.role === 'user').length,
    },
  };
}
