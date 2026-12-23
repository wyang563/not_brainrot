// Production build: Tailwind CSS (inlined into every page), the client bundle (content-hashed),
// and the server bundled into one ESM file so cold start resolves almost no modules.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/public', { recursive: true });

execFileSync('node_modules/.bin/tailwindcss', ['-i', 'src/styles.css', '-o', 'dist/styles.css', '--minify'], {
  stdio: ['ignore', 'ignore', 'inherit'],
});
const css = readFileSync('dist/styles.css', 'utf8');

async function bundleClient(name, format, define = {}) {
  const result = await build({
    entryPoints: [`client/${name}.ts`],
    bundle: true,
    minify: true,
    format,
    define,
    target: ['es2020', 'safari15'],
    write: false,
  });
  const js = result.outputFiles[0].contents;
  const file = `${name}.${createHash('sha256').update(js).digest('hex').slice(0, 10)}.js`;
  writeFileSync(`dist/public/${file}`, js);
  return { file, js };
}

// Embedding the LED URL makes a change to either bundle invalidate the app build.
const led = await bundleClient('led', 'esm');
const { file: jsName, js } = await bundleClient('app', 'iife', { __LED_JS__: JSON.stringify(`/${led.file}`) });

await build({
  entryPoints: ['client/sw.ts'],
  outfile: 'dist/public/sw.js',
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2020', 'safari15'],
  define: { __APP_JS__: JSON.stringify(`/${jsName}`) },
});

await build({
  entryPoints: ['src/server.ts'],
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  minify: true,
  external: ['better-sqlite3', 'sharp', 'bufferutil', 'utf-8-validate'],
  jsx: 'automatic',
  jsxImportSource: 'hono/jsx',
  // build: names this CSS + JS pair, so a page started from an older cache can tell it is out of date.
  define: { __ASSETS__: JSON.stringify({ css, js: `/${jsName}`, build: createHash('sha256').update(css).update(js).digest('hex').slice(0, 10) }) },
  // CJS deps (rss-parser/xml2js) call require(); give the ESM bundle one.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});

const gz = (await import('node:zlib')).gzipSync;
const size = (data) => `${(data.length / 1024).toFixed(1)} KB (${(gz(data).length / 1024).toFixed(1)} KB gz)`;
console.log(`css ${size(css)} · ${jsName} ${size(js)} · ${led.file} ${size(led.js)}`);
