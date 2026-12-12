import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentChat } from '../src/pages/AgentChat';
import { api, type Agent } from '../src/api/client';
import { LanguageProvider } from '../src/i18n';
import { HistoryPicker } from '../src/components/HistoryPicker';
import { mergeSentMessage } from '../src/lib/mergeSentMessage';
import { createMockAgent, createMockMessage, createMockSocket } from './helpers';

const socket = createMockSocket();
vi.mock('../src/api/socket', () => ({ getSocket: () => socket, joinAgent: vi.fn(), leaveAgent: vi.fn() }));
vi.mock('../src/api/client', async () => ({
  ...await vi.importActual('../src/api/client'),
  api: {
    getAgent: vi.fn(), getAgents: vi.fn().mockResolvedValue([]),
    getRuntimeCapabilities: vi.fn().mockRejectedValue(new Error('unused')),
    getWikiConfig: vi.fn().mockResolvedValue({ exists: false }),
    getWikiPublicPages: vi.fn().mockResolvedValue({ pages: [] }),
    getConversationTurns: vi.fn(),
    cancelQueuedMessage: vi.fn(),
    restoreConversation: vi.fn().mockResolvedValue({ restoredPrompt: '' }),
  },
}));
vi.mock('react-virtuoso', async () => {
  const React = await import('react');
  return { Virtuoso: React.forwardRef(function MockVirtuoso(props: any, ref: any) {
    React.useImperativeHandle(ref, () => ({ scrollToIndex: vi.fn() }));
    return React.createElement('div', {},
      React.createElement('button', { onClick: props.startReached }, 'Load earlier test page'),
      props.data?.map((item: any, index: number) =>
        React.createElement('div', { key: item.id ?? index }, props.itemContent(index, item))));
  }) };
});

const makeAgent = (id = 'alpha') => createMockAgent({
  id, name: `Agent ${id}`,
  messages: [createMockMessage({ id: `message-${id}`, content: `Only ${id} history` })],
});
const mount = () => render(<MemoryRouter initialEntries={['/agent/alpha']}><LanguageProvider>
  <Link to="/agent/beta">Switch to beta</Link>
  <Routes><Route path="/agent/:id" element={<AgentChat />} /></Routes>
</LanguageProvider></MemoryRouter>);
const emitSnapshot = async (agent: Agent) => act(async () => {
  socket.simulateEvent('agent:snapshot', { agentId: agent.id, agent });
});
const paginatedAgent = () => createMockAgent({
  id: 'alpha',
  messages: Array.from({ length: 60 }, (_, index) => createMockMessage({
    id: `message-${index}`, role: index % 2 === 0 ? 'user' : 'assistant',
    content: `Global message ${index}`, timestamp: index,
  })).slice(-50),
  messagePage: { hasMore: true, total: 60, oldestMessageId: 'message-10', userTurnOffset: 5 },
});
const openPicker = () => {
  fireEvent.keyDown(window, { key: 'Escape' });
  fireEvent.keyDown(window, { key: 'Escape' });
};

