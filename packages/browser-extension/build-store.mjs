// Build the upload separately. The unpacked build keeps its local public key.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

if (process.argv.length !== 3) throw new Error('Usage: node build-store.mjs OUTPUT.zip');
const output = resolve(process.argv[2]);
if (!output.endsWith('.zip')) throw new Error('Expected a .zip destination');
await import('./build.mjs');
const sharp = createRequire(new URL('../happy-server/package.json', import.meta.url))('sharp');
const manifest = JSON.parse(readFileSync('dist/manifest.json', 'utf8'));
delete manifest.key;
manifest.icons['128'] = 'icon-128.png';
const files = [
    'LICENSE', 'NOTICE', 'LICENSE-plex-mono', 'LICENSE-plex-sans',
    'background.js', 'browser.css', 'browser.js', 'connect.html', 'manage.html',
    'sites.js', 'icon.png', 'mark.svg', 'tokens.css', 'mono-600.woff2',
    'sans-400.woff2', 'sans-600.woff2',
];
const stage = mkdtempSync(resolve('dist/.store-'));
try {
    for (const name of files) copyFileSync(join('dist', name), join(stage, name));
    writeFileSync(join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    await sharp('../happy-web-v2/public/logo/very-happy-app-icon.svg')
        .extend({ top: 16, bottom: 16, left: 16, right: 16, background: '#00000000' })
        .png().toFile(join(stage, 'icon-128.png'));
    const zip = execFileSync('zip', ['-Xq', '-', 'manifest.json', 'icon-128.png', ...files], { cwd: stage });
    writeFileSync(output, zip, { flag: 'wx' });
    console.log('Chrome Web Store upload', output);
} finally {
    rmSync(stage, { recursive: true, force: true });
}
