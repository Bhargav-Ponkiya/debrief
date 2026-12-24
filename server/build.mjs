// Bundles the server (and the shared workspace package) into dist/index.js.
// npm dependencies stay external and are installed on the host as usual.
import { build } from 'esbuild';
import { copyFileSync, readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  external: Object.keys(pkg.dependencies ?? {}),
  logLevel: 'warning',
});
// Runs as its own worker thread, so it can't be part of the bundle.
copyFileSync('src/documents/pdf-worker.mjs', 'dist/pdf-worker.mjs');
console.log('server built → dist/index.js');
