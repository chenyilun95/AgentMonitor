import { describe, expect, it } from 'vitest';
import type { RuntimeCapabilities } from '@agent-monitor/shared';
import { getModelOptions, getSupportedModels, normalizeModelSelection } from '../src/lib/modelOptions';
import { getSupportedReasoningEfforts, normalizeReasoningEffortSelection } from '../src/lib/reasoningEffort';

const empty: RuntimeCapabilities = {
  checkedAt: 1,
  providers: {
    codex: { available: false, models: [], reasoningEfforts: [], detectedFrom: 'unavailable' },
    claude: { available: true, models: [], reasoningEfforts: [], detectedFrom: 'help' },
  },
};

describe('model selection compatibility', () => {
  it('does not fabricate models when capabilities are empty or unavailable', () => {
    expect(getSupportedModels('codex', empty)).toEqual([]);
    expect(getSupportedModels('claude', empty)).toEqual([]);
    expect(getSupportedModels('codex', null)).toEqual([]);
    expect(getSupportedReasoningEfforts('claude', empty)).toEqual([]);
  });

  it('preserves custom IDs from old agents even when detection returns nothing', () => {
    expect(normalizeModelSelection('codex', '  private-model  ', empty)).toBe('private-model');
    expect(getModelOptions('codex', empty, 'private-model')).toEqual([
      { value: 'default', label: 'default' }, { value: 'private-model', label: 'private-model' },
    ]);
  });

  it('preserves reasoning effort while runtime discovery is pending', () => {
    const pending: RuntimeCapabilities = { ...empty, discoveryState: 'pending', checkedAt: 0 };
    expect(getSupportedReasoningEfforts('codex', pending)).toContain('xhigh');
    expect(normalizeReasoningEffortSelection('codex', 'xhigh', pending)).toBe('xhigh');
    expect(normalizeReasoningEffortSelection('claude', 'high', pending)).toBe('high');
  });

  it('respects confirmed empty reasoning capabilities after discovery completes', () => {
    const ready: RuntimeCapabilities = { ...empty, discoveryState: 'ready' };
    expect(getSupportedReasoningEfforts('codex', ready)).toEqual([]);
    expect(normalizeReasoningEffortSelection('codex', 'xhigh', ready)).toBe('default');
  });

  it('does not duplicate the default entry', () => {
    expect(getModelOptions('codex', empty, 'default')).toEqual([{ value: 'default', label: 'default' }]);
  });
});
