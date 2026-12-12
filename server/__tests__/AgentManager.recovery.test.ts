import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentManager } from '../src/services/AgentManager.js';
import { AgentProcess } from '../src/services/AgentProcess.js';
import { AgentStore } from '../src/store/AgentStore.js';
import type { Agent } from '../src/models/Agent.js';

describe('conversation recovery failures and concurrent requests', () => {
  let dir: string, manager: AgentManager, store: AgentStore, agent: Agent;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-recovery-'));
    store = new AgentStore(dir);
    manager = new AgentManager(store);
    agent = { id: 'recovery', name: 'Recovery', status: 'stopped', workspaceMode: 'direct',
      config: { provider: 'codex', directory: dir, prompt: '', flags: { resume: 'original' } },
      sessionId: 'original', createdAt: 1, lastActivity: 1,
      messages: [
        { id: 'u0', role: 'user', content: 'Earlier context 中文'.repeat(12000), timestamp: 1 },
        { id: 't0', role: 'tool', content: 'Inspect video', toolResult: 'video-result-123',
          attachments: [{ type: 'image', source: '/tmp/frame.png' }], timestamp: 2 },
        { id: 'u1', role: 'user', content: 'Package the final two videos', timestamp: 3 },
      ] };
    store.saveAgent(agent);
  });
  afterEach(() => {
    manager.pauseBackgroundChecks();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('preserves history and the failed task through E2BIG, a second failure, and continue', async () => {
    await manager.restoreConversation(agent.id, 0, false, true, 'u1');
    expect(agent.messages).toHaveLength(2);
    expect(Buffer.byteLength(agent.restoredConversationSeed!)).toBeGreaterThan(131072);
    const start = vi.spyOn(AgentProcess.prototype, 'start').mockImplementation(() => {
      throw Object.assign(new Error('spawn E2BIG'), { code: 'E2BIG' });
    });
    expect(() => manager.sendMessage(agent.id, 'Package the final two videos', 'retry-id')).toThrow('E2BIG');
    expect(agent.status).toBe('error');
    expect(agent.pid).toBeUndefined();
    expect((manager as any).processes.size).toBe(0);
    expect(agent.preRestoreSnapshot?.sessionId).toBe('original');
    expect(agent.restoredConversationSeed).toContain('video-result-123');
    expect(agent.restoredConversationSeed).toContain('/tmp/frame.png');
    expect(() => manager.sendMessage(agent.id, 'Package the final two videos', 'retry-id')).toThrow('E2BIG');
    expect(agent.messages.filter(m => m.id === 'retry-id')).toHaveLength(1);

    start.mockImplementation(() => {});
    manager.sendMessage(agent.id, '继续', 'continue-id');
    expect(start.mock.lastCall?.[0].prompt).toContain('Package the final two videos');
    expect(start.mock.lastCall?.[0].prompt).toContain('video-result-123');
    const proc = (manager as any).processes.get(agent.id) as AgentProcess;
    proc.emit('message', { type: 'thread.started', thread_id: 'recovered-session' });
    expect(agent.restoredConversationSeed).toBeDefined();
    expect(agent.preRestoreSnapshot).toBeDefined();
    proc.emit('message', { type: 'turn.completed', usage: {} });
    expect(agent.restoredConversationSeed).toBeUndefined();
    expect(agent.preRestoreSnapshot).toBeUndefined();
    proc.emit('exit', 0);
    manager.sendMessage(agent.id, 'next');
    expect(start.mock.lastCall?.[0]).toMatchObject({ resume: 'recovered-session', prompt: 'next' });
  });

  it('handles asynchronous startup errors and ignores every stale process callback', () => {
    vi.spyOn(AgentProcess.prototype, 'start').mockImplementation(() => {});
    manager.sendMessage(agent.id, 'first');
    const old = (manager as any).processes.get(agent.id) as AgentProcess;
    old.emit('error', new Error('spawn ENOENT'));
    expect(agent.status).toBe('error');
    expect((manager as any).processes.size).toBe(0);
    manager.sendMessage(agent.id, 'retry');
    const replacement = (manager as any).processes.get(agent.id);
    const messageCount = agent.messages.length;
    old.emit('message', { type: 'thread.started', thread_id: 'stale-session' });
    old.emit('message', { type: 'item.completed', item: { type: 'agent_message', text: 'stale answer' } });
    old.emit('stderr', 'stale error');
    old.emit('error', new Error('late failure'));
    old.emit('exit', 1);
    expect(agent.messages).toHaveLength(messageCount);
    expect(agent.sessionId).toBe('original');
    expect(agent.status).toBe('running');
    expect((manager as any).processes.get(agent.id)).toBe(replacement);
  });

  it('waits for the previous process before restoring and rejects overlapping sends/restores', async () => {
    const proc = new AgentProcess();
    let finish!: () => void;
    vi.spyOn(proc, 'stop').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    (manager as any).processes.set(agent.id, proc);
    const restoring = manager.restoreConversation(agent.id, 1, false);
    expect(() => manager.sendMessage(agent.id, 'racing message')).toThrow('in progress');
    await expect(manager.restoreConversation(agent.id, 0, false)).rejects.toThrow('in progress');
    expect(agent.sessionId).toBe('original');
    finish();
    await restoring;
    expect(agent.sessionId).toBeUndefined();
    expect(agent.pid).toBeUndefined();
    expect(agent.conversationRevision).toBe(1);
    vi.spyOn(AgentProcess.prototype, 'start').mockImplementation(() => {});
    expect(manager.sendMessage(agent.id, 'safe retry')?.disposition).toBe('started');
  });

  it('rejects invalid restore targets without stopping the agent or changing history', async () => {
    const proc = new AgentProcess();
    const stop = vi.spyOn(proc, 'stop');
    (manager as any).processes.set(agent.id, proc);
    for (const turnIndex of [-1, 0.5, NaN, 99]) {
      await expect(manager.restoreConversation(agent.id, turnIndex, false)).rejects.toThrow('no longer exists');
    }
    await expect(manager.restoreConversation(agent.id, 0, false, true, 'deleted')).rejects.toThrow('no longer exists');
    expect(stop).not.toHaveBeenCalled();
    expect(agent.messages).toHaveLength(3);
    expect(agent.sessionId).toBe('original');
  });

  it('deduplicates queued submissions and does not drain them before process exit', () => {
    vi.spyOn(AgentProcess.prototype, 'start').mockImplementation(() => {});
    manager.sendMessage(agent.id, 'first', 'first-id');
    manager.sendMessage(agent.id, 'next', 'next-id');
    manager.sendMessage(agent.id, 'next', 'next-id');
    expect(agent.queuedMessages).toHaveLength(1);
    (manager as any).startNextQueuedMessage(agent.id);
    expect(agent.queuedMessages).toHaveLength(1);
    const proc = (manager as any).processes.get(agent.id) as AgentProcess;
    proc.emit('message', { type: 'turn.completed', usage: {} });
    proc.emit('exit', 0);
    expect(agent.queuedMessages).toHaveLength(0);
    expect(agent.messages.filter(m => m.id === 'next-id')).toHaveLength(1);
  });

  it('carries an undelivered task into a native session retry after a server restart', () => {
    const start = vi.spyOn(AgentProcess.prototype, 'start').mockImplementationOnce(() => { throw new Error('spawn failed'); });
    expect(() => manager.sendMessage(agent.id, 'Use both views and package USD', 'undelivered')).toThrow();
    manager.pauseBackgroundChecks();
    manager = new AgentManager(store);
    start.mockImplementation(() => {});
    manager.sendMessage(agent.id, 'continue');
    expect(start.mock.lastCall?.[0]).toMatchObject({ resume: 'original' });
    expect(start.mock.lastCall?.[0].prompt).toContain('Use both views and package USD');
  });

  it('serializes stop against new sends so its completion cannot stop a replacement', async () => {
    const proc = new AgentProcess();
    let finish!: () => void;
    vi.spyOn(proc, 'stop').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    (manager as any).processes.set(agent.id, proc);
    const stopping = manager.stopAgent(agent.id);
    expect(() => manager.sendMessage(agent.id, 'too early')).toThrow('in progress');
    finish();
    await stopping;
    vi.spyOn(AgentProcess.prototype, 'start').mockImplementation(() => {});
    manager.sendMessage(agent.id, 'new work');
    expect(agent.status).toBe('running');
  });

  it('waits for the old process before clearing a conversation or accepting a new turn', async () => {
    const proc = new AgentProcess();
    let finish!: () => void;
    vi.spyOn(proc, 'stop').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const start = vi.spyOn(AgentProcess.prototype, 'start').mockImplementation(() => {});
    (manager as unknown as { processes: Map<string, AgentProcess> }).processes.set(agent.id, proc);
    let settled = false;
    const resetting = Promise.resolve(manager.newConversation(agent.id)).then(result => {
      settled = true;
      return result;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(agent.messages).toHaveLength(3);
    expect(() => manager.sendMessage(agent.id, 'too early')).toThrow('in progress');
    finish();
    const reset = await resetting;
    expect(reset?.messages).toEqual([]);
    manager.sendMessage(agent.id, 'fresh turn');
    expect(start).toHaveBeenCalledOnce();
  });

  it('keeps history and releases the reset lock when stopping fails', async () => {
    const proc = new AgentProcess();
    const stop = vi.spyOn(proc, 'stop').mockRejectedValueOnce(new Error('stop failed'));
    (manager as unknown as { processes: Map<string, AgentProcess> }).processes.set(agent.id, proc);
    await expect(manager.newConversation(agent.id)).rejects.toThrow('stop failed');
    expect(agent.messages).toHaveLength(3);
    expect(agent.sessionId).toBe('original');
    expect(agent.historyRevision).toBeUndefined();
    stop.mockResolvedValue();
    await expect(manager.newConversation(agent.id)).resolves.toMatchObject({ messages: [], historyRevision: 1 });
  });

  it('revisions queue changes even when they share the same timestamp', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(100);
    vi.spyOn(AgentProcess.prototype, 'start').mockImplementation(() => {});
    manager.sendMessage(agent.id, 'first', 'first-id');
    manager.sendMessage(agent.id, 'queued', 'queued-id');
    expect(agent.queueRevision).toBe(1);
    manager.sendMessage(agent.id, 'queued', 'queued-id');
    expect(agent.queueRevision).toBe(1);
    manager.cancelQueuedMessage(agent.id, 'queued-id');
    expect(agent.queueRevision).toBe(2);
    expect(agent.lastActivity).toBe(100);
    manager.cancelQueuedMessage(agent.id, 'missing');
    expect(agent.queueRevision).toBe(2);
    manager.sendMessage(agent.id, 'another', 'another-id');
    expect(agent.queueRevision).toBe(3);
    await manager.stopAgent(agent.id);
    expect(agent.queueRevision).toBe(4);
    expect(agent.queuedMessages).toEqual([]);
  });

  it('allows rewinding the revised message again after a failed send while retaining the original backup', async () => {
    await manager.restoreConversation(agent.id, 1, false);
    vi.spyOn(AgentProcess.prototype, 'start').mockImplementation(() => { throw new Error('spawn E2BIG'); });
    expect(() => manager.sendMessage(agent.id, 'Revised request', 'revised')).toThrow();
    expect(manager.getConversationTurns(agent.id)?.at(-1)?.id).toBe('revised');
    const result = await manager.restoreConversation(agent.id, 0, false, true, 'revised');
    expect(result.restoredPrompt).toBe('Revised request');
    expect(agent.preRestoreSnapshot?.sessionId).toBe('original');
    expect(agent.messages).toHaveLength(2);
    expect(agent.restoredConversationSeed).toContain('video-result-123');
  });

  it('bounds model input while retaining exact long tool results in a private archive', async () => {
    agent.messages[1].toolResult = 'large-result-🙂'.repeat(100000);
    await manager.restoreConversation(agent.id, 1, false);
    expect(Buffer.byteLength(agent.restoredConversationSeed!)).toBeLessThanOrEqual(192 * 1024);
    const directory = path.join(dir, 'conversation-recovery');
    const file = path.join(directory, fs.readdirSync(directory)[0]);
    const archive = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(archive.messages).toEqual(agent.messages);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(agent.restoredConversationSeed).toContain(file);
  });
});
