import { useEffect, useState } from 'react';
import type { AgentProvider, RuntimeCapabilities } from '@agent-monitor/shared';
import { api } from '../api/client';
import { useTranslation } from '../i18n';

interface Props {
  provider: AgentProvider;
  model: string;
  capabilities: RuntimeCapabilities | null;
  onModelChange: (model: string) => void;
  onCapabilitiesChange: (capabilities: RuntimeCapabilities) => void;
}

export function ModelCapabilitiesPanel({ provider, model, capabilities, onModelChange, onCapabilitiesChange }: Props) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [connectionId, setConnectionId] = useState('');
  const [apiModel, setApiModel] = useState('');
  const [now, setNow] = useState(Date.now());
  const connections = capabilities?.apiConnections ?? [];
  const connection = connections.find((item) => item.id === connectionId) ?? connections[0];
  const selected = connection?.models.find((item) => item.modelId === apiModel) ?? connection?.models[0];
  const verification = selected?.verification;
  const status = verification?.expiresAt && verification.expiresAt <= now ? 'untested' : verification?.status ?? 'untested';
  const coolingDown = (verification?.retryAt ?? 0) > now;
  const runtime = capabilities?.providers[provider];
  const sources = runtime?.modelDetails?.find((candidate) => candidate.modelId === model)?.sources;

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  async function refresh() {
    setBusy(true);
    setError('');
    try { onCapabilitiesChange(await api.refreshRuntimeCapabilities()); }
    catch { setError(t('models.discoveryError')); }
    finally { setBusy(false); }
  }

  async function verify() {
    if (!connection || !selected || !window.confirm(t('models.confirmBillable'))) return;
    setBusy(true);
    setError('');
    try {
      await api.verifyModel(connection.id, selected.modelId);
      onCapabilitiesChange(await api.getRuntimeCapabilities());
      setNow(Date.now());
    } catch { setError(t('models.verifyError')); }
    finally { setBusy(false); }
  }

  return (
    <div style={{ marginTop: 8, fontSize: 12 }}>
      <label htmlFor="custom-model-id">{t('models.custom')}</label>
      <input id="custom-model-id" value={model === 'default' ? '' : model} maxLength={200}
        onBlur={(event) => onModelChange(event.target.value.trim() || 'default')}
        placeholder={t('models.customPlaceholder')} onChange={(event) => onModelChange(event.target.value || 'default')} />
      <p>{t(!capabilities || capabilities.discoveryState === 'pending'
        ? 'models.discoveryUnknown' : runtime?.available ? 'models.nativeUnknown' : 'models.runtimeMissing')}</p>
      {sources?.length ? <p>{t('models.sources')}: {sources.map((source) => t(`models.source.${source}`)).join(', ')}</p> : null}
      <p>{t('models.scope')}</p>
      <button type="button" className="btn btn-sm btn-outline" disabled={busy} onClick={refresh}>
        {t(busy ? 'common.loading' : 'models.refresh')}
      </button>
      {!!capabilities?.warnings?.length && <p role="status">{t('models.configWarning')}</p>}
      {error && <p role="alert">{error}</p>}
      <details style={{ marginTop: 10 }}>
        <summary>{t('models.apiInventory')}</summary>
        <p>{t('models.apiOnly')}</p>
        {connections.length === 0 ? <p>{t('models.noConnections')}</p> : <>
          <label htmlFor="model-api-connection">{t('models.connection')}</label>
          <select id="model-api-connection" value={connection?.id ?? ''} disabled={busy}
            onChange={(event) => { setConnectionId(event.target.value); setApiModel(''); }}>
            {connections.map((item) => <option key={item.id} value={item.id}>{item.label} · {item.protocol}</option>)}
          </select>
          <label htmlFor="model-api-candidate">{t('models.apiModel')}</label>
          <select id="model-api-candidate" value={selected?.modelId ?? ''} disabled={busy}
            onChange={(event) => setApiModel(event.target.value)}>
            {connection?.models.map((item) => <option key={item.modelId} value={item.modelId}>{item.modelId}</option>)}
          </select>
          <p role="status">{t(connection?.configuration === 'missing' ? 'models.missingCredentials' : `models.status.${status}`)}
            {verification?.httpStatus ? ` · HTTP ${verification.httpStatus}` : ''}
            {verification?.latencyMs !== undefined ? ` · ${verification.latencyMs} ms` : ''}
          </p>
          {verification?.checkedAt && <p>{t('models.checkedAt')}: {new Date(verification.checkedAt).toLocaleString()}</p>}
          {verification?.lastSuccessAt && status !== 'ok' && <p>{t('models.lastSuccessAt')}: {new Date(verification.lastSuccessAt).toLocaleString()}</p>}
          {coolingDown && <p>{t('models.retryAt')}: {new Date(verification!.retryAt!).toLocaleTimeString()}</p>}
          <button type="button" className="btn btn-sm btn-outline" onClick={verify}
            disabled={busy || coolingDown || !selected || connection?.configuration !== 'ready'}>
            {t('models.verify')}
          </button>
        </>}
      </details>
    </div>
  );
}
