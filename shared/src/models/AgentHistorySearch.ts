import type { AgentMessage, AgentProvider } from './Agent.js';

export type AgentHistorySearchField = 'content' | 'toolName' | 'toolInput' | 'toolResult';

export interface AgentHistorySearchHit {
  agentId: string;
  agentName: string;
  provider: AgentProvider;
  directory: string;
  messageId: string;
  role: AgentMessage['role'];
  timestamp: number;
  snippets: Array<{ field: AgentHistorySearchField; text: string }>;
}

export interface AgentHistorySearchResponse {
  results: AgentHistorySearchHit[];
  total: number;
  agentCount: number;
  offset: number;
  limit: number;
}
