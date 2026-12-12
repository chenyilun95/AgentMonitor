import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import { RuntimeCapabilitiesService } from '../src/services/RuntimeCapabilities.js';
import { LocalModelCatalog } from '../src/services/LocalModelCatalog.js';

describe('RuntimeCapabilitiesService', () => {
  let home: string;
  let catalog: LocalModelCatalog;

  beforeEach(async () => {
    home = await mkdtemp(path.join(os.tmpdir(), 'model-capabilities-'));
    catalog = new LocalModelCatalog({ home, environment: {}, fetcher: vi.fn() });
  });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  function service(version = '0.128.0', help = '--effort <level> (low, medium, high)') {
    const runner = vi.fn((bin: string, args: string[]) => ({
      stdout: args[0] === '--help' ? help : bin.includes('codex') ? `codex-cli ${version}` : '2.2.0 (Claude Code)',
      stderr: '', status: 0,
    }));
    return { runner, capabilities: new RuntimeCapabilitiesService(runner, 60_000, catalog) };
  }

  it('reads snapshots without running commands, deduplicates async discovery and caches it', async () => {
    const { runner, capabilities } = service();
    expect(capabilities.getCapabilities()).toMatchObject({ checkedAt: 0, discoveryState: 'pending' });
    expect(runner).not.toHaveBeenCalled();
    expect(capabilities.normalizeReasoningEffort('codex', 'xhigh')).toBe('xhigh');
    expect(capabilities.normalizeReasoningEffort('codex', 'invalid')).toBeUndefined();
    await Promise.all([capabilities.refresh(), capabilities.refresh()]);
    expect(runner).toHaveBeenCalledTimes(3);
    await capabilities.refresh();
    capabilities.getCapabilities();
    expect(runner).toHaveBeenCalledTimes(3);
  });

  it('uses versions only for efforts, never to manufacture model permissions', async () => {
    for (const version of ['0.90.0', '0.117.0', '0.128.0']) {
      const { capabilities } = service(version);
      const result = await capabilities.refresh();
      expect(result.providers.codex.models).toEqual([]);
      expect(result.providers.codex.reasoningEfforts.includes('xhigh')).toBe(version !== '0.90.0');
    }
  });

  it('merges help examples and local candidates, without claiming authorization', async () => {
    await mkdir(path.join(home, '.claude'));
    await writeFile(path.join(home, '.claude/settings.json'), JSON.stringify({ model: 'custom-claude' }));
    const { capabilities } = service('0.128.0', "--effort <level> (low, medium, high, max)\n--model <model> 'opus' 'custom-claude'");
    const result = await capabilities.refresh();
    expect(result.providers.claude.models).toEqual(['custom-claude', 'opus']);
    expect(result.providers.claude.modelDetails?.[0]).toEqual({ modelId: 'custom-claude', sources: ['local-config', 'cli-help'] });
    expect(result.providers.claude.reasoningEfforts).toContain('max');
    expect(capabilities.normalizeReasoningEffort('claude', 'xhigh')).toBeUndefined();
    expect(capabilities.normalizeReasoningEffort('claude', 'high')).toBe('high');
  });

  it('does not treat nonzero exits or errors containing a version as installed runtimes', async () => {
    const capabilities = new RuntimeCapabilitiesService(() => ({
      stdout: '0.128.0 --effort low medium high', stderr: '', status: 1,
    }), 0, catalog);
    const result = await capabilities.refresh();
    expect(result.providers.codex).toMatchObject({ available: false, models: [], reasoningEfforts: [] });
    expect(result.providers.claude).toMatchObject({ available: false, models: [], reasoningEfforts: [] });
  });

  it('does not infer Claude effort support if help is missing', async () => {
    const { capabilities } = service('0.128.0', 'unrecognized help format');
    const result = await capabilities.refresh();
    expect(result.providers.claude.reasoningEfforts).toEqual([]);
  });
});
