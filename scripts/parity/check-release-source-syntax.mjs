// Fast parse/transform only, using the installed lockfile-pinned esbuild.
// No imports are executed, no type assertions/tests are replaced, no network.
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform, version } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const sourceRoots = ['apps/api', 'apps/web', 'apps/runner-gateway', 'apps/torqueshed-native', 'packages', 'scripts'];
const extension = /\.(?:ts|tsx|mts|cts)$/u;
const decoder = new TextDecoder('utf-8', { fatal: true });

export function listReleaseSource(rootDir = root) {
  // Full active source scope, including tests and fixtures; no merge-base or diff
  // assumptions. Untracked nonignored local source is included for local runs.
  const result = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...sourceRoots], {
    cwd: rootDir, shell: false, windowsHide: true, encoding: 'buffer', maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error('Could not enumerate exact active release sources.');
  const names = decoder.decode(result.stdout).split('\0').filter(name => extension.test(name));
  const files = [...new Set(names)].sort();
  if (!files.length || !files.some(name => name.startsWith('apps/api/test/')) || !files.some(name => name.startsWith('apps/web/e2e/')))
    throw new Error('Active release source inventory is incomplete (API/browser tests required).');
  return files;
}

export async function scanReleaseSyntax(rootDir = root, files = listReleaseSource(rootDir)) {
  const failures = [];
  let cursor = 0;
  // Bound in-flight reads/transforms while reusing one esbuild service.
  await Promise.all(Array.from({ length: Math.min(24, files.length) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= files.length) return;
      const file = files[index];
      try {
        const source = decoder.decode(await readFile(resolve(rootDir, file)));
        await transform(source, { loader: extname(file) === '.tsx' ? 'tsx' : 'ts', sourcefile: file, target: 'esnext', logLevel: 'silent' });
      } catch (error) {
        const detail = Array.isArray(error?.errors) && error.errors.length ? error.errors : [{ text: error?.message ?? 'Source could not be transformed.' }];
        for (const item of detail) failures.push({ file, line: item.location?.line ?? 0, column: item.location?.column ?? 0, message: String(item.text) });
      }
    }
  }));
  return { files: files.length, esbuild: version, failures: failures.sort((a,b) => a.file < b.file ? -1 : a.file > b.file ? 1 : a.line-b.line || a.column-b.column || (a.message < b.message ? -1 : a.message > b.message ? 1 : 0)) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const started = Date.now();
  try {
    const result = await scanReleaseSyntax();
    for (const failure of result.failures) process.stderr.write(`${failure.file}:${failure.line}:${failure.column + 1}: ${failure.message}\n`);
    process.stdout.write(`[release-source-syntax] ${result.failures.length ? 'FAIL' : 'PASS'} ${result.files} active TS/TSX/MTS/CTS sources; esbuild ${result.esbuild}; ${result.failures.length} errors; ${Date.now()-started}ms\n`);
    if (result.failures.length) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`[release-source-syntax] FAIL ${error instanceof Error ? error.message : 'Source inventory failed.'}\n`);
    process.exitCode = 1;
  }
}
