// node --test examples/plugins/examples.test.mjs
// Zero-dependency contract checks across every official example plugin + the very-happy-plugins AI Skill.
// Uses @slopus/happy-wire's parsePluginManifest when built, with a self-contained fallback for fresh checkouts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PLUGINS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(PLUGINS_DIR, '..', '..');
const ALLOWED_PERMS = new Set(['sidebar', 'panel', 'decisions', 'session.widget', 'sessions.list', 'sessions.read']);
const ALLOWED_ICONS = new Set([
    'puzzle', 'kanban', 'bot', 'inbox', 'bell', 'chart', 'list', 'terminal',
    'calendar', 'check', 'clock', 'code', 'database', 'file', 'flag', 'folder',
    'globe', 'heart', 'home', 'layers', 'mail', 'map', 'package', 'rocket',
    'search', 'server', 'settings', 'shield', 'star', 'tag', 'user', 'zap',
]);
const LOOPBACK_RE = /^http:\/\/(?:127\.0\.0\.1|\[::1\]):([1-9]\d{3,4})$/;

const pluginDirs = readdirSync(PLUGINS_DIR)
    .filter((name) => statSync(join(PLUGINS_DIR, name)).isDirectory())
    .sort();

function validateFallback(m) {
    assert.equal(m.schema, 'vh-plugin/v1');
    assert.match(m.id, /^[a-z0-9][a-z0-9-]{1,31}$/);
    assert.ok(typeof m.name === 'string' && m.name.length >= 1 && m.name.length <= 40);
    assert.ok(typeof m.version === 'string' && m.version.length >= 1 && m.version.length <= 32);
    if (m.icon) assert.ok(ALLOWED_ICONS.has(m.icon) || /\p{Extended_Pictographic}/u.test(m.icon), `invalid icon ${m.icon}`);
    assert.ok(Array.isArray(m.permissions) && m.permissions.length > 0);
    const perms = new Set(m.permissions);
    assert.equal(perms.size, m.permissions.length, 'duplicate permissions');
    for (const p of perms) assert.ok(ALLOWED_PERMS.has(p), `unknown perm ${p}`);
    assert.equal(Boolean(m.sidebar), perms.has('sidebar'));
    assert.equal(Boolean(m.panels?.length), perms.has('panel'));
    assert.equal(m.sessionWidget === true, perms.has('session.widget'));
    for (const panel of m.panels ?? []) {
        const match = String(panel.upstream).match(LOOPBACK_RE);
        assert.ok(match, `upstream must be exact loopback IP:port: ${panel.upstream}`);
        const port = Number(match[1]);
        assert.ok(port >= 1024 && port <= 65535);
    }
    if (m.callback?.url) {
        const u = new URL(m.callback.url);
        assert.equal(u.protocol, 'http:');
        assert.ok(u.hostname === '127.0.0.1' || u.hostname === '[::1]');
    }
}

test('all example plugin manifests validate strictly with unique IDs and loopback ports', async () => {
    assert.ok(pluginDirs.includes('hello-board'));
    assert.ok(pluginDirs.includes('github-pr-watch'));
    assert.ok(pluginDirs.includes('gpu-job-monitor'));
    assert.ok(pluginDirs.includes('deploy-approval-gate'));

    const wireDist = join(REPO_ROOT, 'packages', 'happy-wire', 'dist', 'index.mjs');
    const wire = existsSync(wireDist) ? await import(pathToFileURL(wireDist).href) : null;

    const ids = new Set();
    const ports = new Set();
    for (const dir of pluginDirs) {
        const raw = JSON.parse(readFileSync(join(PLUGINS_DIR, dir, 'vh-plugin.json'), 'utf8'));
        validateFallback(raw);
        if (wire?.parsePluginManifest) {
            const parsed = wire.parsePluginManifest(raw);
            assert.equal(parsed.ok, true, `${dir}/vh-plugin.json failed happy-wire schema: ${JSON.stringify(parsed)}`);
        }
        assert.equal(raw.id, dir, `folder name ${dir} must match manifest id`);
        assert.equal(ids.has(raw.id), false, `duplicate plugin id: ${raw.id}`);
        ids.add(raw.id);

        for (const panel of raw.panels ?? []) {
            const port = new URL(panel.upstream).port;
            assert.equal(ports.has(port), false, `port collision ${port} on ${dir}`);
            ports.add(port);
        }
    }
});

test('verify.mjs copies across all plugins and the AI Skill stay byte-identical to hello-board/verify.mjs', () => {
    const canonical = readFileSync(join(PLUGINS_DIR, 'hello-board', 'verify.mjs'), 'utf8');
    const skillCopy = readFileSync(join(REPO_ROOT, 'skills', 'very-happy-plugins', 'references', 'verify.mjs'), 'utf8');
    assert.equal(skillCopy, canonical, 'skills/very-happy-plugins/references/verify.mjs drifted from hello-board/verify.mjs');

    for (const dir of pluginDirs) {
        const copy = readFileSync(join(PLUGINS_DIR, dir, 'verify.mjs'), 'utf8');
        assert.equal(copy, canonical, `${dir}/verify.mjs drifted from hello-board/verify.mjs`);
    }
});

test('very-happy-plugins AI Skill exists with valid frontmatter and references', () => {
    const skill = readFileSync(join(REPO_ROOT, 'skills', 'very-happy-plugins', 'SKILL.md'), 'utf8');
    assert.match(skill, /^---\nname: very-happy-plugins\ndescription:/);
    assert.ok(skill.includes('references/verify.mjs'));
    assert.ok(skill.includes('references/protocol-cheatsheet.md'));
    const cheat = readFileSync(join(REPO_ROOT, 'skills', 'very-happy-plugins', 'references', 'protocol-cheatsheet.md'), 'utf8');
    assert.ok(cheat.includes('/plugin/v1'));
});
