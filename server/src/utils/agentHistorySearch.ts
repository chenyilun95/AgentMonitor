import type {
  Agent,
  AgentHistorySearchField,
  AgentHistorySearchResponse,
  AgentMessage,
} from '@agent-monitor/shared';

const SEARCH_FIELDS: AgentHistorySearchField[] = ['content', 'toolName', 'toolInput', 'toolResult'];
const SNIPPET_LENGTH = 240;

function matchingFields(message: AgentMessage, terms: string[]): AgentHistorySearchField[] {
  return SEARCH_FIELDS.filter(field => {
    const text = message[field]?.toLowerCase();
    return text && terms.some(term => text.includes(term));
  });
}

function snippet(text: string, terms: string[]): string {
  const normalized = text.toLowerCase();
  const positions = terms.map(term => normalized.indexOf(term)).filter(position => position >= 0);
  const firstMatch = positions.length > 0 ? Math.min(...positions) : 0;
  const start = Math.max(0, firstMatch - 60);
  const end = Math.min(text.length, start + SNIPPET_LENGTH);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

export function searchAgentHistory(
  agents: Agent[],
  query: string,
  offset = 0,
  limit = 20,
): AgentHistorySearchResponse {
  const terms = [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))];
  if (terms.length === 0) return { results: [], total: 0, agentCount: 0, offset, limit };

  const matches: Array<{ agent: Agent; message: AgentMessage }> = [];
  const matchingAgents = new Set<string>();
  for (const agent of agents) {
    for (const message of agent.messages) {
      const fields = SEARCH_FIELDS.map(field => message[field]?.toLowerCase() || '');
      if (!terms.every(term => fields.some(field => field.includes(term)))) continue;
      matches.push({ agent, message });
      matchingAgents.add(agent.id);
    }
  }
  matches.sort((first, second) => second.message.timestamp - first.message.timestamp
    || first.agent.id.localeCompare(second.agent.id)
    || first.message.id.localeCompare(second.message.id));

  return {
    results: matches.slice(offset, offset + limit).map(({ agent, message }) => ({
      agentId: agent.id,
      agentName: agent.name,
      provider: agent.config.provider,
      directory: agent.config.directory,
      messageId: message.id,
      role: message.role,
      timestamp: message.timestamp,
      snippets: matchingFields(message, terms).map(field => ({
        field,
        text: snippet(message[field]!, terms),
      })),
    })),
    total: matches.length,
    agentCount: matchingAgents.size,
    offset,
    limit,
  };
}
