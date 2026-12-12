import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import { LocalModelCatalog } from '../src/services/LocalModelCatalog.js';

describe('LocalModelCatalog', () => {
  let home: string;
  let filename: string;
  let now: number;
  const environment: NodeJS.ProcessEnv = {};
  const fetcher = vi.fn<typeof fetch>();
  const connection = {
    id: 'test', label: 'Test', protocol: 'responses', baseUrl: 'https://example.test/v1',
    keyEnv: 'TEST_MODEL_KEY', models: ['model-a', 'model-b', 'model-c'],
  };

  beforeEach(async () => {
    home = await mkdtemp(path.join(os.tmpdir(), 'model-catalog-'));
    filename = path.join(home, 'models.json');
    now = 1_000_000;
    environment.TEST_MODEL_KEY = 'test-secret-not-for-clients';
    fetcher.mockReset();
    await writeFile(filename, JSON.stringify({ connections: [connection] }));
  });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  function catalog(timeoutMs?: number) {
    return new LocalModelCatalog({ home, catalogPath: filename, environment, fetcher, now: () => now, timeoutMs });
  }
  function success() {
    return Response.json({ output: [{ content: [{ type: 'output_text', text: 'OK' }] }] });
  }

  it('discovers machine-local candidates without network requests or credential disclosure', async () => {
    await mkdir(path.join(home, '.codex'));
    await writeFile(path.join(home, '.codex/models_cache.json'), JSON.stringify({ models: [{ slug: 'cached-model' }] }));
    await writeFile(filename, JSON.stringify({ runtimes: { codex: { models: ['custom-model'] } }, connections: [connection] }));
    const service = catalog();
    await service.refresh();
    expect(service.getCandidates('codex').map((item) => item.modelId)).toEqual(['custom-model', 'cached-model']);
    const snapshot = service.getConnections();
    expect(snapshot[0]).toMatchObject({ configuration: 'ready', scope: 'api-only' });
    expect(snapshot[0].models[0].verification.status).toBe('untested');
    const serialized = JSON.stringify(snapshot);
    for (const privateValue of ['test-secret', 'TEST_MODEL_KEY', 'example.test', 'fingerprint', home]) expect(serialized).not.toContain(privateValue);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps different machines isolated, reports missing keys and rejects arbitrary targets', async () => {
    delete environment.TEST_MODEL_KEY;
    const service = catalog();
    await service.refresh();
    expect(service.getConnections()[0].configuration).toBe('missing');
    await expect(service.verify('test', 'model-a')).rejects.toMatchObject({ status: 409 });
    await expect(service.verify('https://attacker.test', 'model-a')).rejects.toMatchObject({ status: 400 });
    await expect(service.verify('test', 'uncatalogued')).rejects.toMatchObject({ status: 400 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('isolates authorization failures per model and does not disclose upstream error bodies', async () => {
    fetcher.mockResolvedValueOnce(new Response('secret upstream credential error', { status: 401 }));
    fetcher.mockResolvedValueOnce(success());
    const service = catalog();
    expect(await service.verify('test', 'model-a')).toMatchObject({ status: 'denied', httpStatus: 401 });
    expect(await service.verify('test', 'model-b')).toMatchObject({ status: 'ok', lastSuccessAt: now });
    expect(service.getConnections()[0].models[2].verification.status).toBe('untested');
    expect(JSON.stringify(service.getConnections())).not.toContain('secret upstream');
    expect(fetcher.mock.calls[0][1]?.redirect).toBe('error');
  });

  it('invalidates success on key rotation and expires stale evidence', async () => {
    fetcher.mockImplementation(async () => success());
    const service = catalog();
    await service.verify('test', 'model-a');
    environment.TEST_MODEL_KEY = 'rotated-secret';
    await service.refresh();
    expect(service.getConnections()[0].models[0].verification.status).toBe('untested');
    await service.verify('test', 'model-a');
    expect(fetcher).toHaveBeenCalledTimes(2);
    now += 5 * 60_000 + 1;
    expect(service.getConnections()[0].models[0].verification.status).toBe('untested');
  });

  it('supports local key files and invalidates on endpoint changes', async () => {
    await writeFile(path.join(home, 'test.key'), 'file-test-secret\n');
    const fileConnection = { ...connection, keyEnv: undefined, keyFile: '~/test.key' };
    await writeFile(filename, JSON.stringify({ connections: [fileConnection] }));
    fetcher.mockResolvedValue(success());
    const service = catalog();
    await service.verify('test', 'model-a');
    expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({ authorization: 'Bearer file-test-secret' });
    await writeFile(filename, JSON.stringify({ connections: [{ ...fileConnection, baseUrl: 'https://other.test/v1' }] }));
    await service.refresh();
    expect(service.getConnections()[0].models[0].verification.status).toBe('untested');
  });

  it('honors Retry-After without classifying rate limits as incompatibility and retains last success', async () => {
    fetcher.mockResolvedValueOnce(success());
    fetcher.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '600' } }));
    const service = catalog();
    await service.verify('test', 'model-a');
    const lastSuccess = now;
    now += 61_000;
    const limited = await service.verify('test', 'model-a');
    expect(limited).toMatchObject({ status: 'error', httpStatus: 429, retryAt: now + 600_000, lastSuccessAt: lastSuccess });
    now += 400_000;
    expect(await service.verify('test', 'model-a')).toEqual(limited);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('deduplicates simultaneous verification and limits total concurrency', async () => {
    const release: Array<(response: Response) => void> = [];
    fetcher.mockImplementation(() => new Promise((resolve) => release.push(resolve)));
    const service = catalog();
    const first = service.verify('test', 'model-a');
    const same = service.verify('test', 'model-a');
    const other = service.verify('test', 'model-b');
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    await expect(service.verify('test', 'model-c')).rejects.toMatchObject({ status: 429 });
    release.forEach((resolve) => resolve(success()));
    const results = await Promise.all([first, same, other]);
    expect(results.every((result) => result.status === 'ok')).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([
    { protocol: 'responses', endpoint: 'responses', response: { output: [{ content: [{ text: 'OK' }] }] } },
    { protocol: 'anthropic', endpoint: 'messages', response: { content: [{ type: 'text', text: 'OK' }] } },
    { protocol: 'chat-completions', endpoint: 'chat/completions', response: { choices: [{ message: { content: 'OK' } }] } },
  ])('uses the $protocol adapter with bounded, synthetic inputs', async ({ protocol, endpoint, response }) => {
    await writeFile(filename, JSON.stringify({ connections: [{ ...connection, protocol }] }));
    fetcher.mockResolvedValue(Response.json(response));
    expect(await catalog().verify('test', 'model-a')).toMatchObject({ status: 'ok' });
    expect(fetcher.mock.calls[0][0]).toBe(`https://example.test/v1/${endpoint}`);
    const init = fetcher.mock.calls[0][1]!;
    expect(JSON.parse(String(init.body))).toMatchObject({ model: 'model-a', stream: false });
    expect(String(init.body)).not.toContain('tools');
    expect(init.headers).toMatchObject(protocol === 'anthropic' ? { 'x-api-key': environment.TEST_MODEL_KEY } : { authorization: `Bearer ${environment.TEST_MODEL_KEY}` });
  });

  it('supports MR bearer authentication for Anthropic without sending both auth schemes', async () => {
    await writeFile(filename, JSON.stringify({ connections: [{ ...connection, protocol: 'anthropic', auth: 'bearer' }] }));
    fetcher.mockResolvedValue(Response.json({ content: [{ text: 'OK' }] }));
    await catalog().verify('test', 'model-a');
    const headers = fetcher.mock.calls[0][1]!.headers;
    expect(headers).toMatchObject({ authorization: `Bearer ${environment.TEST_MODEL_KEY}`, 'anthropic-version': '2023-06-01' });
    expect(headers).not.toHaveProperty('x-api-key');
  });

  it.each([{}, { error: { message: 'private details' } }, { output: [] }])('does not treat a 200 without model text as successful: %j', async (response) => {
    fetcher.mockResolvedValue(Response.json(response));
    expect(await catalog().verify('test', 'model-a')).toMatchObject({ status: 'error', reason: 'invalid-response' });
  });

  it('aborts timed-out requests and classifies them as transient, not denied', async () => {
    fetcher.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('private network error')));
    }));
    expect(await catalog(10).verify('test', 'model-a')).toMatchObject({ status: 'error', reason: 'timeout-or-network' });
  });

  it.each(['http://public.test/v1', 'https://user:secret@example.test', 'file:///tmp/key', 'https://example.test?api_key=secret'])('rejects unsafe administrator URLs: %s', async (baseUrl) => {
    await writeFile(filename, JSON.stringify({ connections: [{ ...connection, baseUrl }] }));
    const service = catalog();
    await service.refresh();
    expect(service.getConnections()).toEqual([]);
    expect(service.getWarnings()).toEqual(['catalog-invalid-connection']);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
