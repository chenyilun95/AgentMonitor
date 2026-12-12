import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { AgentProcess } from '../src/services/AgentProcess.js';
import { config } from '../src/config.js';
import { shellEscape } from '../src/services/agentRunners/types.js';

describe('AgentProcess input transport', () => {
  let dir: string;
  const original = { codex: config.codexBin, claude: config.claudeBin };
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'agent-stdin-')); });
  afterEach(() => {
    config.codexBin = original.codex;
    config.claudeBin = original.claude;
    rmSync(dir, { recursive: true, force: true });
  });

  it('is not running initially', () => {
    const proc = new AgentProcess();
    expect(proc.isRunning).toBe(false);
    expect(proc.pid).toBeUndefined();
  });

  it.each(['fresh', 'resume', 'claude'] as const)('transmits large Unicode input exactly once through stdin: %s', async mode => {
    const script = path.join(dir, 'fake-cli.cjs');
    writeFileSync(script, `
      const {createHash} = require('node:crypto');
      let input = '';
      process.stdin.setEncoding('utf8');
      function finish() {
        const text = ${mode === 'claude'} ? JSON.parse(input).message.content : input;
        console.log(JSON.stringify({type:'received', hash:createHash('sha256').update(text).digest('hex'), args:process.argv.slice(2)}));
        process.exit(0);
      }
      process.stdin.on('data', data => { input += data; if (${mode === 'claude'} && input.endsWith('\\n')) finish(); });
      process.stdin.on('end', finish);
    `);
    const bin = `${shellEscape(process.execPath)} ${shellEscape(script)}`;
    config.codexBin = bin;
    config.claudeBin = bin;
    const prompt = "中文历史🙂\n' $(must-not-execute) `literal` --flags\n".repeat(12000);
    const proc = new AgentProcess();
    const messages: any[] = [];
    const exited = new Promise(resolve => proc.once('exit', resolve));
    const received = new Promise<any>((resolve, reject) => {
      proc.on('message', message => { messages.push(message); resolve(message); });
      proc.on('error', reject);
    });
    try {
      proc.start({ provider: mode === 'claude' ? 'claude' : 'codex', directory: dir, prompt,
        resume: mode === 'resume' ? 'old-session' : undefined });
      const result = await received;
      expect(result.hash).toBe(createHash('sha256').update(prompt).digest('hex'));
      expect(result.args.join(' ')).not.toContain('中文历史');
      if (mode !== 'claude') expect(result.args.at(-1)).toBe('-');
      if (mode === 'resume') expect(result.args).toContain('old-session');
      await exited;
      expect(messages).toHaveLength(1);
      expect(proc.isRunning).toBe(false);
    } finally { await proc.stop(); }
  });

  it('handles an early stdin close without an unhandled EPIPE', async () => {
    config.codexBin = '/bin/true';
    const proc = new AgentProcess();
    const errors: Error[] = [];
    proc.on('error', error => errors.push(error));
    const exited = new Promise(resolve => proc.once('exit', resolve));
    proc.start({ provider: 'codex', directory: dir, prompt: 'x'.repeat(2_000_000) });
    await exited;
    expect(proc.isRunning).toBe(false);
    expect(errors.every(error => error instanceof Error)).toBe(true);
  });
});
