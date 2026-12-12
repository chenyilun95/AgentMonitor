import { describe, expect, it } from 'vitest';
import type { Agent } from '../src/models/Agent.js';
import { sanitizeAgentListSnapshot, sanitizeAgentSnapshotPage } from '../src/utils/agentSnapshot.js';

describe('agent snapshot utilities', () => {
  it('keeps only a bounded last-message preview for list snapshots', () => {
    const longContent = 'x'.repeat(800);
    const agent: Agent = {
      id: 'agent-1',
      name: 'List Snapshot Test',
      status: 'stopped',
      config: {
        provider: 'codex',
        directory: '/tmp',
        prompt: 'prompt',
        flags: {},
      },
      messages: [
        { id: 'm1', role: 'user', content: 'first', timestamp: 1 },
        { id: 'm2', role: 'assistant', content: longContent, timestamp: 2, toolInput: 'large input', toolResult: 'large output' },
      ],
      lastActivity: 2,
      createdAt: 1,
      structuredOutput: { value: true },
      restoredConversationSeed: 'seed',
      codeSnapshots: [{ beforeTurnIndex: 0, commit: 'abc123' }],
      logs: [{ id: 'log-1', timestamp: 2, level: 'debug', source: 'stdout', message: 'large log' }],
    };

    const snapshot = sanitizeAgentListSnapshot(agent);

    expect(snapshot.messages).toHaveLength(1);
    expect(snapshot.messages[0].id).toBe('m2');
    expect(snapshot.messages[0].content.length).toBeLessThan(longContent.length);
    expect(snapshot.messages[0].toolInput).toBeUndefined();
    expect(snapshot.messages[0].toolResult).toBeUndefined();
    expect(snapshot.structuredOutput).toBeUndefined();
    expect(snapshot.restoredConversationSeed).toBeUndefined();
    expect(snapshot.codeSnapshots).toBeUndefined();
    expect(snapshot.logs).toBeUndefined();
  });

  it('returns the latest message page and pages backward by message id', () => {
    const agent: Agent = {
      id: 'agent-paged',
      name: 'Paged Agent',
      status: 'stopped',
      config: {
        provider: 'codex',
        directory: '/tmp',
        prompt: 'prompt',
        flags: {},
      },
      messages: Array.from({ length: 6 }, (_, index) => ({
        id: `m${index + 1}`,
        role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
        content: `message ${index + 1}`,
        timestamp: index + 1,
      })),
      lastActivity: 6,
      createdAt: 1,
    };

    const latest = sanitizeAgentSnapshotPage(agent, { messageLimit: 2 });
    expect(latest.messages.map(message => message.id)).toEqual(['m5', 'm6']);
    expect(latest.messagePage).toEqual({
      hasMore: true,
      total: 6,
      oldestMessageId: 'm5',
      userTurnOffset: 2,
    });

    const earlier = sanitizeAgentSnapshotPage(agent, {
      messageLimit: 2,
      beforeMessageId: 'm5',
    });
    expect(earlier.messages.map(message => message.id)).toEqual(['m3', 'm4']);
    expect(earlier.messagePage?.hasMore).toBe(true);
    expect(earlier.messagePage?.userTurnOffset).toBe(1);
    const first = sanitizeAgentSnapshotPage(agent, { messageLimit: 3, beforeMessageId: 'm3' });
    expect(first.messagePage?.userTurnOffset).toBe(0);
    const midTurn = sanitizeAgentSnapshotPage(agent, { messageLimit: 3 });
    expect(midTurn.messages[0].role).toBe('assistant');
    expect(midTurn.messagePage?.userTurnOffset).toBe(2);
  });
});
