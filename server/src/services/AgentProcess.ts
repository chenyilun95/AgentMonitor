import { ChildProcess, spawn } from 'child_process';
import { EventEmitter } from 'events';
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { AgentProvider, ReasoningEffort } from '../models/Agent.js';
import { claudeRunner, codexRunner, getAgentRunner, type AgentRunner } from './agentRunners/index.js';

export interface StreamMessage {
  type: string;
  subtype?: string;
  // claude: assistant message
  content_block_type?: string;
  text?: string;
  // claude: tool use
  tool_name?: string;
  // claude: result
  result?: {
    cost_usd?: number;
    session_id?: string;
    is_error?: boolean;
  };
  // codex: item.completed
  item?: {
    id?: string;
    type?: string;
    text?: string;
    command?: string;
    aggregated_output?: string;
    exit_code?: number;
    status?: string;
  };
  // codex: turn.completed usage
  usage?: {
    input_tokens?: number;
    cached_input_tokens?: number;
    output_tokens?: number;
  };
  // codex: thread info
  thread_id?: string;
  // generic
  [key: string]: unknown;
}

export interface ProcessStartOpts {
  provider: AgentProvider;
  directory: string;
  prompt: string;
  dangerouslySkipPermissions?: boolean;
  resume?: string;
  model?: string;
  fullAuto?: boolean;
  askForApprovalNever?: boolean;
  sandboxDangerFullAccess?: boolean;
  chrome?: boolean;
  permissionMode?: string;
  maxBudgetUsd?: number;
  allowedTools?: string;
  disallowedTools?: string;
  addDirs?: string;
  mcpConfig?: string;
  reasoningEffort?: ReasoningEffort;
}

/**
 * How often to poll the OS for process liveness. A safety net for cases where
 * Node never delivers 'exit'/'close' (e.g. a detached shell child that gets
 * reparented, or a missed SIGCHLD). Without this, a dead process can leave the
 * agent wedged in "running" forever.
 */
const LIVENESS_POLL_MS = 20_000;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..', '..');
const projectRoot = path.resolve(serverRoot, '..');
const localToolBins = [
  path.join(serverRoot, 'node_modules', '.bin'),
  path.join(projectRoot, 'node_modules', '.bin'),
];
const proxyEnvKeys = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
];

function injectLocalToolBins(basePath?: string): string {
  const existing = (basePath || '').split(path.delimiter).filter(Boolean);
  const merged = [...localToolBins, ...existing];
  const deduped = [...new Set(merged)];
  return deduped.join(path.delimiter);
}

