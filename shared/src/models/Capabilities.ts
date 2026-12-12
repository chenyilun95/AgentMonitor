import type { AgentProvider, ReasoningEffort } from './Agent.js';

export interface ModelCandidate {
  modelId: string;
  sources: Array<'cli-help' | 'local-cache' | 'local-config' | 'catalog'>;
}

export type ModelApiProtocol = 'responses' | 'chat-completions' | 'anthropic';

export interface ModelVerification {
  status: 'untested' | 'ok' | 'denied' | 'error';
  checkedAt?: number;
  expiresAt?: number;
  latencyMs?: number;
  lastSuccessAt?: number;
  httpStatus?: number;
  retryAt?: number;
  reason?: 'http-error' | 'timeout-or-network' | 'invalid-response';
}

export interface ModelApiConnection {
  id: string;
  label: string;
  protocol: ModelApiProtocol;
  configuration: 'ready' | 'missing';
  scope: 'api-only';
  models: Array<{ modelId: string; verification: ModelVerification }>;
}

export interface ProviderRuntimeCapabilities {
  available: boolean;
  version?: string;
  reasoningEfforts: ReasoningEffort[];
  models: string[];
  modelDetails?: ModelCandidate[];
  detectedFrom: 'help' | 'version-threshold' | 'fallback' | 'unavailable';
}

export interface RuntimeCapabilities {
  checkedAt: number;
  providers: Record<AgentProvider, ProviderRuntimeCapabilities>;
  discoveryState?: 'pending' | 'ready';
  apiConnections?: ModelApiConnection[];
  warnings?: string[];
}
