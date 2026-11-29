import { describe, expect, it, vi } from 'vitest';
import { resolveChatAssetLink } from '../../src/lib/chatAssetLinks';

const workspace = '/home/yilunchen2/rep/astra-vla-bench';
const file = `${workspace}/videos/franka-eef-baseline-s0-v2.mp4`;
const origin = 'http://30.29.176.115:3456';
const asset = (path: string) => `/api/directories/asset?path=${encodeURIComponent(path)}`;

describe('resolveChatAssetLink', () => {
  it.each([
    'videos/franka-eef-baseline-s0-v2.mp4',
    './videos/../videos/franka-eef-baseline-s0-v2.mp4',
    file,
    `file://${file}`,
    `sandbox:${file}`,
    `${origin}${file}`,
    `//30.29.176.115:3456${file}`,
  ])('resolves %s to the same playable asset URL', source => {
    expect(resolveChatAssetLink(source, workspace, workspace, origin)).toBe(asset(file));
  });

  it('keeps absolute media paths intact even when the agent has a worktree', () => {
    expect(resolveChatAssetLink(file, '/tmp/worktree', workspace, origin)).toBe(asset(file));
    expect(resolveChatAssetLink('videos/demo.mp4', '/tmp/worktree', workspace, origin)).toBe(asset('/tmp/worktree/videos/demo.mp4'));
  });

  it('decodes filenames once and preserves playback fragments', () => {
    expect(resolveChatAssetLink('videos/run%20%231%25.mp4#t=10', workspace)).toBe(asset(`${workspace}/videos/run #1%.mp4`) + '#t=10');
    expect(resolveChatAssetLink(`${origin}${workspace}/videos/My%20Run.mp4?download=1#t=2`, workspace, workspace, origin)).toBe(asset(`${workspace}/videos/My Run.mp4`) + '#t=2');
    expect(resolveChatAssetLink('plots/result.PNG', workspace)).toBe(asset(`${workspace}/plots/result.PNG`));
    expect(resolveChatAssetLink('videos/%E6%B5%8B%E8%AF%95.mp4', workspace)).toBe(asset(`${workspace}/videos/测试.mp4`));
  });

  it.each([
    `https://example.com${file}`,
    `http://30.29.176.115:8000${file}`,
    `${origin}/assets/logo.png`,
    `${origin}/wiki/demo.mp4`,
    '/api/directories/asset?path=%2Ftmp%2Fdemo.mp4',
    'file://other-host/tmp/demo.mp4',
    'javascript:alert(1)', 'data:text/html,demo.mp4', '#demo.mp4',
    'videos/%00demo.mp4', 'videos/%broken.mp4', 'videos/one.mp4\nvideos/two.mp4',
    'README.md',
  ])('leaves web links and unsupported sources alone: %s', source => {
    expect(resolveChatAssetLink(source, workspace, workspace, origin)).toBeNull();
  });

  it('uses the relay base path for authenticated asset requests', async () => {
    const previous = window.location.pathname;
    try {
      window.history.replaceState(null, '', '/labs/my-machine/agent/test');
      vi.resetModules();
      const { resolveChatAssetLink: resolve } = await import('../../src/lib/chatAssetLinks');
      expect(resolve(file, workspace)).toBe(`/labs/my-machine${asset(file)}`);
    } finally {
      window.history.replaceState(null, '', previous);
      vi.resetModules();
    }
  });
});
