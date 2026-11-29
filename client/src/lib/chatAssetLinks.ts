import { resolveLocalAssetSource } from './imageSources';

const ASSET_EXTENSION = /\.(?:bmp|gif|ico|jpe?g|png|svg|webp|mp4|webm|mov|ogg)$/i;

/** Route local media links through the authenticated asset API, including
 * absolute filesystem paths pasted as URLs on the current dashboard origin. */
export function resolveChatAssetLink(
  source: string | undefined,
  workspacePath: string,
  configuredRoot = workspacePath,
  origin = window.location.origin,
): string | null {
  if (!source?.trim() || /[\r\n\\]/.test(source) || source.length > 4096) return null;
  let candidate = source.trim();
  if (/^https?:\/\//i.test(candidate) || candidate.startsWith('//')) {
    let url: URL;
    try { url = new URL(candidate, origin); } catch { return null; }
    if (url.origin !== origin || url.username || url.password) return null;
    let pathname: string;
    try { pathname = decodeURIComponent(url.pathname); } catch { return null; }
    // Leave application routes and web assets alone. Only filesystem-looking
    // URLs represent local files; a normal same-origin URL is still a web link.
    const roots = [workspacePath, configuredRoot, '/home', '/Users', '/tmp', '/mnt', '/media', '/data', '/workspace', '/root', '/var'];
    if (!roots.some(root => root && root !== '/' && pathname.startsWith(`${root.replace(/\/+$/, '')}/`))) return null;
    candidate = url.pathname + url.hash;
  } else if (/^file:\/\//i.test(candidate)) {
    try {
      const url = new URL(candidate);
      if (url.hostname && url.hostname !== 'localhost') return null;
      candidate = url.pathname + url.hash;
    } catch { return null; }
  } else if (candidate.startsWith('sandbox:')) {
    candidate = candidate.slice('sandbox:'.length);
  } else if (/^[a-z][a-z\d+.-]*:/i.test(candidate) || candidate.startsWith('#') || candidate.startsWith('?')) {
    return null;
  }

  const fragment = candidate.includes('#') ? candidate.slice(candidate.indexOf('#')) : '';
  const encodedPath = candidate.split(/[?#]/, 1)[0];
  let localPath: string;
  try { localPath = decodeURIComponent(encodedPath); } catch { return null; }
  if (!ASSET_EXTENSION.test(localPath) || /[\r\n\0\\]/.test(localPath)) return null;
  if (!localPath.startsWith('/') && !workspacePath.startsWith('/')) return null;
  // Fragments such as #t=10 belong to the media URL, not the filename.
  return resolveLocalAssetSource(workspacePath, localPath) + fragment;
}
