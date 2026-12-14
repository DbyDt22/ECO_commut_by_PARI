// Copies the non-TypeScript files that the compiled build needs into dist/.
//
// `tsc` only emits .js for .ts inputs, so src/db/schema.sql never reaches
// dist/db/. migrate.ts reads it relative to its own directory, so without
// this step `npm run db:migrate:prod` fails on a fresh deploy with ENOENT.
//
// Run as part of `npm run build`. Fails loudly rather than silently
// shipping a build whose migration cannot run.
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const ASSETS = ['db/schema.sql'];

for (const asset of ASSETS) {
  const from = join(root, 'src', asset);
  const to = join(root, 'dist', asset);

  if (!existsSync(from)) {
    console.error(`copy-assets: missing source file src/${asset}`);
    process.exit(1);
  }

  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  console.log(`copy-assets: src/${asset} -> dist/${asset}`);
}
