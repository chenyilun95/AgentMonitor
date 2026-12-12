import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const projectRoot = path.resolve(serverRoot, '..');
const proxyEnvKeys = [
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
];

export function getAgentEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  delete environment.CLAUDECODE;
  delete environment.CLAUDE_CODE_ENTRYPOINT;
  const envPath = path.join(projectRoot, '.env');
  if (existsSync(envPath)) {
    for (const line of readFileSync(envPath, 'utf-8').split(/\r?\n/)) {
      const match = line.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!match || !proxyEnvKeys.includes(match[1]) || environment[match[1]]) continue;
      let value = match[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (value) environment[match[1]] = value;
    }
  }
  const pathKey = Object.keys(environment).find((key) => key.toLowerCase() === 'path') || 'PATH';
  environment[pathKey] = [...new Set([
    path.join(serverRoot, 'node_modules', '.bin'),
    path.join(projectRoot, 'node_modules', '.bin'),
    ...(environment[pathKey] || '').split(path.delimiter).filter(Boolean),
  ])].join(path.delimiter);
  return environment;
}
