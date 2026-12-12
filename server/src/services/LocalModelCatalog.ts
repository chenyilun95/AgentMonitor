import { open } from 'fs/promises';
import { createHash } from 'crypto';
import os from 'os';
import path from 'path';
import type {
  AgentProvider, ModelApiConnection, ModelApiProtocol, ModelCandidate, ModelVerification,
} from '@agent-monitor/shared';

interface ConnectionConfig {
  id: string;
  label: string;
  protocol: ModelApiProtocol;
  baseUrl: string;
  keyEnv?: string;
  keyFile?: string;
  auth?: 'bearer' | 'x-api-key';
  chatTokenParameter?: 'max_tokens' | 'max_completion_tokens';
  models: string[];
}

interface ResolvedConnection extends ConnectionConfig {
  key?: string;
  fingerprint: string;
}

interface CatalogOptions {
  home?: string;
  environment?: NodeJS.ProcessEnv;
  catalogPath?: string;
  fetcher?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

export class ModelProbeError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,199}$/;
const EVIDENCE_TTL = 5 * 60_000;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function modelIds(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((item): item is string => typeof item === 'string' && MODEL_ID.test(item)))].slice(0, 300)
    : [];
}

async function readLimited(filename: string, limit = 2 * 1024 * 1024): Promise<string> {
  const file = await open(filename, 'r');
  try {
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > limit) throw new Error('File too large');
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await file.close();
  }
}

export class LocalModelCatalog {
  private readonly home: string;
  private readonly environment: NodeJS.ProcessEnv;
  private readonly catalogPath: string;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private connections: ResolvedConnection[] = [];
  private candidates: Record<AgentProvider, ModelCandidate[]> = { claude: [], codex: [] };
  private evidence = new Map<string, ModelVerification>();
  private inFlight = new Map<string, Promise<ModelVerification>>();
  private refreshing?: Promise<void>;
  private warnings: string[] = [];

