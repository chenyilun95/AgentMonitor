import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { api } from '../src/api/client';
import { createMockAgent } from './helpers';

vi.mock('../src/hooks/useAuth', () => ({
  useAuth: () => ({ authenticated: true, loading: false }),
}));

vi.mock('../src/pages/AgentChat', () => ({ AgentChat: () => <div>Chat view</div> }));
vi.mock('../src/pages/CreateAgent', async () => {
  const { useLocation } = await import('react-router-dom');
  return { CreateAgent: () => {
    const location = useLocation();
    return <div>Create agent form <span data-testid="prefilled-prompt">{location.state?.initialPrompt}</span></div>;
  } };
});

vi.mock('../src/api/client', () => ({
  api: {
    getWikiConfig: vi.fn(async () => ({ exists: false })),
    createAgent: vi.fn(),
    getAgents: vi.fn(async () => []),
    searchAgentHistory: vi.fn(async () => ({ results: [], total: 0, agentCount: 0, offset: 0, limit: 20 })),
    getSettings: vi.fn(async () => ({
      agentRetentionMs: 86_400_000, deleteSessionFilesPolicy: 'keep', pathHistory: {},
    })),
    getSavedDirectories: vi.fn(async () => ({ paths: [] })),
  },
}));

vi.mock('../src/api/socket', () => ({
  getSocket: () => ({ on: vi.fn(), off: vi.fn() }),
}));

