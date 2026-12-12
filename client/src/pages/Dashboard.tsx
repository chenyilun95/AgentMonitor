import { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, type Agent, type DeleteSessionFilesPolicy, type DirListing } from '../api/client';
import { getSocket } from '../api/socket';
import { useTranslation } from '../i18n';
import { getAgentStatusClass } from '../lib/agentStatus';
import { AgentHistorySearch } from '../components/AgentHistorySearch';
import { buildCommitPrompt, buildMergeToBasePrompt, buildUpdateFromBasePrompt } from '../lib/commitPrompt';

export function Dashboard() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchParams, setSearchParams] = useSearchParams();
  const showSearch = searchParams.get('search') === '1';
  const searchQuery = searchParams.get('q') || '';
  const [showSettings, setShowSettings] = useState(false);
  const [retentionHours, setRetentionHours] = useState(24);
  const [deleteSessionFilesPolicy, setDeleteSessionFilesPolicy] = useState<DeleteSessionFilesPolicy>('keep');
  const [savedDirectories, setSavedDirectories] = useState<string[]>([]);
  const [directoryDialog, setDirectoryDialog] = useState<{ path: string; listing?: DirListing; error?: string } | null>(null);
  const [newFolder, setNewFolder] = useState<{ name: string; error?: string } | null>(null);
  const [gitInfo, setGitInfo] = useState<Record<string, { isGit: boolean; root?: string; repositoryRoot?: string; branch?: string; upstream?: string }>>({});
  const [gitBusy, setGitBusy] = useState<string | null>(null);
  const [gitErrors, setGitErrors] = useState<Record<string, string>>({});
  const [deleteDialog, setDeleteDialog] = useState<{
    agentId: string;
    agentName: string;
    worktreePath?: string;
    worktreeBranch?: string;
    hasUnintegratedChanges: boolean;
    canPurge: boolean;
    purgeSessionFiles: boolean;
    dontAskAgain: boolean;
    error?: string;
  } | null>(null);
  const [showExternal, setShowExternal] = useState(() => localStorage.getItem('agentmonitor-show-external') !== 'false');
  const [groupBy, setGroupBy] = useState<'time' | 'project'>(() => (
    localStorage.getItem('agentmonitor-group-by') === 'time' ? 'time' : 'project'
  ));
  const navigate = useNavigate();
  const { t, lang, setLang } = useTranslation();

  const closeSearch = () => {
    setSearchParams(current => {
      const next = new URLSearchParams(current);
      next.delete('search');
      next.delete('q');
      return next;
    }, { replace: true });
    document.getElementById('agent-action-input')?.focus();
  };

  const fetchAgents = async (refreshBranches = false) => {
    try {
      const data = await api.getAgents(refreshBranches);
      setAgents(data);
    } catch (err) {
      console.error('Failed to fetch agents:', err);
    } finally {
      setLoading(false);
    }
  };

  const fetchSettings = async () => {
    try {
      const s = await api.getSettings();
      setRetentionHours(s.agentRetentionMs / 3_600_000);
      setDeleteSessionFilesPolicy(s.deleteSessionFilesPolicy || 'keep');
      try {
        const saved = await api.getSavedDirectories();
        setSavedDirectories(saved.paths);
      } catch {
        setSavedDirectories(Array.from(new Set(Object.values(s.pathHistory || {}).flat())));
      }
    } catch {
      // ignore
    }
  };

  const handleSaveSettings = async () => {
    await api.updateSettings({
      agentRetentionMs: retentionHours * 3_600_000,
      deleteSessionFilesPolicy,
    });
    setShowSettings(false);
  };

  useEffect(() => {
    let gitRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    void fetchAgents().then(() => {
      // Render cached Agent metadata first. Git commands are synchronous on the
      // server and can be noticeably slower for remote or sleeping volumes.
      if (!cancelled) gitRefreshTimer = setTimeout(() => void fetchAgents(true), 300);
    });
    fetchSettings();

    const socket = getSocket();

    // Real-time: use agent:snapshot to update individual cards without full re-fetch
    const onSnapshot = (data: { agentId: string; agent: Agent }) => {
      if (data.agent) {
        setAgents((prev) => {
          const idx = prev.findIndex((a) => a.id === data.agentId);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = data.agent;
            return next;
          }
          // New agent appeared
          return [...prev, data.agent];
        });
      }
    };

    const onStatus = (data: { agentId: string | null; status: Agent['status'] | 'deleted' }) => {
      if (!data.agentId) {
        fetchAgents();
        return;
      }
      setAgents(prev => data.status === 'deleted'
        ? prev.filter(agent => agent.id !== data.agentId)
        : prev.map(agent => agent.id === data.agentId
          ? { ...agent, status: data.status as Agent['status'] }
          : agent));
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') fetchAgents();
    };

    socket.on('agent:snapshot', onSnapshot);
    socket.on('agent:status', onStatus);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cancelled = true;
      if (gitRefreshTimer) clearTimeout(gitRefreshTimer);
      socket.off('agent:snapshot', onSnapshot);
      socket.off('agent:status', onStatus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  const directoryKey = Array.from(new Set([
    ...savedDirectories,
    ...agents.map(agent => agent.config.directory),
  ])).sort().join('\0');

  useEffect(() => {
    const directories = directoryKey ? directoryKey.split('\0') : [];
    let cancelled = false;
    void Promise.all(directories.map(async directory => {
      try {
        return [directory, await api.getDirectoryGitInfo(directory)] as const;
      } catch {
        return [directory, { isGit: false }] as const;
      }
    })).then(entries => {
      if (!cancelled) setGitInfo(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
  }, [directoryKey]);

  const handleStopAll = async () => {
    await api.stopAllAgents();
    fetchAgents();
  };

  const executeDelete = async (
    id: string,
    purgeSessionFiles: boolean,
    force?: boolean,
  ) => {
    await api.deleteAgent(id, { purgeSessionFiles, force });
    fetchAgents();
  };

  const handleDelete = async (e: React.MouseEvent, agent: Agent) => {
    e.stopPropagation();
    const isWorktree = agent.workspaceMode === 'worktree' && !!agent.worktreePath;
    if (deleteSessionFilesPolicy !== 'purge' || isWorktree) {
      setDeleteDialog({
        agentId: agent.id,
        agentName: agent.name,
        worktreePath: isWorktree ? agent.worktreePath : undefined,
        worktreeBranch: isWorktree ? agent.worktreeBranch : undefined,
        hasUnintegratedChanges: isWorktree && agent.hasUnintegratedChanges === true,
        canPurge: !!agent.sessionId,
        purgeSessionFiles: deleteSessionFilesPolicy === 'purge' && !!agent.sessionId,
        dontAskAgain: false,
      });
      return;
    }
    try {
      await executeDelete(agent.id, !!agent.sessionId);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteConfirm = async (force?: boolean) => {
    if (!deleteDialog) return;
    const shouldPurge = deleteDialog.canPurge && deleteDialog.purgeSessionFiles;
    if (deleteDialog.dontAskAgain && shouldPurge) {
      const nextPolicy: DeleteSessionFilesPolicy = 'purge';
      await api.updateSettings({ deleteSessionFilesPolicy: nextPolicy });
      setDeleteSessionFilesPolicy(nextPolicy);
    }
    try {
      await executeDelete(
        deleteDialog.agentId,
        shouldPurge,
        force,
      );
      setDeleteDialog(null);
    } catch (err) {
      setDeleteDialog((current) => current ? {
        ...current,
        hasUnintegratedChanges: current.hasUnintegratedChanges || !!current.worktreePath,
        error: err instanceof Error ? err.message : String(err),
      } : current);
      await fetchAgents(true);
    }
  };

  const handleStop = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    await api.stopAgent(id);
    fetchAgents();
  };

  const handleCommit = async (e: React.MouseEvent, agent: Agent) => {
    e.stopPropagation();
    try {
      await api.sendMessage(agent.id, buildCommitPrompt(agent));
      fetchAgents();
    } catch (err) {
      console.error('Failed to send commit prompt:', err);
    }
  };

  const handleWorktreePrompt = async (e: React.MouseEvent, agent: Agent, action: 'update' | 'merge') => {
    e.stopPropagation();
    const key = `${action}:${agent.id}`;
    setGitBusy(key);
    try {
      const prompt = action === 'update'
        ? buildUpdateFromBasePrompt(agent)
        : buildMergeToBasePrompt(agent);
      await api.sendMessage(agent.id, prompt);
      await fetchAgents();
    } catch (err) {
      console.error(`Failed to send Worktree ${action} prompt:`, err);
    } finally {
      setGitBusy(null);
    }
  };

  const handleIntegrateAndDelete = async (e: React.MouseEvent, agent: Agent) => {
    e.stopPropagation();
    const key = `integrate-delete:${agent.id}`;
    setGitBusy(key);
    setGitErrors((prev) => ({ ...prev, [key]: '' }));
    try {
      await api.integrateAndDeleteAgent(agent.id, buildCommitPrompt(agent));
      await fetchAgents();
    } catch (err) {
      setGitErrors((prev) => ({
        ...prev,
        [key]: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setGitBusy(null);
    }
  };

  const handleNewPath = () => {
    setNewFolder(null);
    setDirectoryDialog({ path: '' });
  };

  const closeDirectoryDialog = () => {
    setNewFolder(null);
    setDirectoryDialog(null);
  };

  const browseDirectory = async (path?: string) => {
    setNewFolder(null);
    try {
      const listing = await api.listDirectory(path?.trim() || undefined);
      setDirectoryDialog(current => ({ path: current?.path || listing.path, listing }));
    } catch (err) {
      setDirectoryDialog(current => ({ path: current?.path || path || '', error: String(err) }));
    }
  };

  const createFolder = async (parent: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      await api.createDirectory(parent, trimmed);
      setNewFolder(null);
      await browseDirectory(parent);
    } catch (err) {
      setNewFolder({ name, error: err instanceof Error ? err.message : String(err) });
    }
  };

  const saveSelectedDirectory = async (path: string) => {
    try {
      const saved = await api.saveDirectory(path.trim());
      setSavedDirectories((prev) => (
        prev.includes(saved.path) ? prev : [saved.path, ...prev]
      ));
      setGroupBy('project');
      localStorage.setItem('agentmonitor-group-by', 'project');
      closeDirectoryDialog();
    } catch (err) {
      setDirectoryDialog(current => ({ path: current?.path || path, listing: current?.listing, error: String(err) }));
    }
  };

  const runGitAction = async (key: string, action: () => Promise<unknown>) => {
    setGitBusy(key);
    setGitErrors((prev) => ({ ...prev, [key]: '' }));
    try {
      await action();
      await fetchAgents();
    } catch (err) {
      setGitErrors((prev) => ({
        ...prev,
        [key]: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setGitBusy(null);
    }
  };

  const handleDeletePath = async (path: string) => {
    try {
      await api.deleteSavedDirectory(path);
      setSavedDirectories((prev) => prev.filter((item) => item !== path));
    } catch (err) {
      window.alert(String(err));
    }
  };

  const handleRename = async (e: React.MouseEvent, agent: Agent) => {
    e.stopPropagation();
    const nextName = window.prompt(t('chat.renamePrompt'), agent.name)?.trim();
    if (!nextName || nextName === agent.name) return;

    setAgents((prev) => prev.map((item) => (
      item.id === agent.id ? { ...item, name: nextName } : item
    )));
    try {
      await api.renameAgent(agent.id, nextName);
    } catch (err) {
      console.error('Failed to rename agent:', err);
      fetchAgents();
    }
  };

  const formatDuration = (createdAt: number, lastActivity: number) => {
    const now = Date.now();
    const elapsed = Math.floor((lastActivity - createdAt) / 1000);
    const h = Math.floor(elapsed / 3600);
    const m = Math.floor((elapsed % 3600) / 60);
    const s = elapsed % 60;
    const duration = h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${s}s` : `${s}s`;

    const agoSec = Math.floor((now - lastActivity) / 1000);
    const ago = agoSec < 60 ? `${agoSec}s ago`
      : agoSec < 3600 ? `${Math.floor(agoSec / 60)}m ago`
      : `${Math.floor(agoSec / 3600)}h ago`;

    return `${duration} · ${ago}`;
  };

  const getLastMessage = (agent: Agent) => {
    if (agent.messages.length === 0) return t('dashboard.noMessages');
    const last = agent.messages[agent.messages.length - 1];
    const text = last.content;
    return text.length > 100 ? text.slice(0, 100) + '...' : text;
  };

  const formatStatus = (status: Agent['status']) => {
    switch (status) {
      case 'waiting_input':
        return t('dashboard.status.needsInput');
      case 'running':
        return t('dashboard.status.running');
      case 'stopped':
        return t('dashboard.status.stopped');
      case 'error':
        return t('dashboard.status.error');
      default:
        return status;
    }
  };

  if (loading) return <div>{t('common.loading')}</div>;

  const activeExternalAgents = agents.filter(
    (a) => a.source === 'external' && (a.status === 'running' || a.status === 'waiting_input'),
  );
  const isSearching = showSearch && searchQuery.trim().length > 0;
  const displayAgents = agents.filter((a) => {
    if (a.labels?.type === 'wiki') return false;
    return true;
  }).sort((a, b) => {
    const byLastActivity = b.lastActivity - a.lastActivity;
    if (byLastActivity !== 0) return byLastActivity;
    return b.createdAt - a.createdAt;
  });

  const visibleAgents = displayAgents.filter(agent => showExternal || agent.source !== 'external');
  const waitingInputAgents = visibleAgents.filter(a => a.status === 'waiting_input');
  const STALE_MS = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const staleWorktreeAgents = visibleAgents.filter(a =>
    a.worktreeBranch && a.status !== 'running' && a.hasUnintegratedChanges === true && (now - a.lastActivity > STALE_MS)
  );

  const renderAgentCard = (agent: Agent) => {
    const contextTotal = agent.contextWindow?.total ?? 0;
    const rawContextPercent = contextTotal > 0
      ? (agent.contextWindow!.used / contextTotal) * 100
      : 0;
    const contextPercent = Math.max(0, Math.min(100, rawContextPercent));

    return (
      <div
        key={agent.id}
        className="card"
        onClick={() => navigate(`/agent/${agent.id}`)}
      >
        <div className="card-header">
          <span className="card-name">
            <span className={`provider-badge provider-${agent.config.provider || 'claude'}`}>
              {(agent.config.provider || 'claude').toUpperCase()}
            </span>
            {agent.source === 'external' && (
              <span className="provider-badge" style={{ background: 'var(--primary)', color: '#fff', marginLeft: 4 }}>{t('dashboard.externalBadge')}</span>
            )}
            <span className="agent-title-text">{agent.name}</span>
            <button
              type="button"
              className="agent-rename-btn"
              aria-label={`${t('chat.slashRename')}: ${agent.name}`}
              title={t('chat.slashRename')}
              onClick={(e) => handleRename(e, agent)}
            >
              &#9998;
            </button>
          </span>
          <span className={`status status-${getAgentStatusClass(agent.status)}`}>
            <span className="status-dot" />
            {formatStatus(agent.status)}
          </span>
        </div>

        <div className="card-meta">
          <span className="card-meta-item" title={agent.config.directory}>
            <span className="card-meta-icon">&#128193;</span>
            {agent.projectName || agent.config.directory.split('/').pop()}
            {agent.workspaceMode === 'direct' ? (
              <>
                <span className="card-direct" title={t('workspaceMode.directTooltip')}>
                  <span className="direct-icon" aria-hidden>🔗</span>
                  {agent.baseBranch ? `${agent.baseBranch} (Direct Edit)` : t('workspaceMode.direct')}
                </span>
                {agent.currentBranch && agent.baseBranch && agent.currentBranch !== agent.baseBranch && (
                  <span
                    className="branch-drift-badge"
                    title={t('workspaceMode.branchDriftWarning', { initial: agent.baseBranch, current: agent.currentBranch })}
                  >
                    {agent.currentBranch}
                  </span>
                )}
              </>
            ) : agent.worktreeBranch ? (
              <>
                <span className="card-branch" title={agent.worktreeBranch}>
                  <svg className="branch-icon" viewBox="0 0 16 16" width="12" height="12" fill="currentColor">
                    <path d="M9.5 3.25a2.25 2.25 0 1 1 3 2.122V6A2.5 2.5 0 0 1 10 8.5H6a1 1 0 0 0-1 1v1.128a2.251 2.251 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.5 0v1.836A2.492 2.492 0 0 1 6 7h4a1 1 0 0 0 1-1v-.628A2.25 2.25 0 0 1 9.5 3.25Zm-6 0a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Zm8.25-.75a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM4.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z" />
                  </svg>
                  {agent.baseBranch
                    ? `${agent.baseBranch} (Worktree-${agent.worktreeBranch.replace(/^agent-/, '')})`
                    : t('workspaceMode.worktreeChip', { branch: agent.worktreeBranch.replace(/^agent-/, '') })}
                </span>
                {agent.status !== 'running' && agent.hasUnintegratedChanges === true && (now - agent.lastActivity > STALE_MS) && (
                  <span className="stale-worktree-badge">{t('dashboard.staleWorktreeBadge')}</span>
                )}
              </>
            ) : null}
          </span>
          {agent.prUrl && (
            <a
              className="card-pr-link"
              href={agent.prUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
            >
              <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor">
                <path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z" />
              </svg>
              PR #{agent.prUrl.split('/').pop()}
            </a>
          )}
        </div>

        <div className="card-meta">
          {typeof agent.config.flags.model === 'string' && agent.config.flags.model && (
            <span className="card-meta-item">
              <svg className="card-meta-icon" viewBox="0 0 16 16" width="12" height="12" fill="currentColor">
                <path d="M5.433 2.304A4.492 4.492 0 0 0 3.5 6c0 1.598.832 3.002 2.09 3.802.518.328.929.923.902 1.64v.008l-.164 3.092a.75.75 0 1 1-1.498-.08l.164-3.084c.007-.13-.112-.383-.527-.626A5.98 5.98 0 0 1 1.5 6a5.993 5.993 0 0 1 2.567-4.92.75.75 0 1 1 .866 1.224Zm5.135 0a.75.75 0 0 1 .866-1.224A5.993 5.993 0 0 1 14 6a5.98 5.98 0 0 1-2.967 5.178c-.414.243-.534.496-.527.626l.164 3.084a.75.75 0 1 1-1.498.08l-.164-3.092v-.008c-.027-.717.384-1.312.902-1.64A4.492 4.492 0 0 0 12 6a4.492 4.492 0 0 0-1.433-3.696Z" />
              </svg>
              {String(agent.config.flags.model)}
            </span>
          )}
          {agent.contextWindow && contextTotal > 0 && (
            <span className="card-meta-item card-context">
              <span className="card-context-bar">
                <span
                  className="card-context-fill"
                  style={{ width: `${contextPercent}%` }}
                />
              </span>
              {Math.round(contextPercent)}%
            </span>
          )}
        </div>

        <div className="card-body">
          {agent.currentTask || getLastMessage(agent)}
        </div>

        {agent.mcpServers && agent.mcpServers.length > 0 && (
          <div className="card-mcp">
            {agent.mcpServers.map((s) => (
              <span key={s} className="card-mcp-tag">{s}</span>
            ))}
          </div>
        )}

        <div className="card-footer">
          <span>{formatDuration(agent.createdAt, agent.lastActivity)}</span>
          {agent.costUsd !== undefined && (
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              ${agent.costUsd.toFixed(4)}
            </span>
          )}
          {agent.tokenUsage && (
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {agent.tokenUsage.input + agent.tokenUsage.output} {t('common.tokens')}
            </span>
          )}
        </div>
        <div className="card-actions">
          <button
            className="btn btn-sm btn-outline"
            onClick={(e) => { e.stopPropagation(); navigate(`/create?from=${agent.id}`); }}
            title={t('dashboard.cloneAgent')}
          >
            {t('dashboard.clone')}
          </button>
          <button
            className="btn btn-sm btn-outline"
            onClick={(e) => handleCommit(e, agent)}
            title={t(agent.workspaceMode !== 'direct' && agent.worktreeBranch
              ? 'dashboard.commitWorktreeTooltip'
              : 'dashboard.commitTooltip')}
          >
            {t(agent.workspaceMode !== 'direct' && agent.worktreeBranch
              ? 'dashboard.commitWorktree'
              : 'dashboard.commit')}
          </button>
          {agent.workspaceMode !== 'direct' && agent.worktreeBranch && agent.baseBranch && (
            <>
              <button
                className="btn btn-sm btn-outline"
                disabled={agent.status === 'running' || agent.status === 'waiting_input' || gitBusy === `update:${agent.id}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleWorktreePrompt(e, agent, 'update');
                }}
                title={t('dashboard.updateFromBase', { branch: agent.baseBranch })}
              >
                {t('dashboard.updateFromBase', { branch: agent.baseBranch })}
              </button>
              <button
                className="btn btn-sm btn-outline"
                disabled={agent.status === 'running' || agent.status === 'waiting_input' || gitBusy === `merge:${agent.id}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleWorktreePrompt(e, agent, 'merge');
                }}
                title={t('dashboard.mergeToBase', { branch: agent.baseBranch })}
              >
                {t('dashboard.mergeToBase', { branch: agent.baseBranch })}
              </button>
            </>
          )}
          {(agent.status === 'running' || agent.status === 'waiting_input') && (
            <button
              className="btn btn-sm btn-outline"
              onClick={(e) => handleStop(e, agent.id)}
            >
              {t('common.stop')}
            </button>
          )}
          {agent.workspaceMode !== 'direct' && agent.worktreeBranch && agent.baseBranch && (
            <>
              <button
                className="btn btn-sm"
                disabled={
                  agent.status === 'running'
                  || agent.status === 'waiting_input'
                  || agent.pendingIntegrationCleanup
                  || gitBusy === `integrate-delete:${agent.id}`
                }
                onClick={(e) => void handleIntegrateAndDelete(e, agent)}
                title={t('dashboard.integrateAndDeleteTooltip', { branch: agent.baseBranch })}
              >
                {agent.pendingIntegrationCleanup
                  ? t('dashboard.integratingAndDeleting')
                  : t('dashboard.integrateAndDelete')}
              </button>
            </>
          )}
          {agent.source === 'external' ? (
            <span
              className="quick-tooltip"
              data-tooltip={t('dashboard.externalDeleteDisabled')}
              style={{ display: 'inline-flex', cursor: 'not-allowed' }}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                className="btn btn-sm btn-danger"
                disabled
                style={{ pointerEvents: 'none', opacity: 0.6 }}
              >
                {t('common.delete')}
              </button>
            </span>
          ) : (
            <button
              className="btn btn-sm btn-danger"
              disabled={agent.workspaceMode === 'worktree' && (
                agent.status === 'running'
                || agent.status === 'waiting_input'
                || agent.pendingIntegrationCleanup
              )}
              onClick={(e) => handleDelete(e, agent)}
              title={agent.workspaceMode === 'worktree'
                ? t('dashboard.deleteWorktreeTooltip', { branch: agent.baseBranch || 'base' })
                : undefined}
            >
              {t('common.delete')}
            </button>
          )}
          {gitErrors[`integrate-delete:${agent.id}`] && (
            <span
              className="directory-git-error"
              role="alert"
              title={gitErrors[`integrate-delete:${agent.id}`]}
            >
              {gitErrors[`integrate-delete:${agent.id}`]}
            </span>
          )}
        </div>
      </div>
    );
  };

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">{t('dashboard.title')}</h1>
        <div className="dashboard-toolbar">
          <div className="dashboard-view-toggle">
            <button
              className={`view-toggle-btn ${groupBy === 'time' ? 'active' : ''}`}
              onClick={() => { setGroupBy('time'); localStorage.setItem('agentmonitor-group-by', 'time'); }}
              title={t('dashboard.groupByTime')}
            >
              {t('dashboard.groupByTime')}
            </button>
            <button
              className={`view-toggle-btn ${groupBy === 'project' ? 'active' : ''}`}
              onClick={() => { setGroupBy('project'); localStorage.setItem('agentmonitor-group-by', 'project'); }}
              title={t('dashboard.groupByProject')}
            >
              {t('dashboard.groupByProject')}
            </button>
          </div>
          <button className="btn btn-outline" onClick={handleNewPath}>
            {t('dashboard.newPath')}
          </button>
          {displayAgents.length > 0 && (
            <button className="btn btn-danger" onClick={handleStopAll}>
              {t('dashboard.stopAll')}
            </button>
          )}
          {(() => {
            const extCount = activeExternalAgents.length;
            if (extCount === 0) return null;
            return (
              <button
                className={`btn ${showExternal ? 'btn-outline' : 'btn-outline'}`}
                onClick={() => {
                  setShowExternal(prev => {
                    const next = !prev;
                    localStorage.setItem('agentmonitor-show-external', String(next));
                    return next;
                  });
                }}
                style={{ fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}
              >
                <span style={{
                  width: 8, height: 8, borderRadius: '50%',
                  background: showExternal ? 'var(--green, #22c55e)' : 'var(--text-muted)',
                  display: 'inline-block',
                }} />
                {showExternal ? t('dashboard.externalShow', { count: extCount }) : t('dashboard.externalHidden', { count: extCount })}
              </button>
            );
          })()}
          <button className="btn btn-outline dashboard-settings-button" onClick={() => setShowSettings(true)} title={t('dashboard.settings')}>
            &#9881;
          </button>
        </div>
      </div>

      {showSearch && (
        <section id="agent-search" className="dashboard-search" role="search" aria-label={t('dashboard.search')}>
          <div className="dashboard-search-controls">
            <p>{searchQuery.trim()
              ? t('dashboard.searchQuery', { query: searchQuery.trim() })
              : t('dashboard.searchFromNav')}</p>
            <button type="button" className="btn btn-outline" onClick={closeSearch}>
              {t('common.cancel')}
            </button>
          </div>
          <p id="agent-search-hint" className="dashboard-search-hint">{t('dashboard.searchHint')}</p>
        </section>
      )}

      {!isSearching && waitingInputAgents.length > 0 && (
        <div className="dashboard-attention">
          <span className="dashboard-attention-label">
            {t('dashboard.needsInputCount', { count: waitingInputAgents.length })}
          </span>
          <div className="dashboard-attention-list">
            {waitingInputAgents.map((waitingAgent) => (
              <button
                key={waitingAgent.id}
                type="button"
                className="dashboard-attention-agent"
                onClick={() => navigate(`/agent/${waitingAgent.id}`)}
              >
                {waitingAgent.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {!isSearching && staleWorktreeAgents.length > 0 && (
        <div className="dashboard-attention dashboard-attention-stale">
          <span className="dashboard-attention-label" style={{ color: 'var(--yellow)' }}>
            {t('dashboard.staleAgentCount', { count: staleWorktreeAgents.length })}
          </span>
          <div className="dashboard-attention-list">
            {staleWorktreeAgents.map((a) => {
              const days = Math.floor((now - a.lastActivity) / (24 * 60 * 60 * 1000));
              return (
                <button
                  key={a.id}
                  type="button"
                  className="dashboard-attention-agent dashboard-attention-agent-stale"
                  onClick={() => navigate(`/agent/${a.id}`)}
                  title={t('dashboard.staleWorktreeBadge')}
                >
                  {a.name} ({days}d)
                </button>
              );
            })}
          </div>
        </div>
      )}

      {isSearching ? (
        <AgentHistorySearch key={searchQuery.trim()} query={searchQuery.trim()} />
      ) : groupBy === 'time' && visibleAgents.length === 0 ? (
        <div style={{ textAlign: 'center', padding: 48, color: 'var(--text-muted)' }}>
          {t('dashboard.empty')}
        </div>
      ) : groupBy === 'project' ? (
        (() => {
          const projectMap = new Map<string, {
            key: string;
            path: string;
            isGit: boolean;
            savedPaths: string[];
            agents: Agent[];
          }>();
          for (const dir of savedDirectories) {
            const info = gitInfo[dir];
            const path = info?.repositoryRoot || info?.root || dir;
            const key = info?.repositoryRoot || info?.root ? `git:${path}` : `dir:${dir}`;
            const existing = projectMap.get(key) || { key, path, isGit: !!info?.isGit, savedPaths: [], agents: [] };
            existing.savedPaths.push(dir);
            projectMap.set(key, existing);
          }
          for (const a of visibleAgents) {
            const path = a.repositoryRoot || a.config.directory;
            const key = a.projectKey || (a.repositoryRoot ? `git:${a.repositoryRoot}` : `dir:${a.config.directory}`);
            const existing = projectMap.get(key) || {
              key,
              path,
              isGit: !!a.repositoryRoot,
              savedPaths: [],
              agents: [],
            };
            existing.agents.push(a);
            projectMap.set(key, existing);
          }
          const groups = Array.from(projectMap.values()).sort((a, b) => {
            const aMax = a.agents.length > 0 ? Math.max(...a.agents.map(x => x.lastActivity)) : 0;
            const bMax = b.agents.length > 0 ? Math.max(...b.agents.map(x => x.lastActivity)) : 0;
            return bMax - aMax;
          });
          if (groups.length === 0) {
            return (
              <div style={{ textAlign: 'center', padding: 48, color: 'var(--text-muted)' }}>
                {t('dashboard.empty')}
              </div>
            );
          }
          return (
            <div className="directory-groups">
              {groups.map((project) => {
                const dir = project.path;
                const groupAgents = project.agents;
                const launchPath = project.savedPaths[0] || groupAgents[0]?.config.directory || dir;
                const runningCount = groupAgents.filter(a => a.status === 'running').length;
                const dirShort = dir.replace(/^\/home\/[^/]+\//, '~/');
                return (
                  <div key={project.key} className="directory-group">
                    <div className="directory-group-header">
                      <div className="directory-group-identity">
                        <span className="directory-group-path" title={dir}>
                          <span className="card-meta-icon">&#128193;</span>
                          {dirShort}
                        </span>
                        {project.savedPaths.length > 0 && groupAgents.length === 0 && (
                          <button
                            type="button"
                            className="directory-group-icon-button directory-group-remove"
                            aria-label={`${t('dashboard.deletePath')}: ${dir}`}
                            title={t('dashboard.deletePath')}
                            onClick={() => void Promise.all(project.savedPaths.map(path => api.deleteSavedDirectory(path))).then(fetchSettings)}
                          >
                            &minus;
                          </button>
                        )}
                      </div>
                      <span className="directory-group-stats">
                        {project.isGit && gitInfo[launchPath]?.branch && (
                          <span>{gitInfo[launchPath].branch} · </span>
                        )}
                        {groupAgents.length} {t('dashboard.agentCount')}
                        {runningCount > 0 && (
                          <span className="directory-group-running"> · {runningCount} {t('dashboard.status.running').toLowerCase()}</span>
                        )}
                      </span>
                      {project.isGit && (
                        <>
                          <button
                            className="btn btn-sm btn-outline"
                            disabled={gitBusy === `pull:${dir}`}
                            onClick={() => void runGitAction(`pull:${dir}`, () => api.pullDirectory(dir))}
                          >
                            {t('dashboard.pull')}
                          </button>
                          {gitErrors[`pull:${dir}`] && (
                            <span className="directory-git-error" role="alert" title={gitErrors[`pull:${dir}`]}>
                              {gitErrors[`pull:${dir}`]}
                            </span>
                          )}
                          <button
                            className="btn btn-sm btn-outline"
                            disabled={gitBusy === `push:${dir}`}
                            onClick={() => void runGitAction(`push:${dir}`, () => api.pushDirectory(dir))}
                          >
                            {t('dashboard.push')}
                          </button>
                          {gitErrors[`push:${dir}`] && (
                            <span className="directory-git-error" role="alert" title={gitErrors[`push:${dir}`]}>
                              {gitErrors[`push:${dir}`]}
                            </span>
                          )}
                        </>
                      )}
                      <button
                        className="btn btn-sm btn-outline"
                        onClick={() => navigate(`/browse?path=${encodeURIComponent(dir)}`)}
                        title={t('dashboard.browseDirectoryFiles')}
                      >
                        {t('dashboard.files')}
                      </button>
                      <div className="directory-group-icon-actions">
                        <button
                          type="button"
                          className="directory-group-icon-button directory-group-create-button directory-group-add directory-group-add-direct"
                          aria-label={t('dashboard.newAgent')}
                          title={t('dashboard.newAgent')}
                          onClick={() => navigate(`/create?directory=${encodeURIComponent(launchPath)}&mode=direct`)}
                        >
                          <span aria-hidden>+</span>
                          <span>Direct</span>
                        </button>
                        {project.isGit && (
                          <button
                            type="button"
                            className="directory-group-icon-button directory-group-create-button directory-group-add directory-group-add-worktree"
                            aria-label={t('dashboard.newWorktreeAgent')}
                            title={t('dashboard.newWorktreeAgent')}
                            onClick={() => navigate(`/create?directory=${encodeURIComponent(launchPath)}&mode=worktree`)}
                          >
                            <span aria-hidden>+</span>
                            <span>Worktree</span>
                          </button>
                        )}
                      </div>
                    </div>
                    {groupAgents.length > 0 && (
                      <div className="card-grid">
                        {groupAgents.map((agent) => renderAgentCard(agent))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })()
      ) : (
        <div className="card-grid">
          {visibleAgents.map((agent) => renderAgentCard(agent))}
        </div>
      )}

      {directoryDialog && (
        <div className="modal-overlay" onClick={closeDirectoryDialog}>
          <div className="modal directory-picker-modal" onClick={(event) => event.stopPropagation()}>
            <div className="directory-picker-header">
              <h2>{t('dashboard.newPath')}</h2>
              <p className="directory-picker-hint">{t('dashboard.newPathHint')}</p>
            </div>
            <div className="directory-picker-input-row">
              <input
                autoFocus
                value={directoryDialog.path}
                placeholder={t('create.workingDirPlaceholder')}
                onChange={(event) => setDirectoryDialog(current => current ? { ...current, path: event.target.value, error: undefined } : null)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && directoryDialog.path.trim()) void saveSelectedDirectory(directoryDialog.path);
                }}
              />
              <button className="btn btn-outline" onClick={() => void browseDirectory(directoryDialog.path)}>{t('common.browse')}</button>
              <button className="btn" disabled={!directoryDialog.path.trim()} onClick={() => void saveSelectedDirectory(directoryDialog.path)}>{t('common.select')}</button>
            </div>
            {directoryDialog.error && <div className="form-error">{directoryDialog.error}</div>}
            {savedDirectories.length > 0 && (
              <div className="directory-picker-section">
                <span className="directory-picker-label">{t('dashboard.savedPaths')}</span>
                <div className="directory-picker-history">
                  {savedDirectories
                    .filter(path => !directoryDialog.path || path.toLowerCase().includes(directoryDialog.path.toLowerCase()))
                    .map(path => (
                      <button key={path} type="button" onClick={() => setDirectoryDialog(current => current ? { ...current, path } : null)}>
                        <span className="directory-picker-history-icon" aria-hidden="true">📁</span>
                        <span className="directory-picker-history-path">{path}</span>
                      </button>
                    ))}
                </div>
              </div>
            )}
            {directoryDialog.listing && (
              <div className="dir-browser directory-picker-browser">
                <div className="directory-picker-current">
                  <code>{directoryDialog.listing.path}</code>
                  <div className="directory-picker-current-actions">
                    {newFolder ? null : (
                      <button className="btn btn-sm btn-outline" onClick={() => setNewFolder({ name: '' })}>
                        {t('dashboard.newFolder')}
                      </button>
                    )}
                    <button className="btn btn-sm" onClick={() => void saveSelectedDirectory(directoryDialog.listing!.path)}>{t('dashboard.selectThisDir')}</button>
                  </div>
                </div>
                {newFolder && (
                  <div className="directory-picker-newfolder">
                    <div className="directory-picker-newfolder-row">
                      <span className="directory-picker-history-icon" aria-hidden="true">📁</span>
                      <input
                        autoFocus
                        value={newFolder.name}
                        placeholder={t('dashboard.newFolderPlaceholder')}
                        onChange={(event) => setNewFolder({ name: event.target.value })}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && newFolder.name.trim()) void createFolder(directoryDialog.listing!.path, newFolder.name);
                          if (event.key === 'Escape') setNewFolder(null);
                        }}
                      />
                      <button className="btn btn-sm" disabled={!newFolder.name.trim()} onClick={() => void createFolder(directoryDialog.listing!.path, newFolder.name)}>{t('common.create')}</button>
                      <button className="btn btn-sm btn-outline" onClick={() => setNewFolder(null)}>{t('common.cancel')}</button>
                    </div>
                    {newFolder.error && <div className="form-error">{newFolder.error}</div>}
                  </div>
                )}
                <div className="directory-picker-entries">
                  {directoryDialog.listing.parent && directoryDialog.listing.parent !== directoryDialog.listing.path && (
                    <button type="button" className="dir-entry is-dir" onClick={() => void browseDirectory(directoryDialog.listing!.parent)}>
                      <span className="directory-picker-history-icon" aria-hidden="true">↩</span>
                      <span>..</span>
                    </button>
                  )}
                  {directoryDialog.listing.entries.filter(entry => entry.isDirectory).map(entry => (
                    <div key={entry.path} className="directory-picker-entry">
                      <button type="button" className="dir-entry is-dir" onClick={() => void browseDirectory(entry.path)}>
                        <span className="directory-picker-history-icon" aria-hidden="true">📁</span>
                        <span className="directory-picker-history-path">{entry.name}</span>
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => void saveSelectedDirectory(entry.path)}>{t('common.select')}</button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {showSettings && (
        <div className="modal-overlay" onClick={() => setShowSettings(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>{t('dashboard.settings')}</h2>
            <div className="form-group">
              <label>{t('dashboard.retentionHours')}</label>
              <input
                type="number"
                min="0"
                step="1"
                value={retentionHours}
                onChange={(e) => setRetentionHours(Math.max(0, Number(e.target.value)))}
                placeholder={t('dashboard.retentionDisabled')}
              />
              {retentionHours === 0 && (
                <small style={{ color: 'var(--text-muted)' }}>{t('dashboard.retentionDisabled')}</small>
              )}
            </div>
            <div className="form-group">
              <label>{t('dashboard.deleteSessionPolicy')}</label>
              <select
                value={deleteSessionFilesPolicy}
                onChange={(e) => setDeleteSessionFilesPolicy(e.target.value as DeleteSessionFilesPolicy)}
              >
                <option value="ask">{t('dashboard.deleteSessionPolicy.ask')}</option>
                <option value="keep">{t('dashboard.deleteSessionPolicy.keep')}</option>
                <option value="purge">{t('dashboard.deleteSessionPolicy.purge')}</option>
              </select>
            </div>
            <div className="form-group">
              <label>{t('nav.language') || 'Language'}</label>
              <select
                value={lang}
                onChange={(e) => setLang(e.target.value as typeof lang)}
              >
                <option value="en">EN</option>
                <option value="zh">中文</option>
              </select>
            </div>
            <div className="form-group">
              <label>{t('nav.scheme') || 'Color Scheme'}</label>
              <select
                value={localStorage.getItem('agentmonitor-scheme') || 'default'}
                onChange={(e) => {
                  const next = e.target.value;
                  if (next === 'default') {
                    document.documentElement.removeAttribute('data-scheme');
                  } else {
                    document.documentElement.setAttribute('data-scheme', next);
                  }
                  localStorage.setItem('agentmonitor-scheme', next);
                }}
              >
                <option value="default">{t('nav.schemeDefault') || 'Default'}</option>
                <option value="terra">{t('nav.schemeTerra') || 'Terra'}</option>
              </select>
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 }}>
              <button className="btn btn-outline" onClick={() => setShowSettings(false)}>
                {t('common.cancel')}
              </button>
              <button className="btn" onClick={handleSaveSettings}>
                {t('common.save')}
              </button>
            </div>
          </div>
        </div>
      )}
      {deleteDialog && (
        <div className="modal-overlay" onClick={() => setDeleteDialog(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>{t('dashboard.deleteConfirmTitle')}</h2>
            <p style={{ color: 'var(--text-secondary)', marginTop: 6, marginBottom: 12 }}>
              {t('dashboard.deleteConfirmMessage', { name: deleteDialog.agentName })}
            </p>
            {deleteDialog.worktreePath && (
              <div style={{
                background: 'var(--bg-secondary)',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: 10,
                marginBottom: 12,
                fontSize: 13,
              }}>
                <div>{t('dashboard.deleteConfirmWorktree')}</div>
                <code style={{ overflowWrap: 'anywhere' }}>{deleteDialog.worktreePath}</code>
                {deleteDialog.worktreeBranch && (
                  <div style={{ marginTop: 6 }}>
                    {t('dashboard.deleteConfirmBranch')} <code>{deleteDialog.worktreeBranch}</code>
                  </div>
                )}
                <div style={{ color: 'var(--danger)', marginTop: 8 }}>
                  {t('dashboard.deleteConfirmWorkspaceWarning')}
                </div>
              </div>
            )}
            {deleteDialog.hasUnintegratedChanges && (
              <div style={{ marginBottom: 12, color: 'var(--danger)' }}>
                {t('dashboard.deleteBlockedUnintegrated')}
              </div>
            )}
            <label className="checkbox-label" style={{ marginBottom: 10 }}>
              <input
                type="checkbox"
                checked={deleteDialog.purgeSessionFiles}
                disabled={!deleteDialog.canPurge}
                onChange={(e) => setDeleteDialog((prev) => prev ? {
                  ...prev,
                  purgeSessionFiles: e.target.checked,
                  dontAskAgain: e.target.checked ? prev.dontAskAgain : false,
                } : prev)}
              />
              {t('dashboard.deleteConfirmPurge')}
            </label>
            {!deleteDialog.canPurge && (
              <small style={{ color: 'var(--text-muted)', display: 'block', marginBottom: 10 }}>
                {t('dashboard.deleteConfirmNoSession')}
              </small>
            )}
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={deleteDialog.dontAskAgain}
                disabled={!deleteDialog.canPurge || !deleteDialog.purgeSessionFiles}
                onChange={(e) => setDeleteDialog((prev) => prev ? { ...prev, dontAskAgain: e.target.checked } : prev)}
              />
              {t('dashboard.deleteConfirmDontAsk')}
            </label>
            {deleteDialog.error && (
              <div style={{ color: 'var(--danger)', marginTop: 12 }}>
                {deleteDialog.error}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 }}>
              <button className="btn btn-outline" onClick={() => setDeleteDialog(null)}>
                {t('common.cancel')}
              </button>
              {deleteDialog.hasUnintegratedChanges ? (
                <button
                  className="btn btn-danger"
                  onClick={() => handleDeleteConfirm(true)}
                >
                  {t('dashboard.forceDeleteAction')}
                </button>
              ) : (
                <button
                  className="btn btn-danger"
                  onClick={() => handleDeleteConfirm()}
                >
                  {t('dashboard.deleteConfirmAction')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