  constructor(options: CatalogOptions = {}) {
    this.home = options.home ?? os.homedir();
    this.environment = options.environment ?? process.env;
    this.catalogPath = options.catalogPath ?? this.environment.MODEL_CATALOG_FILE
      ?? path.join(this.environment.XDG_CONFIG_HOME || path.join(this.home, '.config'), 'agent-monitor', 'models.json');
    this.fetcher = options.fetcher ?? fetch;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.load().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  getCandidates(provider: AgentProvider): ModelCandidate[] {
    return this.candidates[provider];
  }

  getWarnings(): string[] {
    return [...this.warnings];
  }

  getConnections(): ModelApiConnection[] {
    return this.connections.map((connection) => ({
      id: connection.id,
      label: connection.label,
      protocol: connection.protocol,
      configuration: connection.key ? 'ready' : 'missing',
      scope: 'api-only',
      models: connection.models.map((modelId) => ({ modelId, verification: this.getEvidence(connection, modelId) })),
    }));
  }

  private expand(filename: string): string {
    return filename.startsWith('~/') ? path.join(this.home, filename.slice(2)) : filename;
  }

  private async json(filename: string, warning: string): Promise<Record<string, unknown>> {
    try {
      return record(JSON.parse(await readLimited(this.expand(filename))));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.warnings.push(warning);
      return {};
    }
  }

  private async load(): Promise<void> {
    this.warnings = [];
    const catalog = await this.json(this.catalogPath, 'catalog-unreadable');
    const runtimeConfig = record(catalog.runtimes);
    const candidates: Record<AgentProvider, ModelCandidate[]> = { claude: [], codex: [] };
    const add = (provider: AgentProvider, values: unknown, source: ModelCandidate['sources'][number]) => {
      for (const modelId of modelIds(values)) {
        const existing = candidates[provider].find((candidate) => candidate.modelId === modelId);
        if (existing) {
          if (!existing.sources.includes(source)) existing.sources.push(source);
        } else candidates[provider].push({ modelId, sources: [source] });
      }
    };
    for (const provider of ['claude', 'codex'] as const) add(provider, record(runtimeConfig[provider]).models, 'catalog');
    const codexHome = this.environment.CODEX_HOME || path.join(this.home, '.codex');
    const cache = await this.json(path.join(codexHome, 'models_cache.json'), 'codex-cache-unreadable');
    add('codex', Array.isArray(cache.models) ? cache.models.map((model) => record(model).slug) : [], 'local-cache');
    const claudeHome = this.environment.CLAUDE_CONFIG_DIR || path.join(this.home, '.claude');
    const settings = await this.json(path.join(claudeHome, 'settings.json'), 'claude-config-unreadable');
    add('claude', [settings.model], 'local-config');
    const settingsEnv = record(settings.env);
    const modelEnvironmentKeys = [
      'ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL',
    ];
    add('claude', modelEnvironmentKeys.flatMap((key) => [this.environment[key], settingsEnv[key]]), 'local-config');
    const connections: ResolvedConnection[] = [];
    const configured = catalog.connections === undefined ? [] : catalog.connections;
    if (!Array.isArray(configured)) this.warnings.push('catalog-invalid-connections');
    for (const value of (Array.isArray(configured) ? configured : []).slice(0, 20)) {
      const item = record(value);
      try {
        if (typeof item.id !== 'string' || !/^[\w-]{1,64}$/.test(item.id)
          || connections.some((connection) => connection.id === item.id)
          || !['responses', 'chat-completions', 'anthropic'].includes(String(item.protocol))
          || typeof item.baseUrl !== 'string'
          || (item.keyEnv !== undefined && (typeof item.keyEnv !== 'string' || !/^[A-Za-z_][\w]*$/.test(item.keyEnv)))
          || (item.keyFile !== undefined && typeof item.keyFile !== 'string')
          || (item.auth !== undefined && !['bearer', 'x-api-key'].includes(String(item.auth)))
          || (item.chatTokenParameter !== undefined && !['max_tokens', 'max_completion_tokens'].includes(String(item.chatTokenParameter)))
          || Boolean(item.keyEnv) === Boolean(item.keyFile)) throw new Error('Invalid connection');
        const url = new URL(item.baseUrl);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash
          || (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
          throw new Error('Invalid endpoint');
        }
        const connection: ConnectionConfig = {
          id: item.id,
          label: typeof item.label === 'string' ? item.label.slice(0, 100) : item.id,
          protocol: item.protocol as ModelApiProtocol,
          baseUrl: url.toString().replace(/\/$/, ''),
          keyEnv: item.keyEnv as string | undefined,
          keyFile: item.keyFile as string | undefined,
          auth: item.auth as ConnectionConfig['auth'],
          chatTokenParameter: item.chatTokenParameter as ConnectionConfig['chatTokenParameter'],
          models: modelIds(item.models),
        };
        let key = connection.keyEnv ? this.environment[connection.keyEnv]?.trim() : undefined;
        if (connection.keyFile) {
          try { key = (await readLimited(this.expand(connection.keyFile), 16_384)).trim(); } catch { key = undefined; }
        }
        if (key && /[\r\n]/.test(key)) key = undefined;
        const fingerprint = createHash('sha256').update(JSON.stringify([connection, key])).digest('hex');
        connections.push({ ...connection, key, fingerprint });
      } catch {
        this.warnings.push('catalog-invalid-connection');
      }
    }
    this.connections = connections;
    this.candidates = candidates;
    const validPrefixes = new Set(connections.map((connection) => connection.fingerprint));
    for (const key of this.evidence.keys()) {
      if (!validPrefixes.has(key.split(':')[0])) this.evidence.delete(key);
    }
  }

  private evidenceKey(connection: ResolvedConnection, modelId: string): string {
    return `${connection.fingerprint}:${modelId}`;
  }

  private getEvidence(connection: ResolvedConnection, modelId: string): ModelVerification {
    const evidence = this.evidence.get(this.evidenceKey(connection, modelId));
    return evidence && (evidence.expiresAt ?? 0) > this.now() ? { ...evidence } : { status: 'untested' };
  }

  async verify(connectionId: string, modelId: string): Promise<ModelVerification> {
    await this.refresh();
    const connection = this.connections.find((item) => item.id === connectionId);
    if (!connection || !connection.models.includes(modelId)) throw new ModelProbeError(400, 'Unknown connection or model');
    if (!connection.key) throw new ModelProbeError(409, 'Connection credentials are not configured on this server');
    const key = this.evidenceKey(connection, modelId);
    const pending = this.inFlight.get(key);
    if (pending) return pending;
    const previous = this.evidence.get(key);
    if (previous?.retryAt && previous.retryAt > this.now()) return { ...previous };
    if (this.inFlight.size >= 2) throw new ModelProbeError(429, 'At most two model checks can run at once');
    const promise = this.probe(connection, modelId).then((result) => {
      result.lastSuccessAt = result.status === 'ok' ? result.checkedAt : previous?.lastSuccessAt;
      if (this.connections.some((current) => current.fingerprint === connection.fingerprint)) this.evidence.set(key, result);
      return result;
    }).finally(() => { this.inFlight.delete(key); });
    this.inFlight.set(key, promise);
    return promise;
  }

  private async probe(connection: ResolvedConnection, modelId: string): Promise<ModelVerification> {
    const start = this.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const prompt = 'Reply with only OK.';
    const protocol = connection.protocol;
    const endpoint = protocol === 'responses' ? 'responses' : protocol === 'anthropic' ? 'messages' : 'chat/completions';
    const body = protocol === 'responses'
      ? { model: modelId, input: prompt, max_output_tokens: 512, stream: false }
      : { model: modelId, messages: [{ role: 'user', content: prompt }], stream: false,
        ...(protocol === 'anthropic' ? { max_tokens: 512 } : { [connection.chatTokenParameter ?? 'max_completion_tokens']: 512 }) };
    const auth = connection.auth ?? (protocol === 'anthropic' ? 'x-api-key' : 'bearer');
    try {
      const response = await this.fetcher(`${connection.baseUrl}/${endpoint}`, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          ...(auth === 'x-api-key'
            ? { 'x-api-key': connection.key! }
            : { authorization: `Bearer ${connection.key}` }),
          ...(protocol === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {}),
        },
        body: JSON.stringify(body),
      });
      const checkedAt = this.now();
      const base = { checkedAt, expiresAt: checkedAt + EVIDENCE_TTL, latencyMs: checkedAt - start, httpStatus: response.status };
      if (!response.ok) {
        await response.body?.cancel();
        const retryAfter = response.headers.get('retry-after');
        const retryDelay = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000
          : retryAfter ? Date.parse(retryAfter) - checkedAt : 60_000;
        const retryAt = checkedAt + (Number.isFinite(retryDelay) ? Math.max(60_000, retryDelay) : 60_000);
        return { ...base, status: [401, 403].includes(response.status) ? 'denied' : 'error',
          reason: 'http-error', retryAt, expiresAt: Math.max(base.expiresAt, retryAt) };
      }
      const reader = response.body?.getReader();
      if (!reader) return { ...base, status: 'error', reason: 'invalid-response', retryAt: checkedAt + 60_000 };
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          length += chunk.value.length;
          if (length > 256 * 1024) throw new Error('Response too large');
          chunks.push(chunk.value);
        }
      } finally {
        await reader.cancel();
      }
      let data: Record<string, unknown>;
      try { data = record(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { return { ...base, status: 'error', reason: 'invalid-response', retryAt: checkedAt + 60_000 }; }
      const texts = protocol === 'responses'
        ? (Array.isArray(data.output) ? data.output.flatMap((output) => record(output).content || []) : [])
        : protocol === 'anthropic' ? data.content
          : (Array.isArray(data.choices) ? data.choices.map((choice) => ({ text: record(record(choice).message).content })) : []);
      const hasText = Array.isArray(texts) && texts.some((item) => typeof record(item).text === 'string' && String(record(item).text).trim());
      const complete = protocol === 'responses' ? !data.status || data.status === 'completed'
        : protocol === 'anthropic' ? data.stop_reason !== 'max_tokens'
          : Array.isArray(data.choices) && data.choices.every((choice) => !['length', 'content_filter'].includes(String(record(choice).finish_reason)));
      const ok = !data.error && hasText && complete;
      return { ...base, latencyMs: this.now() - start,
        status: ok ? 'ok' : 'error',
        ...(ok ? {} : { reason: 'invalid-response' as const }), retryAt: this.now() + 60_000 };
    } catch {
      const checkedAt = this.now();
      return { status: 'error', reason: 'timeout-or-network', checkedAt, expiresAt: checkedAt + EVIDENCE_TTL,
        latencyMs: checkedAt - start, retryAt: checkedAt + 60_000 };
    } finally {
      clearTimeout(timeout);
    }
  }
}

export const localModelCatalog = new LocalModelCatalog();
