import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { publicWikiRoutes, wikiRoutes } from '../src/routes/wiki.js';
import type { AgentStore } from '../src/store/AgentStore.js';

describe('Wiki path containment', () => {
  let directory: string;
  let wikiDirectory: string;
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-routes-test-'));
    wikiDirectory = path.join(directory, 'wiki');
    fs.mkdirSync(path.join(wikiDirectory, 'wiki'), { recursive: true });
    fs.mkdirSync(path.join(directory, 'wiki-private'));
    fs.writeFileSync(path.join(directory, 'wiki-private', 'private.png'), 'PRIVATE_FIXTURE');
    fs.writeFileSync(path.join(wikiDirectory, 'image.png'), 'PUBLIC_FIXTURE');
    const store = { getSettings: () => ({ wikiDirectory }) } as unknown as AgentStore;
    const app = express();
    app.use('/wiki', publicWikiRoutes(store));
    app.use('/api/wiki', wikiRoutes(store));
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.on('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('rejects encoded traversal to a sibling directory sharing the wiki prefix', async () => {
    const response = await fetch(`${baseUrl}/wiki/_assets/..%2fwiki-private%2fprivate.png`);
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain('PRIVATE_FIXTURE');
  });

  it('rejects asset symlinks escaping the wiki root', async () => {
    fs.symlinkSync(path.join(directory, 'wiki-private'), path.join(wikiDirectory, 'linked'));
    const response = await fetch(`${baseUrl}/wiki/_assets/linked/private.png`);
    expect(response.status).toBe(400);
  });

  it('serves contained assets and contained symlinks', async () => {
    fs.symlinkSync(path.join(wikiDirectory, 'image.png'), path.join(wikiDirectory, 'alias.png'));
    for (const name of ['image.png', 'alias.png']) {
      const response = await fetch(`${baseUrl}/wiki/_assets/${name}`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('PUBLIC_FIXTURE');
    }
  });

  it('retains file-type and missing-file checks', async () => {
    expect((await fetch(`${baseUrl}/wiki/_assets/private.txt`)).status).toBe(403);
    expect((await fetch(`${baseUrl}/wiki/_assets/missing.png`)).status).toBe(404);
  });

  it('rejects public pages whose real paths escape the page directory', async () => {
    fs.writeFileSync(path.join(directory, 'private.md'), '# PRIVATE_FIXTURE');
    fs.symlinkSync(path.join(directory, 'private.md'), path.join(wikiDirectory, 'wiki', 'linked.md'));
    fs.writeFileSync(path.join(wikiDirectory, 'public.json'), JSON.stringify(['linked.md']));
    expect((await fetch(`${baseUrl}/wiki/linked`)).status).toBe(400);
  });

  it('rejects prefix traversal in the authenticated page reader', async () => {
    fs.mkdirSync(path.join(wikiDirectory, 'wiki-private'));
    fs.writeFileSync(path.join(wikiDirectory, 'wiki-private', 'private.md'), '# PRIVATE_FIXTURE');
    const response = await fetch(`${baseUrl}/api/wiki/page/..%2fwiki-private%2fprivate.md`);
    expect(response.status).toBe(400);
  });
});
