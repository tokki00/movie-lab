// node intro/build.mjs → ../banner.js (Remotion 은 fashion-intro 의 설치본을 사용)
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const deps = here('../../../fashion-intro/');
const { build } = createRequire(deps + 'package.json')('esbuild');

await build({
  entryPoints: [here('banner.jsx')], outfile: here('../banner.js'), nodePaths: [deps + 'node_modules'],
  bundle: true, minify: true, format: 'iife', charset: 'utf8', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, legalComments: 'inline',
});
console.log('ok');
