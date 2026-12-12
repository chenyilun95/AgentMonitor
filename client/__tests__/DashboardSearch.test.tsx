import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useSearchParams } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dashboard } from '../src/pages/Dashboard';
import { api } from '../src/api/client';
import { getSocket } from '../src/api/socket';
import { LanguageProvider } from '../src/i18n';
import { createMockAgent, createMockSocket } from './helpers';
import type { AgentHistorySearchHit } from '@agent-monitor/shared';

vi.mock('../src/api/client', () => ({
  api: {
    getAgents: vi.fn(),
    searchAgentHistory: vi.fn(),
    getSettings: vi.fn(),
    getSavedDirectories: vi.fn(),
    getDirectoryGitInfo: vi.fn(),
  },
}));

vi.mock('../src/api/socket', () => ({ getSocket: vi.fn() }));

function historyHit(agentId: string, agentName: string, text = 'Earlier authentication discussion'): AgentHistorySearchHit {
  return {
    agentId, agentName, provider: 'codex', directory: '/tmp/other-project',
    messageId: 'old-message', role: 'assistant', timestamp: 1000,
    snippets: [{ field: 'content', text }],
  };
}

function DashboardSearchHarness() {
  const [params, setParams] = useSearchParams();
  return (
    <>
      <input
        id="agent-action-input"
        aria-label="Shared navigation input"
        value={params.get('q') || ''}
        onChange={event => setParams({ search: '1', q: event.target.value })}
      />
      <Dashboard />
    </>
  );
}

