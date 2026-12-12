import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeCapabilities } from '@agent-monitor/shared';
import { ModelCapabilitiesPanel } from '../src/components/ModelCapabilitiesPanel';
import { LanguageProvider } from '../src/i18n';
import { api } from '../src/api/client';

vi.mock('../src/api/client', () => ({ api: {
  refreshRuntimeCapabilities: vi.fn(), verifyModel: vi.fn(), getRuntimeCapabilities: vi.fn(),
} }));

function capabilities(): RuntimeCapabilities {
  return {
    checkedAt: Date.now(), discoveryState: 'ready',
    providers: {
      codex: { available: true, models: ['custom-model'], reasoningEfforts: [], detectedFrom: 'fallback' },
      claude: { available: false, models: [], reasoningEfforts: [], detectedFrom: 'unavailable' },
    },
    apiConnections: [{
      id: 'gemini-api', label: 'Gemini API', protocol: 'chat-completions', scope: 'api-only', configuration: 'ready',
      models: [{ modelId: 'custom-gemini', verification: { status: 'untested' } }],
    }],
  };
}

function renderPanel(value: RuntimeCapabilities | null = capabilities(), provider: 'codex' | 'claude' = 'codex') {
  const onModelChange = vi.fn();
  const onCapabilitiesChange = vi.fn();
  render(<LanguageProvider><ModelCapabilitiesPanel provider={provider} model="saved-model"
    capabilities={value} onModelChange={onModelChange} onCapabilitiesChange={onCapabilitiesChange} /></LanguageProvider>);
  return { onModelChange, onCapabilitiesChange };
}

describe('ModelCapabilitiesPanel', () => {
  beforeEach(() => { localStorage.setItem('agentmonitor-lang', 'en'); });
  afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

  it('shows API-only Gemini without claiming an Agent runner and never probes on render', () => {
    renderPanel();
    expect(screen.getByText(/A Gemini Agent runner is not integrated/)).toBeInTheDocument();
    expect(screen.getByText(/Runtime installed/)).toBeInTheDocument();
    expect(api.verifyModel).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Custom model ID/)).toHaveValue('saved-model');
  });

  it('supports custom IDs and refreshes discovery independently of paid verification', async () => {
    const next = capabilities();
    vi.mocked(api.refreshRuntimeCapabilities).mockResolvedValue(next);
    const { onCapabilitiesChange, onModelChange } = renderPanel();
    fireEvent.change(screen.getByLabelText(/Custom model ID/), { target: { value: 'future-model' } });
    expect(onModelChange).toHaveBeenCalledWith('future-model');
    fireEvent.click(screen.getByRole('button', { name: /Refresh local discovery/ }));
    await waitFor(() => expect(onCapabilitiesChange).toHaveBeenCalledWith(next));
    expect(api.verifyModel).not.toHaveBeenCalled();
  });

  it('requires confirmation and refreshes evidence after explicit verification', async () => {
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.mocked(api.verifyModel).mockResolvedValue({ status: 'ok' });
    vi.mocked(api.getRuntimeCapabilities).mockResolvedValue(capabilities());
    const { onCapabilitiesChange } = renderPanel();
    fireEvent.click(screen.getByText(/API model catalog and checks/));
    fireEvent.click(screen.getByRole('button', { name: /Verify selected API model/ }));
    expect(api.verifyModel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Verify selected API model/ }));
    await waitFor(() => expect(api.verifyModel).toHaveBeenCalledWith('gemini-api', 'custom-gemini'));
    await waitFor(() => expect(onCapabilitiesChange).toHaveBeenCalled());
  });

  it('disables checks with missing local credentials and reports missing runtime separately', () => {
    const value = capabilities();
    value.apiConnections![0].configuration = 'missing';
    renderPanel(value, 'claude');
    fireEvent.click(screen.getByText(/API model catalog and checks/));
    expect(screen.getByText(/No working runtime detected/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Verify selected API model/ })).toBeDisabled();
  });

  it('distinguishes failed discovery and does not hide refresh errors', async () => {
    vi.mocked(api.refreshRuntimeCapabilities).mockRejectedValue(new Error('offline'));
    renderPanel(null);
    expect(screen.getByText(/Local capabilities are not loaded/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Refresh local discovery/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Refresh failed');
  });

  it('shows evidence and disables checks during rate-limit cooldown', () => {
    const value = capabilities();
    value.apiConnections![0].models[0].verification = {
      status: 'error', httpStatus: 429, retryAt: Date.now() + 120_000, expiresAt: Date.now() + 300_000,
    };
    renderPanel(value);
    fireEvent.click(screen.getByText(/API model catalog and checks/));
    expect(screen.getByText(/HTTP 429/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Verify selected API model/ })).toBeDisabled();
  });
});
