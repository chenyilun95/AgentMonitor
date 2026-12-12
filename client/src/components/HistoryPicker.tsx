import type { AgentClientView } from '@agent-monitor/shared';
import { getHistoryTurns } from '../lib/historyTurns';

type Agent = AgentClientView;

interface HistoryPickerProps {
  agent: Agent | null;
  historyPickerIdx: number;
  historyRestoringIdx: number | null;
  onClose: () => void;
  onRestore: (turnIndex: number) => void;
  onHover: (index: number) => void;
  t: (key: string) => string;
}

export function HistoryPicker({ agent, historyPickerIdx, historyRestoringIdx, onClose, onRestore, onHover, t }: HistoryPickerProps) {
  const { turns: userTurns, offset, currentTurnCount } = getHistoryTurns(agent);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 560, maxHeight: '75vh', display: 'flex', flexDirection: 'column' }}>
        <div className="modal-header">
          <span className="modal-title">{t('chat.historyPickerTitle')}</span>
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{t('chat.historyPickerHint')}</span>
          <button className="btn btn-sm btn-outline" onClick={onClose}>{t('common.cancel')}</button>
        </div>

        <div style={{ overflowY: 'auto', flex: 1 }}>
          {userTurns.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>{t('chat.noHistory')}</div>
          ) : [...userTurns].reverse().map((msg, reverseIndex) => { const turnIndex = offset + userTurns.length - 1 - reverseIndex; const isCurrentOrBefore = turnIndex < currentTurnCount; return (
            <div
              key={msg.id}
              onClick={() => { if (historyRestoringIdx === null) onRestore(turnIndex); }}
              style={{
                padding: '10px 16px',
                cursor: historyRestoringIdx !== null ? 'wait' : 'pointer',
                background: turnIndex === historyPickerIdx ? 'var(--primary-dim)' : 'transparent',
                color: 'var(--text)',
                opacity: isCurrentOrBefore ? 1 : 0.6,
                borderBottom: '1px solid var(--border)',
              }}
              onMouseEnter={() => onHover(turnIndex)}
            >
              <div style={{ fontSize: 13, fontFamily: 'monospace', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {historyRestoringIdx === turnIndex ? t('chat.rewinding') : `${msg.content.slice(0, 80)}${msg.content.length > 80 ? '…' : ''}`}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                Turn {turnIndex + 1} &nbsp;·&nbsp; {new Date(msg.timestamp).toLocaleString()}
                {!isCurrentOrBefore && ' (restored)'}
              </div>
            </div>
          ); })}
        </div>
      </div>
    </div>
  );
}