describe('Dashboard search', () => {
  let socket: ReturnType<typeof createMockSocket>;

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('agentmonitor-lang', 'en');
    localStorage.setItem('agentmonitor-show-external', 'false');
    socket = createMockSocket();
    vi.mocked(getSocket).mockReturnValue(socket as unknown as ReturnType<typeof getSocket>);
    vi.mocked(api.getAgents).mockResolvedValue([
      createMockAgent({ id: 'alpha', name: 'Alpha agent', lastActivity: 3000 }),
      createMockAgent({ id: 'beta', name: 'Beta agent', lastActivity: 2000, config: {
        provider: 'codex', directory: '/tmp/other-project', prompt: 'Repair login', flags: {},
      } }),
      createMockAgent({ id: 'external', name: 'External alpha', source: 'external', status: 'running' }),
      createMockAgent({ id: 'wiki', name: 'Wiki alpha', labels: { type: 'wiki' } }),
    ]);
    vi.mocked(api.getSettings).mockResolvedValue({
      agentRetentionMs: 86_400_000, promptSuggestions: [], pathHistory: {}, deleteSessionFilesPolicy: 'keep',
    });
    vi.mocked(api.getSavedDirectories).mockResolvedValue({ paths: ['/tmp/empty-project'] });
    vi.mocked(api.getDirectoryGitInfo).mockResolvedValue({ isGit: false });
    vi.mocked(api.searchAgentHistory).mockResolvedValue({ results: [], total: 0, agentCount: 0, offset: 0, limit: 20 });
  });

  afterEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  async function openSearch() {
    render(
      <MemoryRouter initialEntries={['/?search=1']}>
        <LanguageProvider>
          <Routes>
            <Route path="/" element={<DashboardSearchHarness />} />
            <Route path="/agent/beta" element={<div>Beta conversation</div>} />
            <Route path="/create" element={<div>Create agent form</div>} />
          </Routes>
        </LanguageProvider>
      </MemoryRouter>,
    );
    await screen.findByText('Alpha agent');
    return screen.getByRole('textbox', { name: 'Shared navigation input' });
  }

  it('renders results controls without adding another search input', async () => {
    await openSearch();
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(api.searchAgentHistory).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Search', exact: true })).not.toBeInTheDocument();
    expect(document.querySelector('.dashboard-primary-actions')).toBeNull();
  });

  it('searches full history on the server, displays excerpts and opens matching agents', async () => {
    vi.mocked(api.searchAgentHistory).mockResolvedValue({
      results: [historyHit('beta', 'Beta agent')], total: 1, agentCount: 1, offset: 0, limit: 20,
    });
    const input = await openSearch();
    fireEvent.change(input, { target: { value: '  authentication  ' } });
    expect(await screen.findByRole('link', { name: 'Beta agent' })).toBeInTheDocument();
    expect(api.searchAgentHistory).toHaveBeenCalledWith('authentication', 0, expect.any(AbortSignal));
    expect(screen.getByText('authentication', { selector: 'mark' })).toBeInTheDocument();
    expect(screen.queryByText('Alpha agent')).not.toBeInTheDocument();
    expect(screen.queryByText('/tmp/empty-project')).not.toBeInTheDocument();
    expect(screen.getByText('1 messages found across 1 agents')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Beta agent'));
    expect(screen.getByText('Beta conversation')).toBeInTheDocument();
  });

  it('includes hidden external and wiki agents without changing visibility preferences', async () => {
    vi.mocked(api.searchAgentHistory).mockResolvedValue({
      results: [historyHit('external', 'External alpha'), historyHit('wiki', 'Wiki alpha')],
      total: 2, agentCount: 2, offset: 0, limit: 20,
    });
    const input = await openSearch();
    expect(screen.queryByText('External alpha')).not.toBeInTheDocument();
    expect(screen.queryByText('Wiki alpha')).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'alpha' } });
    expect(await screen.findByText('External alpha')).toBeInTheDocument();
    expect(screen.getByText('Wiki alpha')).toBeInTheDocument();
    expect(screen.getByText('2 messages found across 2 agents')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel', exact: true }));
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
    expect(input).toHaveFocus();
    expect(screen.queryByText('External alpha')).not.toBeInTheDocument();
    expect(screen.queryByText('Wiki alpha')).not.toBeInTheDocument();
    expect(localStorage.getItem('agentmonitor-show-external')).toBe('false');
  });

  it.each(['project', 'time'])('shows no-results feedback and restores the %s view after clearing', async groupBy => {
    localStorage.setItem('agentmonitor-group-by', groupBy);
    const input = await openSearch();
    fireEvent.change(input, { target: { value: 'nonexistent' } });
    expect(await screen.findByText('No matching historical messages. Try another keyword.')).toBeInTheDocument();
    expect(screen.getByText('0 messages found across 0 agents')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '  ' } });
    expect(screen.getByText('Alpha agent')).toBeInTheDocument();
    expect(screen.getByText('Beta agent')).toBeInTheDocument();
    if (groupBy === 'project') expect(screen.getByText('/tmp/empty-project')).toBeInTheDocument();
  });

  it('refreshes history results and clears the query on cancel', async () => {
    const input = await openSearch();
    fireEvent.change(input, { target: { value: 'renamed' } });
    await screen.findByText('No matching historical messages. Try another keyword.');
    vi.mocked(api.searchAgentHistory).mockResolvedValue({
      results: [historyHit('beta', 'Renamed agent')], total: 1, agentCount: 1, offset: 0, limit: 20,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh results' }));
    await waitFor(() => expect(screen.getByText('Renamed agent')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel', exact: true }));
    expect(screen.getByText('Alpha agent')).toBeInTheDocument();
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
  });

  it('reports search failures instead of presenting them as no matches and supports retry', async () => {
    vi.mocked(api.searchAgentHistory).mockRejectedValueOnce(new Error('Unavailable'));
    const input = await openSearch();
    fireEvent.change(input, { target: { value: 'needle' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('History search failed');
    expect(screen.queryByText('No matching historical messages. Try another keyword.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No matching historical messages. Try another keyword.')).toBeInTheDocument();
  });

  it('paginates results and resets pagination for a new query', async () => {
    vi.mocked(api.searchAgentHistory).mockImplementation(async (_query, offset = 0) => ({
      results: [historyHit('beta', 'Beta agent')], total: 21, agentCount: 1, offset, limit: 20,
    }));
    const input = await openSearch();
    fireEvent.change(input, { target: { value: 'needle' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await waitFor(() => expect(api.searchAgentHistory).toHaveBeenLastCalledWith('needle', 20, expect.any(AbortSignal)));
    expect(await screen.findByRole('button', { name: 'Next' })).toBeDisabled();
    fireEvent.change(input, { target: { value: 'changed' } });
    await waitFor(() => expect(api.searchAgentHistory).toHaveBeenLastCalledWith('changed', 0, expect.any(AbortSignal)));
  });

  it('cancels obsolete requests and ignores late responses', async () => {
    let resolveOld: (value: Awaited<ReturnType<typeof api.searchAgentHistory>>) => void = () => {};
    vi.mocked(api.searchAgentHistory).mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    const input = await openSearch();
    fireEvent.change(input, { target: { value: 'old query' } });
    await waitFor(() => expect(api.searchAgentHistory).toHaveBeenCalledTimes(1));
    const signal = vi.mocked(api.searchAgentHistory).mock.calls[0][2];
    fireEvent.change(input, { target: { value: 'new query' } });
    expect(signal?.aborted).toBe(true);
    await screen.findByText('No matching historical messages. Try another keyword.');
    resolveOld({ results: [historyHit('obsolete', 'Obsolete result')], total: 1, agentCount: 1, offset: 0, limit: 20 });
    await waitFor(() => expect(screen.queryByText('Obsolete result')).not.toBeInTheDocument());
  });

  it('debounces typing and highlights literal special characters without rendering HTML', async () => {
    vi.mocked(api.searchAgentHistory).mockResolvedValue({
      results: [historyHit('beta', 'Beta agent', '<img src=x onerror=alert(1)> literal [a.*]')],
      total: 1, agentCount: 1, offset: 0, limit: 20,
    });
    const input = await openSearch();
    fireEvent.change(input, { target: { value: '[' } });
    fireEvent.change(input, { target: { value: '[a.' } });
    fireEvent.change(input, { target: { value: '[a.*]' } });
    expect(await screen.findByText('[a.*]', { selector: 'mark' })).toBeInTheDocument();
    expect(screen.getByText(/<img src=x onerror=alert\(1\)>/)).toBeInTheDocument();
    expect(document.querySelector('.history-search-result img')).toBeNull();
    expect(api.searchAgentHistory).toHaveBeenCalledTimes(1);
  });
});