function readProjectDotenvProxyEnv(): Record<string, string> {
  const envPath = path.join(projectRoot, '.env');
  if (!existsSync(envPath)) return {};

  const values: Record<string, string> = {};
  for (const line of readFileSync(envPath, 'utf-8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match || !proxyEnvKeys.includes(match[1])) continue;

    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (value) values[match[1]] = value;
  }

  return values;
}

export class AgentProcess extends EventEmitter {
  private process: ChildProcess | null = null;
  private buffer = '';
  private _pid: number | undefined;
  private _provider: AgentProvider = 'claude';
  private runner: AgentRunner = claudeRunner;
  private livenessTimer: ReturnType<typeof setInterval> | null = null;

  get pid(): number | undefined {
    return this._pid;
  }

  get provider(): AgentProvider {
    return this._provider;
  }

  get isRunning(): boolean {
    return this.process !== null
      && this._pid !== undefined
      && !this.process.killed
      && this.process.exitCode === null
      && this.process.signalCode === null
      // Node's cached state can lie if it missed the exit event; confirm the
      // OS process still exists before reporting it as running.
      && this.isPidAlive(this._pid);
  }

  private isPidAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  start(opts: ProcessStartOpts): void {
    const provider = opts.provider || 'claude';
    this._provider = provider;
    this.runner = getAgentRunner(provider);

    const { bin, args } = this.buildCommand(opts);

    // Clean env: remove Claude-specific vars to allow nested sessions
    const cleanEnv = { ...process.env };
    delete cleanEnv.CLAUDECODE;
    delete cleanEnv.CLAUDE_CODE_ENTRYPOINT;
    const dotenvProxyEnv = readProjectDotenvProxyEnv();
    for (const key of proxyEnvKeys) {
      if (!cleanEnv[key] && dotenvProxyEnv[key]) {
        cleanEnv[key] = dotenvProxyEnv[key];
      }
    }
    const pathKey = Object.keys(cleanEnv).find((key) => key.toLowerCase() === 'path') || 'PATH';
    cleanEnv[pathKey] = injectLocalToolBins(cleanEnv[pathKey]);

    this.process = spawn(bin, args, {
      cwd: opts.directory,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: cleanEnv,
      shell: true,
      // detached: put shell in its own process group so we can signal the
      // entire group (shell + claude child) rather than just the shell.
      detached: true,
    });

    this._pid = this.process.pid;

    this.process.stdout?.on('data', (data: Buffer) => {
      this.buffer += data.toString();
      this.processBuffer();
      // Emit raw terminal data for live terminal attachment (base64 to preserve ANSI)
      this.emit('terminal', { stream: 'stdout', data: data.toString('base64') });
    });

    this.process.stderr?.on('data', (data: Buffer) => {
      this.emit('stderr', data.toString());
      this.emit('terminal', { stream: 'stderr', data: data.toString('base64') });
    });

    let exitHandled = false;
    const handleExit = (code: number | null) => {
      if (exitHandled) return;
      exitHandled = true;
      if (this.livenessTimer) {
        clearInterval(this.livenessTimer);
        this.livenessTimer = null;
      }
      this.process = null;
      this._pid = undefined;
      this.emit('exit', code);
    };

    // `close` waits for inherited stdio handles to close. A background process
    // can keep those handles open after the CLI has exited, so use `exit` as
    // the primary lifecycle signal and retain `close` as a fallback.
    this.process.once('exit', handleExit);
    this.process.once('close', handleExit);

    // Safety net: if neither event ever fires (missed SIGCHLD, reparented
    // detached child), poll the OS so a dead process still runs the normal exit
    // path instead of wedging the agent as "running". handleExit is idempotent,
    // so this never double-fires against a real exit event.
    this.livenessTimer = setInterval(() => {
      const pid = this._pid;
      if (pid === undefined) return;
      if (!this.isPidAlive(pid)) {
        handleExit(this.process?.exitCode ?? null);
      }
    }, LIVENESS_POLL_MS);
    this.livenessTimer.unref?.();

    this.process.on('error', (err) => {
      this.emit('error', err);
    });
    // Install listeners before writing: a CLI that exits during a large stdin
    // write can produce EPIPE rather than a ChildProcess error.
    this.process.stdin?.on('error', (err) => {
      this.emit('error', err);
    });
    this.runner.handleStartInput(this.process.stdin, opts);
  }

  private buildCommand(opts: ProcessStartOpts): { bin: string; args: string[] } {
    return getAgentRunner(opts.provider || 'claude').buildCommand({ ...opts, provider: opts.provider || 'claude' });
  }

  private buildClaudeCommand(opts: ProcessStartOpts): { bin: string; args: string[] } {
    return claudeRunner.buildCommand(opts);
  }

  private buildCodexCommand(opts: ProcessStartOpts): { bin: string; args: string[] } {
    return codexRunner.buildCommand(opts);
  }

  private processBuffer(): void {
    const lines = this.buffer.split('\n');
    // Keep the last incomplete line in the buffer
    this.buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      try {
        const msg: StreamMessage = JSON.parse(trimmed);
        this.emit('message', msg);
      } catch {
        // Not JSON, emit as raw text
        this.emit('raw', trimmed);
      }
    }
  }

  sendMessage(text: string): void {
    if (this.process?.stdin?.writable) {
      const msg = this.runner.formatUserMessage(text);
      if (msg) this.process.stdin.write(msg);
    }
  }

  sendToolResult(toolUseId: string, content: string, isError = false): void {
    if (this.process?.stdin?.writable) {
      const msg = JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: isError }],
        },
      });
      this.process.stdin.write(msg + '\n');
    }
  }

  interrupt(): void {
    if (this.process && this._pid) {
      try {
        // Kill entire process group (shell + claude child)
        process.kill(-this._pid, 'SIGINT');
      } catch {
        this.process.kill('SIGINT');
      }
    }
  }

  stop(): Promise<void> {
    const child = this.process;
    const pid = this._pid;
    if (!child || !pid) return Promise.resolve();

    return new Promise((resolve) => {
      let settled = false;
      let forceKillTimer: ReturnType<typeof setTimeout> | undefined;
      let exitWaitTimer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (forceKillTimer) clearTimeout(forceKillTimer);
        if (exitWaitTimer) clearTimeout(exitWaitTimer);
        resolve();
      };
      child.once('exit', finish);
      child.once('close', finish);
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        child.kill('SIGTERM');
      }
      forceKillTimer = setTimeout(() => {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch { /* already gone */ }
      }, 5000);
      exitWaitTimer = setTimeout(finish, 5500);
    });
  }
}
