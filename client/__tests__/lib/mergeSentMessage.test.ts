import { describe, expect, it } from 'vitest';
import { mergeSentMessage } from '../../src/lib/mergeSentMessage';
import { createMockAgent, createMockMessage } from '../helpers';

describe('send responses across conversation rewinds', () => {
  it('honors the newest revision from either previously deployed field name', () => {
    const current = createMockAgent({ conversationRevision: 3, historyRevision: 1, messages: [] });
    const old = createMockAgent({ historyRevision: 2, messages: [createMockMessage()] });
    expect(mergeSentMessage(current, { agent: old })).toBe(current);
    const next = createMockAgent({ historyRevision: 4, messages: [] });
    expect(mergeSentMessage(current, { agent: next })).toBe(next);
  });
  it('does not resurrect old history or queued messages after a rewind', () => {
    const current = createMockAgent({ conversationRevision: 2, messages: [], queuedMessages: [] });
    const old = createMockAgent({ conversationRevision: 1, messages: [createMockMessage()],
      queuedMessages: [{ id: 'old-queue', text: 'obsolete', createdAt: 1 }] });
    expect(mergeSentMessage(current, { agent: old })).toBe(current);
  });
  it('replaces history when the response belongs to a newer revision', () => {
    const old = createMockAgent({ messages: [createMockMessage()] });
    const current = createMockAgent({ conversationRevision: 1, messages: [] });
    expect(mergeSentMessage(old, { agent: current })).toBe(current);
  });

  it('does not resurrect a canceled queue entry from a delayed send response', () => {
    const canceled = { id: 'canceled', text: 'do not run', createdAt: 1 };
    const current = { ...createMockAgent({ lastActivity: 20, queuedMessages: [] }), queueRevision: 2 };
    const old = { ...createMockAgent({ lastActivity: 10, queuedMessages: [canceled] }), queueRevision: 1 };
    const merged = mergeSentMessage(current, { agent: old, queuedMessage: canceled });
    expect(merged.queuedMessages).toEqual([]);
  });

  it('honors queue revisions when enqueue and cancel happen in the same millisecond', () => {
    const canceled = { id: 'canceled', text: 'do not run', createdAt: 1 };
    const current = { ...createMockAgent({ lastActivity: 20, queuedMessages: [] }), queueRevision: 2 };
    const old = { ...createMockAgent({ lastActivity: 20, queuedMessages: [canceled] }), queueRevision: 1 };
    expect(mergeSentMessage(current, { agent: old, queuedMessage: canceled }).queuedMessages).toEqual([]);
  });

  it('adopts a newer empty queue instead of unioning the previous entries', () => {
    const current = createMockAgent({ queueRevision: 1, lastActivity: 20,
      queuedMessages: [{ id: 'old', text: 'canceled', createdAt: 1 }] });
    const incoming = createMockAgent({ queueRevision: 2, lastActivity: 20, queuedMessages: [], queuePaused: false });
    expect(mergeSentMessage(current, { agent: incoming })).toMatchObject({ queueRevision: 2, queuedMessages: [], queuePaused: false });
  });

  it('preserves newer queued work while ignoring canceled entries in an older response', () => {
    const retained = { id: 'retained', text: 'keep this', createdAt: 2 };
    const current = createMockAgent({ queueRevision: 3, lastActivity: 20, queuedMessages: [retained], queuePaused: true });
    const incoming = createMockAgent({ queueRevision: 1, lastActivity: 20,
      queuedMessages: [{ id: 'old', text: 'canceled', createdAt: 1 }], queuePaused: false });
    expect(mergeSentMessage(current, { agent: incoming })).toMatchObject({ queuedMessages: [retained], queueRevision: 3, queuePaused: true });
  });
});
