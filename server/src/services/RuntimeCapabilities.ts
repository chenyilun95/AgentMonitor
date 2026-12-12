import { execFile } from 'child_process';
import type { ModelCandidate, ProviderRuntimeCapabilities, RuntimeCapabilities } from '@agent-monitor/shared';
import { config } from '../config.js';
import type { AgentProvider, ReasoningEffort } from '../models/Agent.js';
import { isReasoningEffort } from '../models/Agent.js';
import { getAgentEnvironment } from './AgentEnvironment.js';
import { LocalModelCatalog, localModelCatalog } from './LocalModelCatalog.js';
export type { ProviderRuntimeCapabilities, RuntimeCapabilities } from '@agent-monitor/shared';

interface CommandResult {
  stdout: string;
  stderr: string;
  status: number | null;
  error?: Error;
}

type CommandRunner = (bin: string, args: string[]) => CommandResult | Promise<CommandResult>;

const CACHE_TTL_MS = 60_000;
const DEFAULT_CODEX_REASONING_EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high'];
const CODEX_XHIGH_MIN_VERSION = '0.117.0';

function runCommand(bin: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(bin, args, { encoding: 'utf8', timeout: 5000, maxBuffer: 256 * 1024, env: getAgentEnvironment() },
      (error, stdout, stderr) => resolve({ stdout, stderr, status: error ? 1 : 0, error: error || undefined }));
  });
}

function unavailable(): ProviderRuntimeCapabilities {
  return { available: false, models: [], modelDetails: [], reasoningEfforts: [], detectedFrom: 'unavailable' };
}

function parseVersion(text: string): string | undefined {
  return text.match(/\b\d+\.\d+\.\d+\b/)?.[0];
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.split('.').map((part) => parseInt(part, 10));
  const rightParts = right.split('.').map((part) => parseInt(part, 10));
  const length = Math.max(leftParts.length, rightParts.length);

  for (let index = 0; index < length; index++) {
    const leftPart = leftParts[index] || 0;
    const rightPart = rightParts[index] || 0;
    if (leftPart !== rightPart) {
      return leftPart - rightPart;
    }
  }

  return 0;
}