beforeEach(() => {
  vi.mocked(api.getAgent).mockReset();
  vi.mocked(api.getConversationTurns).mockResolvedValue({ turns: Array.from({ length: 30 }, (_, index) => ({
    id: `message-${index * 2}`, content: `Global message ${index * 2}`, timestamp: index * 2,
  })) });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Agent chat history isolation', () => {
  it('keeps queue cancellation when an older snapshot and refresh arrive later', async () => {
    const queued = { id: 'queued', text: 'Canceled request', createdAt: 1 };
    const original = { ...makeAgent(), queueRevision: 1, queuedMessages: [queued], lastActivity: 10 };
    vi.mocked(api.getAgent).mockResolvedValue(original);
    mount();
    await screen.findByText('Canceled request');
    await emitSnapshot({ ...original, queueRevision: 2, queuedMessages: [] });
    await emitSnapshot(original);
    await act(async () => socket.simulateEvent('connect'));
    expect(screen.queryByText('Canceled request')).not.toBeInTheDocument();
  });

  it('handles cancellation responses that arrive out of order', async () => {
    const first = { id: 'first', text: 'first queued', createdAt: 1 };
    const second = { id: 'second', text: 'second queued', createdAt: 2 };
    const original = { ...makeAgent(), queueRevision: 2, queuedMessages: [first, second], lastActivity: 10 };
    vi.mocked(api.getAgent).mockResolvedValue(original);
    let resolveFirst!: (agent: Agent) => void;
    let resolveSecond!: (agent: Agent) => void;
    vi.mocked(api.cancelQueuedMessage)
      .mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve; }))
      .mockReturnValueOnce(new Promise(resolve => { resolveSecond = resolve; }));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /first queued/ }));
    fireEvent.click(screen.getByRole('button', { name: /second queued/ }));
    await act(async () => resolveSecond({ ...original, queueRevision: 4, queuedMessages: [] }));
    await act(async () => resolveFirst({ ...original, queueRevision: 3, queuedMessages: [second] }));
    expect(screen.queryByText('first queued')).not.toBeInTheDocument();
    expect(screen.queryByText('second queued')).not.toBeInTheDocument();
  });

  it('isolates messages and drafts when switching agent routes', async () => {
    vi.mocked(api.getAgent).mockImplementation(async id => makeAgent(id));
    mount();
    await screen.findByText('Only alpha history');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Alpha draft' } });
    fireEvent.click(screen.getByText('Switch to beta'));
    await screen.findByText('Only beta history');
    expect(screen.queryByText('Only alpha history')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('');
  });

  it('ignores an earlier agent request that resolves after navigation', async () => {
    let resolveAlpha!: (agent: Agent) => void;
    vi.mocked(api.getAgent).mockReturnValueOnce(new Promise(resolve => { resolveAlpha = resolve; }))
      .mockResolvedValueOnce(makeAgent('beta'));
    mount();
    fireEvent.click(screen.getByText('Switch to beta'));
    await screen.findByText('Only beta history');
    await act(async () => resolveAlpha(makeAgent()));
    expect(screen.queryByText('Only alpha history')).not.toBeInTheDocument();
    expect(screen.getByText('Only beta history')).toBeInTheDocument();
  });

  it('clears history on remote reset without allowing a stale fetch to restore it', async () => {
    const agent = makeAgent();
    const reset = { ...agent, messages: [], historyRevision: 1 };
    let resolveOld!: (agent: Agent) => void;
    vi.mocked(api.getAgent).mockResolvedValueOnce(agent)
      .mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; }))
      .mockResolvedValue(reset);
    mount();
    await screen.findByText('Only alpha history');
    act(() => socket.simulateEvent('connect'));
    await emitSnapshot(reset);
    expect(screen.queryByText('Only alpha history')).not.toBeInTheDocument();
    await act(async () => resolveOld(agent));
    await emitSnapshot(agent);
    expect(screen.queryByText('Only alpha history')).not.toBeInTheDocument();
    expect(api.getAgent).toHaveBeenCalledTimes(3);
  });

  it('refetches full retained messages after a remote rewind', async () => {
    const agent = makeAgent();
    const retained = createMockMessage({ content: 'Full retained response' });
    const restored = { ...agent, messages: [retained], historyRevision: 1 };
    vi.mocked(api.getAgent).mockResolvedValueOnce(agent).mockResolvedValue(restored);
    mount();
    await screen.findByText('Only alpha history');
    await emitSnapshot({ ...restored, messages: [{ ...retained, content: 'Truncated preview' }] });
    expect(await screen.findByText('Full retained response')).toBeInTheDocument();
    expect(screen.queryByText('Only alpha history')).not.toBeInTheDocument();
    expect(screen.queryByText('Truncated preview')).not.toBeInTheDocument();
  });

  it('replaces history on reconnect when a reset was missed', async () => {
    const agent = makeAgent();
    vi.mocked(api.getAgent).mockResolvedValueOnce(agent)
      .mockResolvedValue({ ...agent, historyRevision: 1, messages: [] });
    mount();
    await screen.findByText('Only alpha history');
    await act(async () => socket.simulateEvent('connect'));
    expect(screen.queryByText('Only alpha history')).not.toBeInTheDocument();
  });

  it('keeps loaded full messages on ordinary summary updates', async () => {
    const agent = makeAgent();
    vi.mocked(api.getAgent).mockResolvedValue(agent);
    mount();
    await screen.findByText('Only alpha history');
    await emitSnapshot({ ...agent, messages: [] });
    expect(screen.getByText('Only alpha history')).toBeInTheDocument();
    expect(api.getAgent).toHaveBeenCalledTimes(1);
  });

  it('ignores an older page that resolves after a history reset', async () => {
    const agent = paginatedAgent();
    let resolvePage!: (agent: Agent) => void;
    const reset = { ...agent, historyRevision: 1, messages: [], messagePage: undefined };
    vi.mocked(api.getAgent).mockResolvedValueOnce(agent)
      .mockReturnValueOnce(new Promise(resolve => { resolvePage = resolve; }))
      .mockResolvedValue(reset);
    mount();
    await screen.findAllByText('Global message 10');
    fireEvent.click(screen.getByText('Load earlier test page'));
    await emitSnapshot(reset);
    await act(async () => resolvePage(makeAgent()));
    expect(screen.queryByText('Only alpha history')).not.toBeInTheDocument();
    expect(screen.queryAllByText('Global message 10')).toHaveLength(0);
  });
});

