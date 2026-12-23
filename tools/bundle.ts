/** Makes dist/showreport.mjs: the program, the page and everything they need, in one file. */

import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { readAssets } from '../src/assets.ts';

const root = path.join(import.meta.dirname, '..');
const out = path.join(root, 'dist/showreport.mjs');

const assets = readAssets(path.join(root, 'dist/web'));
if (!assets.has('/index.html')) throw new Error('Build the page first: npx vite build');

// The page is served with whatever licence texts come with what is in it, so they are in here too.
const inside = ['react', 'react-dom', 'scheduler', 'ws', '@fontsource-variable/atkinson-hyperlegible-next'];
const licences = inside.map((name) => {
  const text = fs.readFileSync(path.join(root, 'node_modules', name, 'LICENSE'), 'utf8');
  return `${name}\n\n${text.trim()}`;
});

await build({
  entryPoints: [path.join(root, 'src/cli.ts')],
  outfile: out,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22.18',
  // `ws` is written with require(), and a file of modules has none.
  banner: { js: "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);" },
  footer: { js: `/*\nThis file contains other people's work, under these licences.\n\n${licences.join('\n\n\n').replaceAll('*/', '* /')}\n*/` },
  plugins: [
    {
      name: 'page',
      setup(b) {
        b.onLoad({ filter: /src[\\/]assets\.ts$/ }, () => ({
          loader: 'js',
          contents: `export const assets = new Map([${[...assets]
            .map(([url, { type, body }]) => {
              const bytes = Buffer.from(body).toString('base64');
              return `[${JSON.stringify(url)}, { type: ${JSON.stringify(type)}, body: Buffer.from('${bytes}', 'base64') }]`;
            })
            .join(', ')}]);`,
        }));
      },
    },
  ],
});
fs.chmodSync(out, 0o755);
console.log(`${path.relative(root, out)}: ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
