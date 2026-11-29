import { withAppBasePath } from './basePath';

function isBrowserImageSource(src: string): boolean {
  return /^(https?:|data:image\/|blob:)/i.test(src) || src.includes('/api/');
}

function normalizePath(filePath: string): string {
  const absolute = filePath.startsWith('/');
  const parts: string[] = [];
  for (const part of filePath.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return `${absolute ? '/' : ''}${parts.join('/')}`;
}

/** Build an asset URL from a decoded filesystem path. */
export function resolveLocalAssetSource(workspacePath: string, localSource: string): string {
  const resolved = localSource.startsWith('/')
    ? normalizePath(localSource)
    : normalizePath(`${workspacePath}/${localSource}`);
  return withAppBasePath(`/api/directories/asset?path=${encodeURIComponent(resolved)}`);
}

/** Convert an agent-visible local image path into the authenticated asset route. */
export function resolveImageSource(workspacePath: string, source?: string): string | undefined {
  if (!source) return source;
  if (source.length > 4_096 || /[\r\n]/.test(source) || source.includes('\\n')) return undefined;
  if (isBrowserImageSource(source)) return source;

  let localSource = source.split(/[?#]/, 1)[0];
  if (localSource.startsWith('file://')) localSource = localSource.slice('file://'.length);
  if (localSource.startsWith('sandbox:')) localSource = localSource.slice('sandbox:'.length);
  try {
    localSource = decodeURI(localSource);
  } catch {
    // Keep malformed-but-usable paths unchanged.
  }

  return resolveLocalAssetSource(workspacePath, localSource);
}
