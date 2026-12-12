import type { AgentProvider, RuntimeCapabilities } from '@agent-monitor/shared';

export type ModelSelection = string | 'default';

export function getSupportedModels(
  provider: AgentProvider,
  runtimeCapabilities?: RuntimeCapabilities | null,
): string[] {
  const detected = runtimeCapabilities?.providers?.[provider]?.models;
  return detected ?? [];
}

export function isModelSupported(
  provider: AgentProvider,
  model: unknown,
  runtimeCapabilities?: RuntimeCapabilities | null,
): model is string {
  return typeof model === 'string' && getSupportedModels(provider, runtimeCapabilities).includes(model);
}

export function normalizeModelSelection(
  provider: AgentProvider,
  model: unknown,
  runtimeCapabilities?: RuntimeCapabilities | null,
  keepUnknown = true,
): ModelSelection {
  if (typeof model !== 'string' || !model.trim()) return 'default';
  const normalized = model.trim();
  if (isModelSupported(provider, normalized, runtimeCapabilities)) return normalized;
  return keepUnknown ? normalized : 'default';
}

export function getModelOptions(
  provider: AgentProvider,
  runtimeCapabilities?: RuntimeCapabilities | null,
  selectedModel?: string,
): Array<{ value: ModelSelection; label: string }> {
  const supported = getSupportedModels(provider, runtimeCapabilities);
  const options = [...new Set(['default', ...supported])] as ModelSelection[];

  if (selectedModel && !options.includes(selectedModel)) {
    options.push(selectedModel);
  }

  return options.map((value) => ({
    value,
    label: value,
  }));
}