describe('Global agent actions', () => {
  beforeEach(() => {
    localStorage.setItem('agentmonitor-lang', 'en');
    vi.mocked(api.getWikiConfig).mockResolvedValue({ exists: true, wikiDirectory: '/tmp/wiki' });
    vi.mocked(api.createAgent).mockResolvedValue(createMockAgent());
  });

  afterEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  async function renderChat() {
    render(<MemoryRouter initialEntries={['/agent/example']}><App /></MemoryRouter>);
    await screen.findByText('Chat view');
    return within(screen.getByRole('navigation'));
  }

  it('groups one input with default creation and explicit search actions', async () => {
    const nav = await renderChat();
    const form = nav.getByRole('form', { name: 'Create or search agents' });
    expect(within(form).getAllByRole('textbox')).toHaveLength(1);
    expect(within(form).getByRole('button', { name: 'New Agent', exact: true })).toHaveAttribute('type', 'submit');
    const search = nav.getByRole('button', { name: 'Search', exact: true });
    expect(search).toHaveAttribute('type', 'button');
    expect(form).not.toContainElement(search);
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    expect(nav.getByRole('textbox')).toHaveAttribute('placeholder', 'Enter URL, topic name, or paper title...');
  });

  it('keeps only the original input when opening results, cancelling and reopening', async () => {
    const nav = await renderChat();
    fireEvent.click(nav.getByRole('button', { name: 'Search', exact: true }));
    await screen.findByRole('search');
    expect(nav.getByRole('textbox')).toHaveFocus();
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.queryByText('Chat view')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel', exact: true }));
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
    expect(nav.getByRole('textbox')).toHaveFocus();
    fireEvent.click(nav.getByRole('button', { name: 'Search', exact: true }));
    await screen.findByRole('search');
    expect(nav.getByRole('textbox')).toHaveFocus();
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    fireEvent.keyDown(nav.getByRole('textbox'), { key: 'Escape' });
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
  });

  it('opens agent creation directly from chat', async () => {
    vi.mocked(api.getWikiConfig).mockResolvedValue({ exists: false, wikiDirectory: '' });
    const nav = await renderChat();
    fireEvent.click(nav.getByRole('button', { name: 'New Agent', exact: true }));
    expect(await screen.findByText('Create agent form')).toBeInTheDocument();
    expect(screen.getByTestId('prefilled-prompt')).toBeEmptyDOMElement();
  });

  it('submits the shared input as a creation prompt by default, not a search', async () => {
    vi.mocked(api.getWikiConfig).mockResolvedValue({ exists: false, wikiDirectory: '' });
    const nav = await renderChat();
    fireEvent.change(nav.getByRole('textbox'), { target: { value: '  修复登录 & redirects  ' } });
    fireEvent.submit(nav.getByRole('form', { name: 'Create or search agents' }));
    expect(await screen.findByTestId('prefilled-prompt')).toHaveTextContent('修复登录 & redirects');
    expect(api.searchAgentHistory).not.toHaveBeenCalled();
    fireEvent.change(nav.getByRole('textbox'), { target: { value: 'Another task' } });
    fireEvent.submit(nav.getByRole('form', { name: 'Create or search agents' }));
    expect(screen.getByTestId('prefilled-prompt')).toHaveTextContent('Another task');
  });

  it('searches the input instead of creating and updates an already open search', async () => {
    const nav = await renderChat();
    const input = nav.getByRole('textbox');
    fireEvent.change(input, { target: { value: '  历史 & auth?  ' } });
    fireEvent.click(nav.getByRole('button', { name: 'Search', exact: true }));
    await screen.findByRole('search');
    expect(input).toHaveValue('历史 & auth?');
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    await waitFor(() => expect(api.searchAgentHistory).toHaveBeenCalledWith('历史 & auth?', 0, expect.any(AbortSignal)));
    expect(screen.queryByTestId('prefilled-prompt')).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'second query' } });
    fireEvent.click(nav.getByRole('button', { name: 'Search', exact: true }));
    expect(input).toHaveValue('second query');
    await waitFor(() => expect(api.searchAgentHistory).toHaveBeenLastCalledWith('second query', 0, expect.any(AbortSignal)));
    fireEvent.change(input, { target: { value: 'locally edited' } });
    expect(api.searchAgentHistory).toHaveBeenLastCalledWith('second query', 0, expect.any(AbortSignal));
    fireEvent.click(nav.getByRole('button', { name: 'Search', exact: true }));
    await waitFor(() => expect(api.searchAgentHistory).toHaveBeenLastCalledWith('locally edited', 0, expect.any(AbortSignal)));
    expect(api.createAgent).not.toHaveBeenCalled();
  });

  it('does not create an agent while Enter confirms IME composition', async () => {
    vi.mocked(api.getWikiConfig).mockResolvedValue({ exists: false, wikiDirectory: '' });
    const nav = await renderChat();
    const input = nav.getByRole('textbox');
    const form = nav.getByRole('form', { name: 'Create or search agents' });
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: '中文任务' } });
    expect(fireEvent.keyDown(input, { key: 'Enter', isComposing: true })).toBe(false);
    fireEvent.submit(form);
    expect(screen.getByText('Chat view')).toBeInTheDocument();
    fireEvent.compositionEnd(input);
    expect(fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })).toBe(false);
    fireEvent.submit(form);
    expect(await screen.findByTestId('prefilled-prompt')).toHaveTextContent('中文任务');
  });

  it('preserves original source-agent creation when a wiki directory is configured', async () => {
    const nav = await renderChat();
    const input = nav.getByRole('textbox');
    fireEvent.change(input, { target: { value: '  原来的新建任务  ' } });
    fireEvent.submit(nav.getByRole('form', { name: 'Create or search agents' }));
    await waitFor(() => expect(api.createAgent).toHaveBeenCalledWith({
      name: 'wiki-原来的新建任务', directory: '/tmp/wiki', prompt: '原来的新建任务',
      workspaceMode: 'direct', labels: { type: 'wiki', source: '原来的新建任务' },
    }));
    expect(input).toHaveValue('');
    expect(screen.getByText('Chat view')).toBeInTheDocument();
    expect(api.searchAgentHistory).not.toHaveBeenCalled();
  });

  it('restores a linked query in the original input without creating another field', async () => {
    render(<MemoryRouter initialEntries={['/?search=1&q=saved%20query']}><App /></MemoryRouter>);
    await screen.findByRole('search');
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    expect(screen.getByRole('textbox')).toHaveValue('saved query');
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    await waitFor(() => expect(api.searchAgentHistory).toHaveBeenCalledWith('saved query', 0, expect.any(AbortSignal)));
  });
});
