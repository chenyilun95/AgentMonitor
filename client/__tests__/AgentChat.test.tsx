import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { LanguageProvider } from '../src/i18n/LanguageContext';
import { AgentChat } from '../src/pages/AgentChat';
import { createMockAgent, createMockMessage, createMockSocket } from './helpers';

vi.mock('react-virtuoso', async () => {
  const React = await import('react');
  return {
    Virtuoso: React.forwardRef(function MockVirtuoso(props: any, ref: any) {
      const { data, itemContent, components } = props;
      React.useImperativeHandle(ref, () => ({ scrollToIndex: vi.fn() }));
      return React.createElement('div', { 'data-testid': 'virtuoso', className: props.className, style: props.style },
        components?.Header ? React.createElement(components.Header) : null,
        data?.map((item: any, index: number) =>
          React.createElement('div', { key: item.id ?? index }, itemContent(index, item)),
        ),
        components?.Footer ? React.createElement(components.Footer) : null,
      );
    }),
  };
});

const mockSocket = createMockSocket();

vi.mock('../src/api/socket', () => ({
  getSocket: () => mockSocket,
  joinAgent: vi.fn(),
  leaveAgent: vi.fn(),
  sendMessage: vi.fn(),
  interruptAgent: vi.fn(),
}));

vi.mock('../src/api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/api/client')>();
  return {
    ...original,
    api: {
      getAgent: vi.fn(),
      getAgents: vi.fn().mockResolvedValue([]),
      getRuntimeCapabilities: vi.fn().mockResolvedValue({}),
      interruptAgent: vi.fn(),
      sendMessage: vi.fn(),
      restoreConversation: vi.fn(),
      setReasoningEffort: vi.fn(),
      getWikiConfig: vi.fn().mockResolvedValue({ exists: false }),
      getWikiPublicPages: vi.fn().mockResolvedValue({ pages: [] }),
    },
  };
});

function renderAgentChat(agentId = 'test-1') {
  return render(
    <MemoryRouter initialEntries={[`/agent/${agentId}`]}>
      <LanguageProvider>
        <Routes>
          <Route path="/agent/:id" element={<AgentChat />} />
        </Routes>
      </LanguageProvider>
    </MemoryRouter>,
  );
}

let apiMock: typeof import('../src/api/client')['api'];

