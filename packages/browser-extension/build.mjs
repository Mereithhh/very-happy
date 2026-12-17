import { createHash, createPublicKey } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { build } from 'esbuild';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
const key = createPublicKey(readFileSync('extension.pub')).export({ type: 'spki', format: 'der' });
const id = createHash('sha256').update(key).digest('hex').slice(0,32)
    .replace(/./g, c => String.fromCharCode(97 + parseInt(c,16)));
if (!readFileSync('../happy-cli/src/browser/extensionId.ts','utf8').includes("'" + id + "'"))
    throw new Error('Manifest and daemon extension IDs differ');
mkdirSync('dist',{ recursive:true });
writeFileSync('dist/manifest.json', JSON.stringify({ ...manifest, key: key.toString('base64') }, null, 2) + '\n');
for (const file of ['upstream/LICENSE','upstream/NOTICE'])
    cpSync(file,'dist/'+file.split('/').pop());
cpSync('ui','dist',{recursive:true});
cpSync('../happy-web-v2/public/icon-192.png','dist/icon.png');
cpSync('../happy-web-v2/public/logo/very-happy-mark.svg', 'dist/mark.svg');
cpSync('../happy-web-v2/src/styles/tokens.css', 'dist/tokens.css');
// Keep the approval page self-contained, including the licenses for the local fonts.
const resolveWeb = createRequire(new URL('../happy-web-v2/package.json', import.meta.url)).resolve;
for (const family of ['sans', 'mono']) {
    const pkg = '@fontsource/ibm-plex-' + family;
    const dir = dirname(resolveWeb(pkg + '/package.json'));
    cpSync(dir + '/LICENSE', 'dist/LICENSE-plex-' + family);
    for (const weight of family === 'sans' ? [400, 600] : [600]) {
        cpSync(dir + '/files/ibm-plex-' + family + '-latin-' + weight + '-normal.woff2',
            'dist/' + family + '-' + weight + '.woff2');
    }
}
await build({ absWorkingDir: process.cwd(), entryPoints:['upstream/background.ts'], bundle:true, format:'esm', target:'chrome120',
    banner:{js:'/*! Adapted for Very Happy from Microsoft Playwright. See LICENSE and NOTICE. */'},
    outfile:'dist/background.js' });
console.log('Built Very Happy Browser', id);
