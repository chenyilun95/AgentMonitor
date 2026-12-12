import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type Server } from 'node:http';
import express from 'express';
import type { Agent, AgentMessage } from '@agent-monitor/shared';
import type { AgentManager } from '../src/services/AgentManager.js';
import { AgentStore } from '../src/store/AgentStore.js';
import { agentRoutes } from '../src/routes/agents.js';
import { searchAgentHistory } from '../src/utils/agentHistorySearch.js';

function makeAgent(id: string, messages: AgentMessage[], overrides: Partial<Agent> = {}): Agent {
  return {
    id, name: `Agent ${id}`, status: 'stopped',
    config: { provider: 'codex', directory: '/tmp/project', prompt: 'Task', flags: {} },
    messages, createdAt: 1, lastActivity: 100, ...overrides,
  };
}

function message(id: string, content: string, timestamp = 1): AgentMessage {
  return { id, content, timestamp, role: 'user' };
}

describe('searchAgentHistory', () => {
  it('searches old messages rather than only the latest preview', () => {
    const agent = makeAgent('one', [
      message('old', 'An old authentication failure'),
      ...Array.from({ length: 100 }, (_, index) => message(`recent-${index}`, 'Unrelated update', index + 2)),
    ]);
    const result = searchAgentHistory([agent], 'authentication');
    expect(result.total).toBe(1);
    expect(result.results[0].messageId).toBe('old');
    expect(result.results[0].agentName).toBe('Agent one');
  });

  it('includes stopped, running, error, external and wiki agents across projects', () => {
    const agents = [
      makeAgent('stopped', [message('first', 'needle')]),
      makeAgent('running', [message('second', 'needle')], { status: 'running' }),
      makeAgent('error', [message('third', 'needle')], { status: 'error' }),
      makeAgent('external', [message('fourth', 'needle')], { source: 'external' }),
      makeAgent('wiki', [message('fifth', 'needle')], { labels: { type: 'wiki' } }),
    ];
    expect(searchAgentHistory(agents, 'needle')).toMatchObject({ total: 5, agentCount: 5 });
  });

  it.each(['user', 'assistant', 'system', 'tool'] as const)('searches %s message content', role => {
    const agent = makeAgent('one', [{ ...message('hit', '匹配中文历史记录'), role }]);
    expect(searchAgentHistory([agent], '中文历史').results[0].role).toBe(role);
  });

  it('matches tool fields and combines keywords across fields of the same message', () => {
    const agent = makeAgent('one', [{
      ...message('tool', ''), role: 'tool', toolName: 'exec_command',
      toolInput: 'npm test', toolResult: 'Authentication Failed',
    }]);
    const result = searchAgentHistory([agent], '  NPM\nFAILED exec_command  ');
    expect(result.total).toBe(1);
    expect(result.results[0].snippets.map(entry => entry.field)).toEqual(['toolName', 'toolInput', 'toolResult']);
    expect(searchAgentHistory([agent], 'npm missing').total).toBe(0);
  });

  it('does not combine unrelated messages or match metadata instead of history', () => {
    const agent = makeAgent('one', [message('first', 'alpha'), message('second', 'beta')], { name: 'only-metadata' });
    expect(searchAgentHistory([agent], 'alpha beta').total).toBe(0);
    expect(searchAgentHistory([agent], 'only-metadata').total).toBe(0);
    expect(searchAgentHistory([agent], '   ').total).toBe(0);
  });

  it('treats regex and SQL characters as literal text', () => {
    const agent = makeAgent('one', [message('hit', "Literal [a.*] 100%_ ' OR 1=1")]);
    expect(searchAgentHistory([agent], '[a.*] 100%_').total).toBe(1);
    expect(searchAgentHistory([agent], '[b.*]').total).toBe(0);
  });

  it('finds matches deep inside large fields and returns bounded excerpts', () => {
    const agent = makeAgent('one', [message('hit', `${'x'.repeat(20_000)} needle ${'y'.repeat(20_000)}`)]);
    const result = searchAgentHistory([agent], 'needle');
    expect(result.results[0].snippets[0].text).toContain('needle');
    expect(result.results[0].snippets[0].text.length).toBeLessThanOrEqual(242);
    expect(JSON.stringify(result).length).toBeLessThan(1000);
  });

  it('paginates with a stable newest-first order and reports total matching agents', () => {
    const agents = [
      makeAgent('beta', [message('new', 'needle', 9), message('older', 'needle', 1)]),
      makeAgent('alpha', [message('same-time', 'needle', 9)]),
    ];
    const first = searchAgentHistory(agents, 'needle', 0, 1);
    const second = searchAgentHistory(agents, 'needle', 1, 1);
    expect(first).toMatchObject({ total: 3, agentCount: 2, offset: 0, limit: 1 });
    expect(first.results[0].agentId).toBe('alpha');
    expect(second.results[0].messageId).toBe('new');
    expect(searchAgentHistory(agents, 'needle', 99, 1).results).toEqual([]);
  });
});

describe('history search API', () => {
  let tempDirectory: string | undefined;
  let server: Server | undefined;

  afterEach(async () => {
    if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    if (tempDirectory) fs.rmSync(tempDirectory, { recursive: true, force: true });
    server = undefined;
    tempDirectory = undefined;
  });

  async function startServer() {
    tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'history-search-'));
    const store = new AgentStore(tempDirectory);
    store.saveAgent(makeAgent('saved', [message('old', 'Persisted needle', 1), message('latest', 'No match', 2)]));
    const reloadedStore = new AgentStore(tempDirectory);
    const manager = { getAllAgents: () => reloadedStore.getAllAgents() } as AgentManager;
    const app = express();
    app.use('/api/agents', agentRoutes(manager, reloadedStore));
    server = createServer(app);
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test server address');
    return { base: `http://127.0.0.1:${address.port}/api/agents/search`, store: reloadedStore };
  }

  it('routes /search before /:id and searches history reloaded from SQLite', async () => {
    const { base, store } = await startServer();
    const response = await fetch(`${base}?q=needle&limit=1&offset=0`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      total: 1, agentCount: 1, offset: 0, limit: 1,
      results: [{ agentId: 'saved', messageId: 'old' }],
    });
    store.getAgent('saved')!.messages.push(message('live', 'Another needle', 3));
    expect(await (await fetch(`${base}?q=needle`)).json()).toMatchObject({ total: 2 });
    store.deleteAgent('saved');
    expect(await (await fetch(`${base}?q=needle`)).json()).toMatchObject({ total: 0 });
  });

  it('rejects missing, oversized and malformed query or pagination parameters', async () => {
    const { base } = await startServer();
    for (const query of [
      '', 'q=%20', `q=${'x'.repeat(501)}`, 'q=first&q=second', 'q[field]=value',
      'q=needle&offset=-1', 'q=needle&offset=1.5', 'q=needle&offset=NaN',
      'q=needle&limit=0', 'q=needle&limit=101', 'q=needle&limit=1&limit=2',
    ]) {
      expect((await fetch(`${base}?${query}`)).status, query).toBe(400);
    }
  });
});
