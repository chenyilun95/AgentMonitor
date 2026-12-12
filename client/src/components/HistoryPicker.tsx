import type { AgentClientView } from '@agent-monitor/shared';
import { getHistoryTurns } from '../lib/historyTurns';

interface HistoryPickerProps {
  agent?: AgentClientView | null;
  turns?: Array<{ id: string; content: string; timestamp: number }>;
  loading?: boolean;
  error?: string;
  historyPickerIdx: number;
  historyRestoringIdx: number | null;
  onClose: () => void;
  onRestore: (turnIndex: number) => void;
  onHover: (index: number) => void;
  t: (key: string) => string;
}

export function HistoryPicker({ agent, turns, loading, error, historyPickerIdx, historyRestoringIdx, onClose, onRestore, onHover, t }: HistoryPickerProps) {
  const fallback = getHistoryTurns(agent ?? null);
  const userTurns = turns ?? fallback.turns;
  const offset = turns ? 0 : fallback.offset;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={t('chat.historyPickerTitle')} onClick={(e) => e.stopPropagation()} style={{ maxWidth: 560, maxHeight: '75vh', display: 'flex', flexDirection: 'column' }}>
        <div className="modal-header">
          <span className="modal-title">{t('chat.historyPickerTitle')}</span>
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{t('chat.historyPickerHint')}</span>
          <button className="btn btn-sm btn-outline" disabled={historyRestoringIdx !== null} onClick={onClose}>{t('common.cancel')}</button>
        </div>
        <p style={{ padding: '0 16px', fontSize: 13 }}>{t('chat.historyRestoreHelp')}</p>

        <div style={{ overflowY: 'auto', flex: 1 }}>
          {loading ? <div style={{ padding: 24 }}>{t('common.loading')}</div> : error ? <div role="alert" style={{ padding: 24 }}>{error}</div> : userTurns.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>{t('chat.noHistory')}</div>
          ) : [...userTurns].reverse().map((msg, ri) => { const i = offset + userTurns.length - 1 - ri; return (
            <button
              type="button"
              key={msg.id}
              disabled={historyRestoringIdx !== null}
              onClick={() => { if (historyRestoringIdx === null) onRestore(i); }}
              style={{
                padding: '10px 16px',
                cursor: historyRestoringIdx !== null ? 'wait' : 'pointer',
                background: i === historyPickerIdx ? 'var(--primary-dim)' : 'transparent',
                color: 'var(--text)',
                display: 'block', width: '100%', textAlign: 'left', border: 0,
                borderBottom: '1px solid var(--border)',
              }}
              onMouseEnter={() => onHover(i)}
            >
              <div style={{ fontSize: 13, fontFamily: 'monospace', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {historyRestoringIdx === i ? t('chat.rewinding') : `${msg.content.slice(0, 80)}${msg.content.length > 80 ? '…' : ''}`}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                Turn {i + 1} &nbsp;·&nbsp; {new Date(msg.timestamp).toLocaleString()}
                {' · '}{t('chat.historyRestoreAction')}
              </div>
            </button>
          ); })}
        </div>
      </div>
    </div>
  );
}
