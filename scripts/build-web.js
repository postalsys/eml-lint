// Builds the web page into site/. The result is static files, which work from any server.
//
//   node scripts/build-web.js                 build once
//   node scripts/build-web.js --serve 4173    build and serve, for development and the browser tests

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const web = path.join(root, 'web');
const site = path.join(root, 'site');

const options = {
    bundle: true,
    minify: true,
    write: false,
    format: 'iife',
    target: ['es2022', 'chrome111', 'firefox113', 'safari16.4'],
    legalComments: 'none',
    loader: { '.eml': 'text' }
};

const bundle = async (entry, extra) => (await build({ ...options, entryPoints: [path.join(web, entry)], ...extra })).outputFiles[0].text;

// The page starts the worker from its source text, see web/app.ts
const workerPlugin = {
    name: 'worker',
    setup({ onResolve, onLoad }) {
        onResolve({ filter: /^virtual:worker$/ }, ({ path: name }) => ({ path: name, namespace: 'worker' }));
        onLoad({ filter: /./, namespace: 'worker' }, async () => ({ contents: await bundle('worker.ts'), loader: 'text' }));
    }
};

const [app, theme, style] = await Promise.all([bundle('app.ts', { plugins: [workerPlugin] }), bundle('theme.ts'), bundle('style.css')]);

fs.rmSync(site, { recursive: true, force: true });
fs.mkdirSync(site);
let html = fs.readFileSync(path.join(web, 'index.html'), 'utf8');
// Names with a hash, so that a cached page never runs with the script of another version
for (const [name, content] of Object.entries({ 'app.js': app, 'theme.js': theme, 'style.css': style })) {
    const hash = createHash('sha256').update(content).digest('hex').slice(0, 12);
    const hashed = name.replace('.', `.${hash}.`);
    fs.writeFileSync(path.join(site, hashed), content);
    html = html.replace(`"${name}"`, `"${hashed}"`);
}
fs.writeFileSync(path.join(site, 'index.html'), html);
fs.copyFileSync(path.join(web, 'favicon.svg'), path.join(site, 'favicon.svg'));
fs.copyFileSync(path.join(root, 'schema.json'), path.join(site, 'schema.json'));
console.log(`site/: ${Math.round(app.length / 1000)} kB script, ${Math.round(style.length / 1000)} kB style`);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };

const flag = process.argv.indexOf('--serve');
if (flag !== -1) {
    const port = Number(process.argv[flag + 1] ?? 4173);
    http.createServer((request, response) => {
        const { pathname } = new URL(request.url, 'http://localhost');
        // only files that the build has just written
        const name = fs.readdirSync(site).find(file => `/${file}` === (pathname === '/' ? '/index.html' : pathname));
        response.writeHead(name ? 200 : 404, { 'Content-Type': TYPES[path.extname(name ?? '')] ?? 'text/plain' });
        response.end(name ? fs.readFileSync(path.join(site, name)) : 'Not found');
    }).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/`));
}