beforeEach(async () => {
  const mod = await import('../src/api/client');
  apiMock = mod.api;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('AgentChat', () => {
  describe('user message delivery', () => {
    it('keeps streamed user turns and replies when an older Enter response arrives', async () => {
      const agent = createMockAgent({ id: 'test-1', messages: [], lastActivity: 1 });
      vi.mocked(apiMock.getAgent).mockResolvedValue(agent);
      let resolveSend!: (value: Awaited<ReturnType<typeof apiMock.sendMessage>>) => void;
      vi.mocked(apiMock.sendMessage).mockReturnValue(new Promise(resolve => { resolveSend = resolve; }));
      renderAgentChat();
      const input = await screen.findByRole('textbox');
      fireEvent.change(input, { target: { value: 'First request' } });
      fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
      expect(apiMock.sendMessage).toHaveBeenCalledOnce();
      const messageId = vi.mocked(apiMock.sendMessage).mock.calls[0][2]!;
      const sent = createMockMessage({ id: messageId, role: 'user', content: 'First request', timestamp: 2 });
      const next = createMockMessage({ role: 'user', content: 'Second request from another tab', timestamp: 3 });
      const reply = createMockMessage({ content: 'Processing second request', timestamp: 4 });
      act(() => {
        mockSocket.simulateEvent('agent:delta', {
          agentId: agent.id,
          delta: { messages: [sent, next, reply], status: 'running', lastActivity: 4 },
        });
      });
      expect(document.querySelectorAll('[data-testid=virtuoso] .chat-message.user')).toHaveLength(2);

      await act(async () => resolveSend({
        ok: true, disposition: 'started',
        agent: { ...agent, status: 'running', messages: [sent], lastActivity: 2 },
      }));
      expect(document.querySelectorAll('[data-testid=virtuoso] .chat-message.user')).toHaveLength(2);
      expect(screen.getByText('Processing second request')).toBeInTheDocument();
    });

    it('shows a queued user turn before output and does not requeue it after a late response', async () => {
      const agent = createMockAgent({ id: 'test-1', status: 'running', messages: [], lastActivity: 1 });
      vi.mocked(apiMock.getAgent).mockResolvedValue(agent);
      let resolveSend!: (value: Awaited<ReturnType<typeof apiMock.sendMessage>>) => void;
      vi.mocked(apiMock.sendMessage).mockReturnValue(new Promise(resolve => { resolveSend = resolve; }));
      renderAgentChat();
      const input = await screen.findByRole('textbox');
      fireEvent.change(input, { target: { value: 'Queued request' } });
      fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
      const messageId = vi.mocked(apiMock.sendMessage).mock.calls[0][2]!;
      expect(document.querySelector('.chat-notify-queue-item')).toHaveTextContent('Queued request');
      expect(document.querySelectorAll('[data-testid=virtuoso] .chat-message.user')).toHaveLength(0);

      const sent = createMockMessage({ id: messageId, role: 'user', content: 'Queued request', timestamp: 3 });
      act(() => {
        mockSocket.simulateEvent('agent:snapshot', {
          agentId: agent.id, agent: { ...agent, queuedMessages: [], lastActivity: 3 },
        });
        mockSocket.simulateEvent('agent:delta', {
          agentId: agent.id,
          delta: { messages: [sent], status: 'running', lastActivity: 3 },
        });
      });
      expect(document.querySelector('.chat-message.user')).toHaveTextContent('Queued request');
      expect(document.querySelector('.thinking-dots')).not.toBeNull();

      const queued = { id: messageId, text: 'Queued request', createdAt: 2 };
      await act(async () => resolveSend({
        ok: true, disposition: 'queued', queuedMessage: queued,
        agent: { ...agent, queuedMessages: [queued], lastActivity: 2 },
      }));
      expect(document.querySelectorAll('[data-testid=virtuoso] .chat-message.user')).toHaveLength(1);
      expect(document.querySelector('.chat-notify-queue-item')).toBeNull();
    });
  });

  describe('hooks ordering (React error #310 regression)', () => {
    it('renders loading state without crashing when agent is null', async () => {
      vi.mocked(apiMock.getAgent).mockReturnValue(new Promise(() => {}));

      expect(() => renderAgentChat()).not.toThrow();
    });

    it('transitions from loading to rendered without hooks error', async () => {
      const agent = createMockAgent({ id: 'test-1', name: 'My Agent' });

      vi.mocked(apiMock.getAgent).mockResolvedValue(agent);

      renderAgentChat();

      await waitFor(() => {
        expect(screen.getByText('My Agent')).toBeInTheDocument();
      });
    });
  });

  describe('normal rendering', () => {
    it('displays agent name and messages', async () => {
      const agent = createMockAgent({
        id: 'test-1',
        name: 'Chat Bot',
        messages: [
          createMockMessage({ role: 'user', content: 'What is 2+2?' }),
          createMockMessage({ role: 'assistant', content: 'The answer is 4.' }),
        ],
      });

      vi.mocked(apiMock.getAgent).mockResolvedValue(agent);

      renderAgentChat();

      await waitFor(() => {
        expect(screen.getByText('Chat Bot')).toBeInTheDocument();
      });

      expect(screen.getAllByText('What is 2+2?').length).toBeGreaterThan(0);
      expect(screen.getByText('The answer is 4.')).toBeInTheDocument();
    });

    it('renders tool messages with tool name', async () => {
      const agent = createMockAgent({
        id: 'test-1',
        messages: [
          createMockMessage({ role: 'user', content: 'Read the file' }),
          createMockMessage({
            role: 'tool',
            content: '',
            toolName: 'Read',
            toolInput: JSON.stringify({ path: '/tmp/foo.txt' }),
            toolResult: 'file contents here',
          }),
        ],
      });

      vi.mocked(apiMock.getAgent).mockResolvedValue(agent);

      renderAgentChat();

      await waitFor(() => {
        expect(screen.getByText('Read')).toBeInTheDocument();
      });
    });

    it('shows thinking indicator when agent is running', async () => {
      const agent = createMockAgent({
        id: 'test-1',
        status: 'running',
        messages: [createMockMessage({ role: 'user', content: 'Do something' })],
      });

      vi.mocked(apiMock.getAgent).mockResolvedValue(agent);

      renderAgentChat();

      await waitFor(() => {
        const thinking = document.querySelector('.thinking-dots');
        expect(thinking).not.toBeNull();
      });
    });
  });

  describe('error handling', () => {
    it('shows retry button when loading fails', async () => {
      vi.mocked(apiMock.getAgent).mockRejectedValue(new Error('Network error'));

      renderAgentChat();

      await waitFor(() => {
        const retryButton = screen.getByRole('button');
        expect(retryButton).toBeInTheDocument();
      });
    });
  });
});
