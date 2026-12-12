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
});
