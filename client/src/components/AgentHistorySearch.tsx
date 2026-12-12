import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { AgentHistorySearchResponse } from '@agent-monitor/shared';
import { api } from '../api/client';
import { useTranslation } from '../i18n';

function highlight(text: string, query: string) {
  const terms = [...new Set(query.trim().split(/\s+/))]
    .sort((first, second) => second.length - first.length)
    .map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(`(${terms.join('|')})`, 'gi');
  return text.split(pattern).map((part, index) => index % 2 === 1
    ? <mark key={index}>{part}</mark>
    : part);
}

export function AgentHistorySearch({ query }: { query: string }) {
  const { t, lang } = useTranslation();
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<AgentHistorySearchResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(false);
    const timer = setTimeout(async () => {
      try {
        const result = await api.searchAgentHistory(query, offset, controller.signal);
        if (!controller.signal.aborted) setData(result);
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, offset, attempt]);

  if (loading) return <p role="status">{t('dashboard.searchLoading')}</p>;
  if (error) return (
    <div role="alert" className="dashboard-search-error">
      <p>{t('dashboard.searchError')}</p>
      <button type="button" className="btn btn-outline" onClick={() => setAttempt(value => value + 1)}>
        {t('common.retry')}
      </button>
    </div>
  );
  if (!data) return null;

  return (
    <section className="history-search-results" aria-label={t('dashboard.historyResults')}>
      <div className="history-search-summary">
        <p role="status">{t('dashboard.searchResults', { count: data.total, agents: data.agentCount })}</p>
        <button type="button" className="btn btn-sm btn-outline" onClick={() => {
          setOffset(0);
          setAttempt(value => value + 1);
        }}>{t('dashboard.searchRefresh')}</button>
      </div>
      {data.total === 0 && <p>{t('dashboard.searchEmpty')}</p>}
      <ul className="history-search-list">
        {data.results.map(result => (
          <li key={`${result.agentId}:${result.messageId}`} className="history-search-result">
            <div className="history-search-summary">
              <Link to={`/agent/${encodeURIComponent(result.agentId)}`}>
                {result.agentName}
              </Link>
              <span className="history-search-meta">
                {result.provider} · {t(`dashboard.searchRole.${result.role}`)} · {new Date(result.timestamp).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US')}
              </span>
            </div>
            <p className="history-search-meta">{result.directory}</p>
            {result.snippets.map(({ field, text }) => (
              <div key={field} className="history-search-snippet">
                <span className="history-search-meta">{t(`dashboard.searchField.${field}`)}</span>
                <p>{highlight(text, query)}</p>
              </div>
            ))}
          </li>
        ))}
      </ul>
      {(offset > 0 || data.total > data.limit) && (
        <div className="history-search-pagination">
          <button type="button" className="btn btn-outline" disabled={offset === 0} onClick={() => setOffset(value => Math.max(0, value - data.limit))}>
            {t('dashboard.searchPrevious')}
          </button>
          <span>{t('dashboard.searchPage', { start: data.results.length ? offset + 1 : 0, end: offset + data.results.length, total: data.total })}</span>
          <button type="button" className="btn btn-outline" disabled={offset + data.limit >= data.total} onClick={() => setOffset(value => value + data.limit)}>
            {t('dashboard.searchNext')}
          </button>
        </div>
      )}
    </section>
  );
}