describe('Paginated history turn selection', () => {
  it('restores the global turn index rather than the page-local index', () => {
    const onRestore = vi.fn();
    render(<HistoryPicker agent={paginatedAgent()} historyPickerIdx={5} historyRestoringIdx={null}
      onClose={vi.fn()} onHover={vi.fn()} onRestore={onRestore} t={key => key} />);
    fireEvent.click(screen.getByText('Global message 10'));
    expect(onRestore).toHaveBeenCalledWith(5);
    fireEvent.click(screen.getByText('Global message 58'));
    expect(onRestore).toHaveBeenLastCalledWith(29);
  });

  it('uses original global indices when reselecting a pre-restore turn', () => {
    const agent = paginatedAgent();
    agent.preRestoreUserTurns = [{ id: 'original-first', content: 'Original first turn', timestamp: 0 }];
    const onRestore = vi.fn();
    render(<HistoryPicker agent={agent} historyPickerIdx={0} historyRestoringIdx={null}
      onClose={vi.fn()} onHover={vi.fn()} onRestore={onRestore} t={key => key} />);
    fireEvent.click(screen.getByText('Original first turn'));
    expect(onRestore).toHaveBeenCalledWith(0);
  });

  it('uses global indices for keyboard selection after reconnecting', async () => {
    const agent = paginatedAgent();
    vi.mocked(api.getAgent).mockResolvedValue(agent);
    mount();
    await screen.findAllByText('Global message 10');
    await act(async () => socket.simulateEvent('connect'));
    openPicker();
    await screen.findByRole('button', { name: /Global message 0/ });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(api.restoreConversation).toHaveBeenCalledWith('alpha', 28, false, true, 'message-56'));
  });

  it('preserves the earliest loaded page offset when fetching the latest page', async () => {
    const agent = paginatedAgent();
    const earlier = { ...agent, messages: [createMockMessage({ id: 'earlier', role: 'user', content: 'Earlier turn', timestamp: 1 })],
      messagePage: { hasMore: true, total: 60, oldestMessageId: 'earlier', userTurnOffset: 4 } };
    vi.mocked(api.getAgent).mockResolvedValueOnce(agent).mockResolvedValueOnce(earlier).mockResolvedValue(agent);
    mount();
    await screen.findAllByText('Global message 10');
    fireEvent.click(screen.getByText('Load earlier test page'));
    await screen.findAllByText('Earlier turn');
    await act(async () => socket.simulateEvent('connect'));
    openPicker();
    await screen.findByRole('button', { name: /Global message 0/ });
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(api.restoreConversation).toHaveBeenCalledWith('alpha', 29, false, true, 'message-58'));
  });
});

describe('Send response history merging', () => {
  it('ignores messages and queues from a previous history revision', () => {
    const current = { ...makeAgent(), historyRevision: 1, messages: [] };
    expect(mergeSentMessage(current, { agent: makeAgent(), queuedMessage: { id: 'old', text: 'old', createdAt: 1 } })).toBe(current);
  });

  it('replaces history when a response contains a newer revision', () => {
    const next = { ...makeAgent(), historyRevision: 1, messages: [] };
    expect(mergeSentMessage(makeAgent(), { agent: next })).toBe(next);
  });

  it('resets the page offset when a full send response supplies the earlier history', () => {
    const current = paginatedAgent();
    const full = { ...current, messagePage: undefined,
      messages: [...Array.from({ length: 10 }, (_, index) => createMockMessage({
        id: `message-${index}`, role: index % 2 === 0 ? 'user' : 'assistant', timestamp: index,
      })), ...current.messages] };
    const merged = mergeSentMessage(current, { agent: full });
    expect(merged.messages).toHaveLength(60);
    expect(merged.messagePage?.userTurnOffset).toBe(0);
    expect(merged.messagePage?.hasMore).toBe(false);
  });
});
