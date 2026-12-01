// Serving the renderer bundle (icathos/dist/renderer) on icathos://app/, with no way out of that folder.
import path from 'node:path';
import { APP_HOST, APP_SCHEME } from './security.js';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm',
};

/** A file's content type, or null for a type the app does not serve. */
export function contentType(file: string): string | null {
  return TYPES[path.extname(file).toLowerCase()] ?? null;
}

/**
 * The file an app URL names inside `root`, or null if the URL is not the app's, is malformed, or would
 * leave `root` (traversal, encoded separators, absolute or UNC paths, drive letters), or names a type the
 * app does not serve. "/" is index.html.
 */
export function resolveAppFile(root: string, url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== `${APP_SCHEME}:` || u.host !== APP_HOST || u.username || u.password) return null;
  let rel: string;
  try {
    rel = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  if (rel.includes('\0') || rel.includes('\\') || /(^|\/)\.\.(\/|$)/.test(rel) || /^\/?[a-z]:/i.test(rel)) return null;
  if (rel === '' || rel === '/') rel = '/index.html';
  const base = path.resolve(root);
  const file = path.resolve(base, '.' + rel);
  if (file !== base && !file.startsWith(base + path.sep)) return null;
  if (!contentType(file)) return null;
  return file;
}
