// The code stack (I9): every line of text in a project's repository, printed out. 50 lines a page,
// single-sided; a sheet is 0.004 in thick; 500 sheets weigh 5 lb. What counts as text is decided here,
// so the server's count (server/codestack-git.ts) and anything that explains it agree.
//
// Pure: no Node, no DOM.

export const LINES_PER_PAGE = 50;
export const INCHES_PER_SHEET = 0.004;
export const POUNDS_PER_SHEET = 5 / 500;

/** What `lines` lines come to on paper: pages, the stack's height in feet, and its weight in pounds. */
export function paper(lines: number): { pages: number; feet: number; pounds: number } {
  const pages = Math.ceil(Math.max(0, lines) / LINES_PER_PAGE);
  return { pages, feet: (pages * INCHES_PER_SHEET) / 12, pounds: pages * POUNDS_PER_SHEET };
}

/** Lock files: generated, and long. Matched on the file's own name. */
const LOCK_FILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'cargo.lock',
  'gemfile.lock',
  'poetry.lock',
  'pipfile.lock',
  'composer.lock',
  'go.sum',
  'flake.lock',
  'podfile.lock',
  'pubspec.lock',
  'mix.lock',
  'packages.lock.json',
  'deno.lock',
  'uv.lock',
]);

/**
 * Files that aren't text, by extension: images, 3D models, fonts, audio, video, Hermes bytecode,
 * archives, PDFs and the like. (A file with a NUL byte near its start is taken for binary too,
 * whatever its name: see isBinaryContent.)
 */
const BINARY_EXTENSIONS = new Set(
  [
    // images
    'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'icns', 'tif', 'tiff', 'avif', 'heic', 'heif', 'psd', 'svg', 'xcf', 'raw',
    // 3D
    'glb', 'gltf', 'fbx', 'obj', 'blend', 'usdz', 'stl', 'ktx2', 'hdr', 'exr',
    // fonts
    'ttf', 'otf', 'woff', 'woff2', 'eot',
    // audio
    'mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus', 'mid', 'midi',
    // video
    'mp4', 'mov', 'webm', 'avi', 'mkv', 'm4v', 'wmv',
    // compiled
    'hbc', 'wasm', 'class', 'jar', 'dll', 'so', 'dylib', 'exe', 'bin', 'o', 'a', 'pyc', 'node',
    // archives
    'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'zst', 'br', 'apk', 'aab', 'ipa', 'dmg', 'iso',
    // documents
    'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'key', 'numbers', 'pages',
    // data
    'sqlite', 'db', 'parquet', 'npy', 'pkl', 'keystore', 'jks', 'p12',
  ].map((e) => e.toLowerCase()),
);

/** Whether the file at `path` (as git names it, with forward slashes) is counted, by its name alone. */
export function countsAsText(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (LOCK_FILES.has(name) || name.endsWith('.lock')) return false;
  const dot = name.lastIndexOf('.');
  if (dot > 0 && BINARY_EXTENSIONS.has(name.slice(dot + 1))) return false;
  // Minified bundles are one enormous line or many generated ones: not anyone's writing.
  if (name.endsWith('.min.js') || name.endsWith('.min.css') || name.endsWith('.map')) return false;
  return true;
}

/** How far into a file to look for a NUL byte, as git does, to tell binary from text. */
export const BINARY_SNIFF_BYTES = 8000;

/** Whether `bytes` look like a binary file: a NUL in the first 8000 bytes, as git decides. */
export function isBinaryContent(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, BINARY_SNIFF_BYTES);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

/** How many lines `bytes` hold: its newlines, and one more for a last line without one. */
export function lineCount(bytes: Uint8Array): number {
  if (!bytes.length) return 0;
  let n = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === 10) n++;
  return bytes[bytes.length - 1] === 10 ? n : n + 1;
}

/** "3.3 ft", "8 in" under a foot. */
export function fmtFeet(feet: number): string {
  return feet >= 1 ? `${feet.toFixed(1)} ft` : `${Math.round(feet * 12)} in`;
}

/** "9,900" */
export const fmtInt = (n: number) => Math.round(n).toLocaleString('en-US');

/** "+120 pages today", "−8 pages today", "no change today". */
export function fmtToday(pages: number): string {
  if (!pages) return 'no change today';
  return `${pages > 0 ? '+' : '−'}${fmtInt(Math.abs(pages))} pages today`;
}
