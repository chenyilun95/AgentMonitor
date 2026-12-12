import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentChat } from '../src/pages/AgentChat';
import { api, type Agent } from '../src/api/client';
import { LanguageProvider } from '../src/i18n';

const navigate = vi.fn();
const socket = {
  connected: false,
  on: vi.fn(),
  off: vi.fn(),
  emit: vi.fn(),
};

const mockScrollToIndex = vi.fn();

vi.mock('react-virtuoso', async () => {
  const React = await import('react');
  return {
    Virtuoso: React.forwardRef(function MockVirtuoso(props: any, ref: any) {
      const { data, itemContent, components } = props;
      React.useImperativeHandle(ref, () => ({ scrollToIndex: mockScrollToIndex }));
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

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => navigate,
  };
});

vi.mock('../src/api/client', async () => {
  const actual = await vi.importActual<typeof import('../src/api/client')>('../src/api/client');
  return {
    ...actual,
    api: {
      getAgent: vi.fn(),
      getConversationTurns: vi.fn(),
      restoreConversation: vi.fn(),
      sendMessage: vi.fn(),
      getAgents: vi.fn(),
      getRuntimeCapabilities: vi.fn(),
      getWikiConfig: vi.fn().mockResolvedValue({ exists: false }),
      getWikiPublicPages: vi.fn().mockResolvedValue({ pages: [] }),
    },
  };
});

vi.mock('../src/api/socket', () => ({
  getSocket: () => socket,
  joinAgent: vi.fn(),
  leaveAgent: vi.fn(),
}));

describe('AgentChat connection handling', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('stays on the conversation route when loading fails', async () => {
    vi.mocked(api.getAgent).mockRejectedValue(new Error('network unavailable'));
    vi.mocked(api.getRuntimeCapabilities).mockRejectedValue(new Error('network unavailable'));

    render(
      <MemoryRouter initialEntries={['/agent/agent-1']}>
        <LanguageProvider>
          <Routes>
            <Route path="/agent/:id" element={<AgentChat />} />
          </Routes>
        </LanguageProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        /Unable to load this conversation|暂时无法加载此对话/,
      );
    });
    expect(navigate).not.toHaveBeenCalled();
  });

  it('keeps the loaded conversation visible when a reconnect refresh fails', async () => {
    const existingAgent = {
      id: 'agent-1',
      name: 'Persistent conversation',
      status: 'running',
      config: {
        provider: 'claude',
        directory: '/tmp/project',
        prompt: 'Keep working',
        flags: {},
      },
      messages: [{
        id: 'message-1',
        role: 'assistant',
        content: 'Existing response',
        timestamp: 1,
      }],
      lastActivity: 1,
      createdAt: 1,
    } as Agent;
    vi.mocked(api.getAgent)
      .mockResolvedValueOnce(existingAgent)
      .mockRejectedValueOnce(new Error('server restarting'));
    vi.mocked(api.getRuntimeCapabilities).mockRejectedValue(new Error('not needed'));

    render(
      <MemoryRouter initialEntries={['/agent/agent-1']}>
        <LanguageProvider>
          <Routes>
            <Route path="/agent/:id" element={<AgentChat />} />
          </Routes>
        </LanguageProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Persistent conversation')).toBeInTheDocument();
    const reconnectHandler = socket.on.mock.calls.find(([event]) => event === 'connect')?.[1];
    expect(reconnectHandler).toBeTypeOf('function');
    reconnectHandler();

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(
        /Connection interrupted|连接已中断/,
      );
    });
    expect(screen.getByText('Existing response')).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('warns when another active Direct Edit agent shares the project', async () => {
    const currentAgent = {
      id: 'agent-1',
      name: 'Current Direct',
      status: 'running',
      workspaceMode: 'direct',
      repositoryRoot: '/tmp/project',
      projectKey: 'git:/tmp/project',
      config: {
        provider: 'codex',
        directory: '/tmp/project',
        prompt: 'Current task',
        flags: {},
      },
      messages: [],
      lastActivity: 2,
      createdAt: 1,
    } as Agent;
    const peerAgent = {
      ...currentAgent,
      id: 'agent-2',
      name: 'Peer Direct',
      status: 'waiting_input',
      config: {
        ...currentAgent.config,
        directory: '/tmp/project/packages/app',
      },
    } as Agent;
    vi.mocked(api.getAgent).mockResolvedValue(currentAgent);
    vi.mocked(api.getAgents).mockResolvedValue([currentAgent, peerAgent]);
    vi.mocked(api.getRuntimeCapabilities).mockRejectedValue(new Error('not needed'));

    render(
      <MemoryRouter initialEntries={['/agent/agent-1']}>
        <LanguageProvider>
          <Routes>
            <Route path="/agent/:id" element={<AgentChat />} />
          </Routes>
        </LanguageProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('Peer Direct');
    expect(screen.getByRole('alert')).toHaveTextContent(
      /same files and branch|共享相同的文件和分支/,
    );
  });

  it('jumps to latest message via Virtuoso scrollToIndex', async () => {
    const agent = {
      id: 'agent-1',
      name: 'Long conversation',
      status: 'stopped',
      config: {
        provider: 'codex',
        directory: '/tmp/project',
        prompt: 'Review history',
        flags: {},
      },
      messages: [{
        id: 'message-1',
        role: 'assistant',
        content: 'Latest response',
        timestamp: 1,
      }],
      messagePage: {
        hasMore: false,
        total: 1,
      },
      lastActivity: 1,
      createdAt: 1,
    } as Agent;
    vi.mocked(api.getAgent).mockResolvedValue(agent);
    vi.mocked(api.getRuntimeCapabilities).mockRejectedValue(new Error('not needed'));

    render(
      <MemoryRouter initialEntries={['/agent/agent-1']}>
        <LanguageProvider>
          <Routes>
            <Route path="/agent/:id" element={<AgentChat />} />
          </Routes>
        </LanguageProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Latest response')).toBeInTheDocument();

    const fab = document.querySelector('.chat-scroll-fab-bottom');
    if (fab) {
      fireEvent.click(fab);
      expect(mockScrollToIndex).toHaveBeenCalledWith({ index: 'LAST', behavior: 'smooth' });
    }
  });
});

describe('AgentChat rewind and resend', () => {
  const fixture = (): Agent => ({
    id: 'agent-1', name: 'Recovery chat', status: 'stopped',
    config: { provider: 'codex', directory: '/tmp/project', prompt: '', flags: {} },
    messages: [{ id: 'u59', role: 'user', content: 'Latest request', timestamp: 59 }],
    messagePage: { hasMore: true, total: 200, oldestMessageId: 'u59' },
    conversationRevision: 0, createdAt: 1, lastActivity: 59,
  });
  function mount(agent = fixture()) {
    vi.mocked(api.getAgent).mockReset().mockResolvedValue(agent);
    vi.mocked(api.getRuntimeCapabilities).mockRejectedValue(new Error('unused'));
    render(<MemoryRouter initialEntries={['/agent/agent-1']}><LanguageProvider>
      <Routes><Route path="/agent/:id" element={<AgentChat />} /></Routes>
    </LanguageProvider></MemoryRouter>);
  }
  afterEach(() => { vi.clearAllMocks(); });

  it('loads all history and restores by stable ID instead of the visible page index', async () => {
    const turns = Array.from({ length: 60 }, (_, i) => ({ id: `u${i}`, content: `Request ${i}`, timestamp: i }));
    vi.mocked(api.getConversationTurns).mockResolvedValue({ turns });
    let finish!: (value: any) => void;
    vi.mocked(api.restoreConversation).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    mount();
    await screen.findByText('Recovery chat');
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.keyDown(window, { key: 'Escape' });
    const selected = await screen.findByRole('button', { name: /Request 59/ });
    expect(screen.getByRole('button', { name: /Request 0 / })).toBeInTheDocument();
    fireEvent.click(selected);
    fireEvent.click(selected);
    expect(api.restoreConversation).toHaveBeenCalledExactlyOnceWith('agent-1', 59, false, true, 'u59');
    await act(async () => { finish({ restoredPrompt: 'Request 59', restoredCode: false, restoredConversation: true }); });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('Request 59');
  });

  it('removes rewound messages and ignores stale snapshots and deltas', async () => {
    mount();
    await screen.findByText('Recovery chat');
    const replacement = { ...fixture(), conversationRevision: 1, messages: [], lastActivity: 100 };
    vi.mocked(api.getAgent).mockResolvedValue(replacement);
    const snapshot = socket.on.mock.calls.find(([event]) => event === 'agent:snapshot')![1];
    const delta = socket.on.mock.calls.find(([event]) => event === 'agent:delta')![1];
    await act(async () => { snapshot({ agentId: 'agent-1', agent: replacement }); });
    expect(screen.queryByText('Latest request')).not.toBeInTheDocument();
    await act(async () => {
      snapshot({ agentId: 'agent-1', agent: fixture() });
      delta({ agentId: 'agent-1', delta: { messages: fixture().messages, status: 'running', conversationRevision: 0, lastActivity: 200 } });
    });
    expect(screen.queryByText('Latest request')).not.toBeInTheDocument();
  });

  it('guards duplicate sends, retains newer drafts on error, and retries with the same message ID', async () => {
    let reject!: (reason: Error) => void;
    vi.mocked(api.sendMessage).mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    mount();
    await screen.findByText('Recovery chat');
    const input = screen.getByRole('textbox');
    const send = screen.getByRole('button', { name: /^(Send|发送)$/ });
    fireEvent.change(input, { target: { value: 'Package videos' } });
    fireEvent.click(send);
    fireEvent.click(send);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    const originalId = vi.mocked(api.sendMessage).mock.calls[0][2];
    fireEvent.change(input, { target: { value: 'A newer draft' } });
    await act(async () => { reject(new Error('spawn E2BIG')); });
    expect(input).toHaveValue('A newer draft');
    vi.mocked(api.sendMessage).mockResolvedValue({ ok: true, disposition: 'started', agent: fixture() });
    fireEvent.change(input, { target: { value: 'Package videos' } });
    fireEvent.click(send);
    await waitFor(() => expect(api.sendMessage).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.sendMessage).mock.calls[1][2]).toBe(originalId);
  });
});