function uniqueEfforts(values: string[]): ReasoningEffort[] {
  const seen = new Set<ReasoningEffort>();
  const efforts: ReasoningEffort[] = [];

  for (const value of values) {
    if (!isReasoningEffort(value) || seen.has(value)) continue;
    seen.add(value);
    efforts.push(value);
  }

  return efforts;
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const normalized = value.trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

export class RuntimeCapabilitiesService {
  private cache: RuntimeCapabilities = {
    checkedAt: 0, discoveryState: 'pending', providers: { claude: unavailable(), codex: unavailable() },
  };
  private cacheAt = 0;
  private refreshing?: Promise<RuntimeCapabilities>;

  constructor(
    private readonly commandRunner: CommandRunner = runCommand,
    private readonly cacheTtlMs = CACHE_TTL_MS,
    private readonly catalog: LocalModelCatalog = localModelCatalog,
  ) {}

  getCapabilities(): RuntimeCapabilities {
    return { ...this.cache, apiConnections: this.catalog.getConnections(), warnings: this.catalog.getWarnings() };
  }

  refresh(force = false): Promise<RuntimeCapabilities> {
    if (this.refreshing) return this.refreshing;
    if (!force && this.cacheAt && Date.now() - this.cacheAt < this.cacheTtlMs) return Promise.resolve(this.getCapabilities());
    this.refreshing = (async () => {
      await this.catalog.refresh();
      const [claude, codex] = await Promise.all([this.detectClaude(), this.detectCodex()]);
      this.cacheAt = Date.now();
      this.cache = { checkedAt: this.cacheAt, discoveryState: 'ready', providers: { claude, codex } };
      return this.getCapabilities();
    })().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  getSupportedReasoningEfforts(provider: AgentProvider): ReasoningEffort[] {
    return this.getCapabilities().providers[provider].reasoningEfforts;
  }

  getSupportedModels(provider: AgentProvider): string[] {
    return this.getCapabilities().providers[provider].models;
  }

  isReasoningEffortSupported(provider: AgentProvider, effort: unknown): effort is ReasoningEffort {
    return typeof effort === 'string' && this.getSupportedReasoningEfforts(provider).includes(effort as ReasoningEffort);
  }

  normalizeReasoningEffort(provider: AgentProvider, effort: unknown): ReasoningEffort | undefined {
    if (this.cache.discoveryState === 'pending') return isReasoningEffort(effort) ? effort : undefined;
    return this.isReasoningEffortSupported(provider, effort) ? effort : undefined;
  }

  isModelSupported(provider: AgentProvider, model: unknown): model is string {
    return typeof model === 'string' && this.getSupportedModels(provider).includes(model);
  }

  private async detectClaude(): Promise<ProviderRuntimeCapabilities> {
    const [versionResult, helpResult] = await Promise.all([
      this.commandRunner(config.claudeBin, ['--version']), this.commandRunner(config.claudeBin, ['--help']),
    ]);
    const version = parseVersion([versionResult.stdout, versionResult.stderr].join('\n'));
    const helpText = [helpResult.stdout, helpResult.stderr].join('\n');
    const helpOk = !helpResult.error && helpResult.status === 0;
    if ((versionResult.error || versionResult.status !== 0) && !helpOk) return unavailable();
    const reasoningEfforts = helpOk ? this.parseClaudeEfforts(helpText) : [];
    const parsedModels = helpOk ? this.parseClaudeModels(helpText) : [];
    const modelDetails = this.mergeCandidates('claude', parsedModels);

    return {
      available: true,
      version,
      reasoningEfforts,
      models: modelDetails.map((candidate) => candidate.modelId),
      modelDetails,
      detectedFrom: helpOk ? 'help' : 'fallback',
    };
  }

  private async detectCodex(): Promise<ProviderRuntimeCapabilities> {
    const versionResult = await this.commandRunner(config.codexBin, ['--version']);
    const versionText = [versionResult.stdout, versionResult.stderr].join('\n');
    const version = parseVersion(versionText);

    if (versionResult.error || versionResult.status !== 0) return unavailable();

    const reasoningEfforts: ReasoningEffort[] = version && compareVersions(version, CODEX_XHIGH_MIN_VERSION) >= 0
      ? [...DEFAULT_CODEX_REASONING_EFFORTS, 'xhigh']
      : [...DEFAULT_CODEX_REASONING_EFFORTS];
    const modelDetails = this.mergeCandidates('codex', []);

    return {
      available: true,
      version,
      reasoningEfforts,
      models: modelDetails.map((candidate) => candidate.modelId),
      modelDetails,
      detectedFrom: version ? 'version-threshold' : 'fallback',
    };
  }

  private mergeCandidates(provider: AgentProvider, helpModels: string[]): ModelCandidate[] {
    const candidates = this.catalog.getCandidates(provider).map((candidate) => ({ ...candidate, sources: [...candidate.sources] }));
    for (const modelId of helpModels) {
      const candidate = candidates.find((item) => item.modelId === modelId);
      if (candidate) candidate.sources.push('cli-help');
      else candidates.push({ modelId, sources: ['cli-help'] });
    }
    return candidates;
  }

  private parseClaudeEfforts(helpText: string): ReasoningEffort[] {
    const effortLine = helpText
      .split('\n')
      .find((line) => line.includes('--effort'));

    if (!effortLine) return [];

    return uniqueEfforts(effortLine.match(/\b(low|medium|high|xhigh|max)\b/g) || []);
  }

  private parseClaudeModels(helpText: string): string[] {
    const modelLine = helpText
      .split('\n')
      .find((line) => line.includes('--model <model>'));

    if (!modelLine) return [];

    const quotedMatches = [...modelLine.matchAll(/'([^']+)'/g)];
    const quotedModels = quotedMatches
      .map((match) => match[1])
      .filter((model) => /^[A-Za-z0-9][A-Za-z0-9.:_[\]@/-]*$/.test(model));
    return uniqueStrings(quotedModels);
  }
}

export const runtimeCapabilities = new RuntimeCapabilitiesService();
