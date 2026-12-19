import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { BOOTSTRAP_COMMAND, getPublicDoc, getPublicDocs, INSTALL_COMMAND, LOGIN_COMMAND, PROVIDER_KEY_COMMAND, PUBLIC_DOCS } from './publicContent';
import { getProductPreviewIds } from './productPreviewIds';

describe('public documentation registry', () => {
  it('links to the signed extension from setup, sessions and the browser guide in both languages', () => {
    for (const lang of ['en', 'zh-Hans']) {
      for (const slug of ['quickstart', 'sessions', 'browser']) {
        const blocks = getPublicDocs(lang).find(doc => doc.slug === slug)!.sections.flatMap(s => s.blocks);
        const install = blocks.find(block => block.type === 'link' && block.href.endsWith('/kmplibijeangjbbjcmkmicjejfcofmml'));
        expect(install).toMatchObject({ type: 'link', label: expect.stringContaining('Very Happy Browser') });
        if (slug === 'browser') expect(blocks).toContainEqual({ type: 'code', code: 'very-happy skill browser' });
      }
    }
  });

  it('only references declared spacing tokens in the public shell', () => {
    const styles = readFileSync(new URL('./public.css', import.meta.url), 'utf8');
    const tokens = readFileSync(new URL('../../styles/tokens.css', import.meta.url), 'utf8');
    const declared = new Set([...tokens.matchAll(/(--sp-\d+):/g)].map((match) => match[1]));
    const referenced = new Set([...styles.matchAll(/var\((--sp-\d+)\)/g)].map((match) => match[1]));
    expect([...referenced].filter((token) => !declared.has(token))).toEqual([]);
  });

  it('provides every public-release topic with unique stable slugs', () => {
    expect(new Set(PUBLIC_DOCS.map((doc) => doc.slug)).size).toBe(PUBLIC_DOCS.length);
    expect(PUBLIC_DOCS.map((doc) => doc.slug)).toEqual(expect.arrayContaining([
      'quickstart', 'keyboard', 'cli', 'cloud', 'self-hosting', 'configuration', 'architecture',
      'integrations', 'security', 'accounts-and-quotas', 'upgrades', 'troubleshooting', 'contributing',
      'projects-teams-sessions', 'main-agent', 'artifacts', 'sharing',
    ]));
    expect(PUBLIC_DOCS.slice(0, 3).map((doc) => doc.slug)).toEqual(['quickstart', 'projects-teams-sessions', 'sessions']);
  });

  it('keeps onboarding commands and trust disclosure in the published content', () => {
    const text = JSON.stringify(PUBLIC_DOCS);
    expect(text).toContain(INSTALL_COMMAND);
    expect(text).toContain('No node or npm command?');
    expect(text).toContain('npm is included with Node.js');
    expect(text).toContain('https://nodejs.org/en/download');
    expect(getPublicDoc('quickstart')?.sections.find((section) => section.heading === 'Fast path: one command')?.blocks[1]).toEqual({ type: 'code', code: BOOTSTRAP_COMMAND });
    expect(text).toContain(LOGIN_COMMAND);
    expect(text).toContain('not end-to-end encrypted');
    expect(text).toContain('server-trusted');
    expect(text).toContain('very-happy openclaw');
    expect(text).toContain('OpenClaw uses its own local gateway protocol, not ACP');
    expect(text).toContain('very-happy install-terminal-hooks --remove');
    expect(text).toContain('~/.claude/settings.json');
    expect(text).toContain('3. Configure Claude credentials');
    expect(text).toContain('6. Start the machine daemon');
    expect(text).toContain('ANTHROPIC_API_KEY');
    expect(text).toContain('credential source captured at daemon startup');
    expect(text).toContain('This starts a detached background process');
    expect(text).toContain('Required: Node.js 20.19+ within 20.x, 22.13+ within 22.x, or 24+, with npm');
    expect(text).toContain('very-happy doctor');
    expect(text).toContain('upstream-owned happy-server-self-host');
    expect(text).toContain('Provider credentials stay agent-local by default');
    expect(text).toContain('very-happy connect');
    expect(text).toContain("Upstream Happy's core Claude flow");
    expect(text).toContain('tmux keeps the real TTY/TUI alive');
    expect(text).toContain('This mirror is Claude-specific');
    expect(text).toContain('tmux 3.2 or newer');
    expect(text).toContain('non-persistent direct-shell fallback');
    expect(text).toContain('Home Screen');
    expect(text).toContain('native install dialog');
    expect(text).toContain('It never invokes sudo, installs tmux, writes provider credentials');
    expect(text).toContain('downloads the complete script to a random temporary file');
    expect(text).toContain('restart the daemon so it inherits the new environment');
    expect(text).toContain('todoProvider');
    expect(text).toContain('~/.happy/settings.json');
    expect(text).toContain('Settings → Channels');
    expect(text).toContain('Assistant (/assistant)');
    expect(text).toContain('Automatic cross-machine or cross-provider routing is not shipped');
    expect(getPublicDoc('quickstart')?.sections.find((section) => section.heading === '3. Configure Claude credentials')?.blocks[1])
      .toEqual({ type: 'code', code: PROVIDER_KEY_COMMAND });
    expect(PROVIDER_KEY_COMMAND).toContain('ZSH_VERSION');
    expect(PROVIDER_KEY_COMMAND).toContain('read -rs "ANTHROPIC_API_KEY?Anthropic API key: "');
    expect(PROVIDER_KEY_COMMAND).toContain('read -rsp "Anthropic API key: " ANTHROPIC_API_KEY');
  });

  it('documents the exact tmux and endpoint degradation boundaries', () => {
    const text = JSON.stringify(PUBLIC_DOCS);
    expect(text).toContain('Without it, terminals use a non-durable direct shell');
    expect(text).toContain('HAPPY_SERVER_URL selects the API and socket relay');
    expect(text).toContain('HAPPY_WEBAPP_URL selects the browser origin');
    expect(text).toContain('The daemon inherits its environment at startup');
    expect(text).toContain('Use a separate HAPPY_HOME_DIR for each relay');
  });

  it('presents regional relay routing as measured capability without inventing hosted PoPs', () => {
    const text = JSON.stringify(PUBLIC_DOCS);
    const landing = readFileSync(new URL('./LandingScreen.tsx', import.meta.url), 'utf8');
    const relayMap = readFileSync(new URL('./GlobalRelayMap.tsx', import.meta.url), 'utf8');
    const i18n = readFileSync(new URL('../../i18n/publicI18n.ts', import.meta.url), 'utf8');
    const styles = readFileSync(new URL('./public.css', import.meta.url), 'utf8');
    expect(text).toContain('lowest measured healthy RTT');
    expect(text).toContain('runner token additionally binds one session');
    expect(text).toContain('Structured messages remain centrally durable');
    expect(landing).toContain('{c.relayEyebrow}');
    expect(landing).toContain('{c.relayFactRtt}');
    expect(landing).toContain('{c.relayFactVisible}');
    expect(i18n).toContain('REGIONAL RELAY PLANE // LATENCY IS A ROUTING PROBLEM');
    expect(i18n).toContain('REAL RTT · NOT GEOIP GUESSING');
    expect(i18n).toContain('区域 RELAY 平面 // 延迟是路由问题');
    expect(relayMap).toContain('US MACHINE');
    expect(relayMap).toContain('US RELAY');
    expect(relayMap).toContain('SINGAPORE MACHINE');
    expect(relayMap).toContain('SINGAPORE RELAY');
    expect(relayMap).toContain('JAPAN CONTROL');
    expect(relayMap).toContain('NEAREST HEALTHY');
    expect(`${landing}\n${relayMap}\n${i18n}`).not.toMatch(/enterprise-grade|zero latency|global SLA/i);
    expect(styles).toContain('@media (prefers-reduced-motion: reduce)');
    expect(styles).toMatch(/@media \(max-width: 720px\)[\s\S]*\.pub-global-map-stage svg \{ width: 108%;/);
  });

  it('renders the shared architecture SVG set in the in-product architecture guide', () => {
    const architecture = getPublicDoc('architecture');
    const docsScreen = readFileSync(new URL('./DocsScreen.tsx', import.meta.url), 'utf8');
    const images = architecture?.sections.flatMap((section) => section.blocks).filter((block) => block.type === 'image') ?? [];

    expect(images).toHaveLength(5);
    expect(docsScreen).toContain('<Navigate replace to="/docs/quickstart" />');
    expect(docsScreen).toContain('navigator.clipboard.writeText(code)');
    expect(docsScreen).toContain('<CopyableCode');
    expect(images.map((block) => block.type === 'image' ? block.src : '')).toEqual(expect.arrayContaining([
      expect.stringContaining('system-topology.svg'),
      expect.stringContaining('regional-realtime-plane.svg'),
      expect.stringContaining('session-data-flow.svg'),
      expect.stringContaining('dual-path-runtime.svg'),
    ]));
  });

  it('anchors the public keyboard story to shipped chords and browser boundaries', () => {
    const text = JSON.stringify(PUBLIC_DOCS);
    const landing = readFileSync(new URL('./LandingScreen.tsx', import.meta.url), 'utf8');
    const docs = readFileSync(new URL('./DocsScreen.tsx', import.meta.url), 'utf8');
    const proof = readFileSync(new URL('./KeyboardWorkflowProof.tsx', import.meta.url), 'utf8');
    const styles = readFileSync(new URL('./keyboardWorkflowProof.css', import.meta.url), 'utf8');
    const commandPalette = readFileSync(new URL('../command/CommandPalette.tsx', import.meta.url), 'utf8');
    const newTerminal = readFileSync(new URL('../../app/newTerminal.ts', import.meta.url), 'utf8');
    const closeGuard = readFileSync(new URL('../../app/closeGuard.ts', import.meta.url), 'utf8');
    const readme = readFileSync(new URL('../../../../../README.md', import.meta.url), 'utf8');
    const bootstrap = readFileSync(new URL('../../../public/install.sh', import.meta.url), 'utf8');
    const keyboardDoc = readFileSync(new URL('../../../../../docs/keyboard-shortcuts.md', import.meta.url), 'utf8');
    expect(text).toContain('Command K on macOS or Ctrl K on Windows and Linux');
    expect(text).toContain('Ctrl W remains browser/window behavior');
    expect(text).not.toContain('non-macOS installed PWAs use the platform Ctrl app chord');
    expect(landing).toContain('<KeyboardWorkflowProof compact />');
    expect(docs).toContain('<KeyboardWorkflowProof compact />');
    expect(proof).toContain("import '../command/commandpalette.css'");
    expect(proof).toContain('className="cp-panel"');
    expect(proof).toContain('ime.isGuarded(event)');
    expect(proof).toContain('PUBLIC_COMMAND_PROOF_EVENT');
    expect(proof).not.toContain("window.addEventListener('keydown'");
    expect(proof).toContain('role="combobox"');
    expect(proof).toContain('aria-activedescendant={activeItemId}');
    expect(proof).toContain('role="listbox"');
    expect(proof).toContain('role="option"');
    expect(proof).toContain('aria-selected={index === active}');
    expect(proof).toContain("reducedMotion ? 'auto' : 'smooth'");
    expect(proof).toContain('window.clearTimeout(summonTimerRef.current)');
    // B-677 → B-865: the touch path the copy describes must match the app — the
    // sidebar 🔍 and ⌘⇧F open the ⌘K palette itself (one search entry).
    expect(proof).toContain('the sidebar search button opens this same palette');
    expect(proof).not.toContain('opens session search');
    const sidebar = readFileSync(new URL('../sessions/Sidebar.tsx', import.meta.url), 'utf8');
    expect(sidebar).toMatch(/aria-label=\{t\("sessionSearch\.title"\)\}[^>]*onClick=\{openSessionSearch\}/);
    const searchEvents = readFileSync(new URL('../search/sessionSearchEvents.ts', import.meta.url), 'utf8');
    expect(searchEvents).toMatch(/export function openSessionSearch\(\): void \{\s*window\.dispatchEvent\(new Event\(COMMAND_PALETTE_OPEN_EVENT\)\);/);
    expect(commandPalette).toContain('const OPEN_EVENT = COMMAND_PALETTE_OPEN_EVENT;');
    expect(commandPalette).toContain('matchSessionSearchChord(e, IS_MAC');
    expect(proof).not.toMatch(/@\/sync\//);
    expect(proof).not.toMatch(/@\/auth\//);
    expect(styles).toContain('@media (prefers-reduced-motion: reduce)');
    expect(styles).toMatch(/\.kwp-palette \.cp-panel[^}]*max-height/);
    expect(styles).toContain('container: keyboard-workflow / inline-size');
    expect(styles).toMatch(/@container keyboard-workflow \(max-width: 880px\)[\s\S]*\.kwp-layout \{ grid-template-columns: minmax\(0, 1fr\); \}/);
    expect(styles).toMatch(/@container keyboard-workflow \(max-width: 880px\)[\s\S]*\.kwp--compact \.kwp-layout \{ grid-template-columns: minmax\(0, 1fr\); \}/);
    expect(styles).not.toMatch(/@container keyboard-workflow[^}]*\.kwp \{ grid-template-columns/);
    expect(styles).toMatch(/@container keyboard-workflow \(max-width: 560px\)[\s\S]*\.kwp-palette \{ transform: none; \}/);
    expect(styles).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(styles).not.toContain('var(--accent-glow)');
    expect(styles).not.toContain('var(--accent-2)');
    expect(commandPalette).toContain('isAppChord(e)');
    expect(commandPalette).toContain("IS_MAC ? '⌘J' : 'Ctrl+J'");
    expect(newTerminal).toContain("IS_MAC ? '⌘N · ⌥N' : 'Ctrl+N · Alt+N'");
    expect(newTerminal).toContain('isAppChord(e)');
    expect(newTerminal).toContain('const altN =');
    expect(closeGuard).toContain('const cmdW = e.metaKey');
    expect(closeGuard).not.toContain('const cmdW = e.ctrlKey');
    expect(readme).toContain('keyboard and touch reference');
    expect(readme).toContain('.github/readme-hero.svg');
    expect(readme).toContain(BOOTSTRAP_COMMAND);
    expect(bootstrap).toContain('run "$VH_BIN" auth login');
    expect(bootstrap).toContain('run "$VH_BIN" daemon start');
    expect(keyboardDoc).toContain('Normal browser tabs reserve `Command/Ctrl+N` and `Command/Ctrl+W`');
    expect(keyboardDoc).toContain('`Ctrl+N` outside editable/terminal input');
    expect(keyboardDoc).not.toContain('All global shortcuts are guarded during IME composition');
    const productPreview = readFileSync(new URL('./ProductWorkspacePreview.tsx', import.meta.url), 'utf8');
    expect(productPreview).toContain('window.dispatchEvent(new Event(PUBLIC_COMMAND_PROOF_EVENT))');
    expect(productPreview).toContain("'Search actions, chats, and terminals'");
    expect(productPreview).toContain('onClick={onSearch}');
  });

  it('resolves known slugs and rejects unknown routes', () => {
    expect(getPublicDoc('quickstart')?.label).toBe('Quick start');
    expect(getPublicDoc('missing')).toBeUndefined();
  });

  it('keeps public positioning honest about shipped agents and roadmap', () => {
    const landing = readFileSync(new URL('./LandingScreen.tsx', import.meta.url), 'utf8');
    const publicI18n = readFileSync(new URL('../../i18n/publicI18n.ts', import.meta.url), 'utf8');
    const landingCopy = `${landing}\n${publicI18n}`;
    const productPreview = readFileSync(new URL('./ProductWorkspacePreview.tsx', import.meta.url), 'utf8');
    const continuityProof = readFileSync(new URL('./MobileContinuityProof.tsx', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
    expect(landingCopy).toContain('Claude Code');
    expect(landingCopy).toContain('Codex');
    expect(landingCopy).toContain('First-class support for Claude Code, Codex, Antigravity (agy), Gemini CLI, and pi');
    expect(landingCopy).toContain('OpenCode and custom commands through the CLI ACP beta');
    expect(landingCopy).not.toContain('ACP extensible');
    expect(landingCopy).toContain('REAL PRODUCT // SANITIZED DATA');
    expect(landingCopy).toContain('FIRST CONNECTION // THREE MOVES');
    expect(landingCopy).toContain('Prepare the machine');
    expect(landingCopy).toContain('Connect and keep it online');
    expect(landingCopy).toContain('Node 20.19+ within 20.x, 22.13+ within 22.x, or 24+ is required');
    expect(landingCopy).toContain('tmux is recommended for durable terminals');
    expect(continuityProof).toContain('STRUCTURED WHEN YOU WANT IT // NATIVE WHEN YOU NEED IT');
    expect(continuityProof).toContain('REAL TUI · TMUX-BACKED');
    expect(continuityProof).toContain("'STRUCTURED MIRROR'");
    expect(productPreview).toContain('terminal and files');
    expect(productPreview).toContain('Open task board');
    expect(productPreview).toContain('Optional terminal hooks installed');
    expect(productPreview).not.toContain('Sanitized Codex terminal');
    expect(productPreview).toContain('Task board');
    expect(landingCopy).toContain('You get to be Very Happy.');
    expect(productPreview).toContain('Example multi-machine session command panel');
    expect(productPreview).toContain('office · codex');
    expect(landingCopy).not.toContain('private Tanka deployment');
    // pi is a supported agent now (B-632/B-633): no agent is labelled roadmap.
    expect(landingCopy).toContain('AGENT FABRIC · SHIPPED + BETA');
    expect(landingCopy).not.toContain('SHIPPED + BETA + ROADMAP');
    expect(landingCopy).toContain('pi is supported through its managed runner');
    expect(landingCopy).not.toContain('not end-to-end encrypted');
    expect(landingCopy).toContain('Cloud convenience or your own infrastructure.');
    expect(html).not.toContain('Claude Code, from any browser.');
  });

  it('keeps the SDK and tmux dual-path copy aligned with shipped transport boundaries', () => {
    const cliPackage = readFileSync(new URL('../../../../happy-cli/package.json', import.meta.url), 'utf8');
    const sdkQuery = readFileSync(new URL('../../../../happy-cli/src/claude/sdk/query.ts', import.meta.url), 'utf8');
    const terminalControl = readFileSync(new URL('../../../../happy-cli/src/terminal/controlClient.ts', import.meta.url), 'utf8');
    const terminalManager = readFileSync(new URL('../../../../happy-cli/src/terminal/webTerminal.ts', import.meta.url), 'utf8');
    const terminalTests = readFileSync(new URL('../../../../happy-cli/src/terminal/webTerminal.test.ts', import.meta.url), 'utf8');
    const mirrorManager = readFileSync(new URL('../../../../happy-cli/src/mirror/mirrorManager.ts', import.meta.url), 'utf8');
    const architecture = readFileSync(new URL('../../../../../docs/architecture.md', import.meta.url), 'utf8');
    expect(cliPackage).toContain('@anthropic-ai/claude-agent-sdk');
    expect(sdkQuery).toContain('query as sdkQuery');
    expect(terminalControl).toContain('tmux -C attach-session -t vh-<id>');
    expect(terminalControl).toContain("['-C', 'attach-session', '-t'");
    expect(terminalManager).toContain("import { ControlClient } from './controlClient'");
    expect(terminalManager).toContain('No-tmux fallback');
    expect(terminalManager).toContain('tmux ≥3.2');
    expect(terminalTests).toContain('accepts tmux ≥3.2');
    expect(terminalTests).toContain('rejects older tmux and unparseable output');
    expect(mirrorManager).toContain("spawnSync('tmux', tmuxArgs(['has-session'");
    expect(architecture).toContain('Structured agent path and universal terminal path');
    expect(architecture).toContain('not a screenshot or a browser reimplementation');
  });

  it('keeps Web-first, terminal-neutral, and MCP claims aligned with shipped paths', () => {
    const text = JSON.stringify(PUBLIC_DOCS);
    const landing = readFileSync(new URL('./LandingScreen.tsx', import.meta.url), 'utf8');
    const publicI18n = readFileSync(new URL('../../i18n/publicI18n.ts', import.meta.url), 'utf8');
    const landingCopy = `${landing}\n${publicI18n}`;
    const readme = readFileSync(new URL('../../../../../README.md', import.meta.url), 'utf8');
    const gettingStarted = readFileSync(new URL('../../../../../docs/getting-started.md', import.meta.url), 'utf8');
    const architecture = readFileSync(new URL('../../../../../docs/architecture.md', import.meta.url), 'utf8');
    const channels = readFileSync(new URL('../../../../../docs/channels.md', import.meta.url), 'utf8');
    const managedClaude = readFileSync(new URL('../../../../happy-cli/src/claude/utils/startHappyServer.ts', import.meta.url), 'utf8');
    const codexBridge = readFileSync(new URL('../../../../happy-cli/src/codex/happyMcpStdioBridge.ts', import.meta.url), 'utf8');
    const acpRunner = readFileSync(new URL('../../../../happy-cli/src/agent/acp/runAcp.ts', import.meta.url), 'utf8');
    const geminiRunner = readFileSync(new URL('../../../../happy-cli/src/gemini/runGemini.ts', import.meta.url), 'utf8');
    const assistantTools = readFileSync(new URL('../../../../happy-cli/src/assistant/assistantTools.ts', import.meta.url), 'utf8');
    const webTerminal = readFileSync(new URL('../../../../happy-cli/src/terminal/webTerminal.ts', import.meta.url), 'utf8');
    const standaloneMcp = readFileSync(new URL('../../../../happy-cli/src/commands/mcp.ts', import.meta.url), 'utf8');

    for (const source of [text, landingCopy, readme, gettingStarted]) {
      expect(source).toMatch(/Web(?: UI)?(?: or| \/) installable PWA|Web\s*\/\s*PWA/i);
      expect(source).toMatch(/recommended daily|everyday workspace|daily workspace/i);
    }
    expect(landing).toContain('<ProductWorkspacePreview fileTransferDemo />');
    expect(landingCopy).toContain('ordinary xterm-256color text TUIs—not only coding agents');
    expect(landingCopy).toContain('REAL PRODUCT // SANITIZED DATA');
    expect(landingCopy).not.toContain('LIVE PRODUCT UI');
    expect(architecture).toContain('terminal transport is intentionally agent-neutral');
    expect(architecture).toContain('ordinary xterm-compatible text TUI');
    expect(webTerminal).toContain("env.TERM = 'xterm-256color'");
    for (const source of [text, readme, gettingStarted, architecture]) {
      expect(source).toContain('xterm-256color');
      expect(source).toMatch(/sixel/i);
    }
    expect(readme).toContain('The terminal is the compatibility layer.');

    for (const tool of ['change_title', 'copy_to_clipboard', 'open_preview', 'report_progress']) {
      expect(channels).toContain(tool);
    }
    expect(managedClaude).toContain("registerTool('change_title'");
    expect(managedClaude).toContain('registerTool(CLIPBOARD_TOOL_NAME');
    expect(managedClaude).toContain('registerTool(PREVIEW_TOOL_NAME');
    expect(managedClaude).toContain('registerReportProgressTool(mcp, ');
    // B-1046: stdio bridge dynamically proxies ListTools/CallTool from startHappyServer (zero hardcoded drift).
    expect(codexBridge).toContain('ListToolsRequestSchema');
    expect(codexBridge).toContain('CallToolRequestSchema');
    expect(codexBridge.match(/registerTool\(/g)).toBeNull();
    expect(acpRunner).toContain("join(projectPath(), 'bin', 'very-happy-mcp.mjs')");
    expect(geminiRunner).toContain("join(projectPath(), 'bin', 'very-happy-mcp.mjs')");
    for (const tool of ['sessions_list', 'session_read', 'session_send', 'session_spawn', 'session_kill', 'session_archive', 'terminals_list', 'terminal_read', 'terminal_send', 'memory_update', 'journal_append']) {
      expect(assistantTools).toContain(`'${tool}'`);
      expect(text).toContain(tool);
      expect(channels).toContain(tool);
    }
    // B-916b/c: the assistant surface is the main agent's (assistant variant outside any team scope,
    // with the gate runtime); a pi / ACP assistant keeps the B-051 session tools only (QA77 #6).
    expect(managedClaude).toContain('return options?.assistant === true && !env.VH_TEAM_SCOPE_FILE && options.mainAgent !== undefined;');
    expect(managedClaude).toContain('...(isMainAgentSession(options) ? [...ASSISTANT_TOOL_NAMES, ...MAIN_AGENT_TOOL_NAMES, DISPATCH_APPROVED_TOOL, FOLLOWUPS_LIST_TOOL] : [])');
    expect(managedClaude).toContain('...(isLegacyAssistantSession(options) ? ASSISTANT_TOOL_NAMES : [])');
    // The standalone server inlines three tools: clipboard (always),
    // terminal preview and title, which exists only inside a Very Happy web
    // terminal (`resolveMcpTerminalId`: VH_TERMINAL_ID set and no HAPPY_MCP_URL,
    // B-343). The six session tools are delegated to the assistant module and
    // only behind the assistant surface (HAPPY_SESSION_VARIANT=assistant, not
    // happy-managed claude) — mcpToolSurface.test.ts pins both rules.
    expect(standaloneMcp.match(/registerTool\(/g)).toHaveLength(3);
    expect(standaloneMcp).toContain('server.registerTool(PREVIEW_TOOL_NAME, {');
    expect(standaloneMcp).toContain('CLIPBOARD_TOOL_NAME');
    expect(standaloneMcp).toContain("server.registerTool(TERMINAL_TITLE_TOOL_NAME, {");
    expect(standaloneMcp).toContain("if (surface === 'assistant' && !process.env.VH_TEAM_SCOPE_FILE) {\n        registerAssistantSessionTools(server);");
    expect(standaloneMcp).not.toContain('registerAssistantTools(');
    // The env read lives in mcpToolSurface (pure, tested), never inline here.
    expect(standaloneMcp).not.toContain('process.env.VH_TERMINAL_ID');
    expect(standaloneMcp).toContain('resolveMcpTerminalId(process.env)');
    expect(text).toContain('--scope user');
    expect(text).toContain('every Claude session for that OS user');
    expect(channels).toContain('not bound to a Very Happy terminal');
    expect(channels).toContain('`copy_to_clipboard` only');
    expect(channels).toContain('`HAPPY_SESSION_VARIANT=assistant`');
    expect(channels).toContain('stays clipboard-only under a happy-managed Claude');
  });

  it('backs the public ACP claim with the shipped SDK, routes, and compatibility boundary', () => {
    const landing = readFileSync(new URL('./LandingScreen.tsx', import.meta.url), 'utf8');
    const publicI18n = readFileSync(new URL('../../i18n/publicI18n.ts', import.meta.url), 'utf8');
    const landingCopy = `${landing}\n${publicI18n}`;
    const cliPackage = readFileSync(new URL('../../../../happy-cli/package.json', import.meta.url), 'utf8');
    const cliIndex = readFileSync(new URL('../../../../happy-cli/src/main.ts', import.meta.url), 'utf8');
    const acpConfig = readFileSync(new URL('../../../../happy-cli/src/agent/acp/acpAgentConfig.ts', import.meta.url), 'utf8');
    const openClawBackend = readFileSync(new URL('../../../../happy-cli/src/openclaw/OpenClawBackend.ts', import.meta.url), 'utf8');
    const protocolDoc = readFileSync(new URL('../../../../../docs/session-protocol.md', import.meta.url), 'utf8');
    expect(cliPackage).toContain('@agentclientprotocol/sdk');
    expect(cliIndex).toContain("subcommand === 'acp'");
    expect(cliIndex).toContain("subcommand === 'gemini'");
    expect(cliIndex).toContain("subcommand === 'openclaw'");
    expect(cliIndex).toContain('very-happy install-terminal-hooks');
    expect(cliIndex).toContain('parseTerminalHooksArgs(args.slice(1))');
    expect(acpConfig).toContain("gemini: { command: 'gemini'");
    expect(acpConfig).toContain("opencode: { command: 'opencode'");
    expect(openClawBackend).toContain('Unlike ACP-based backends, OpenClaw uses its own protocol');
    expect(landingCopy).toContain('compatible ACP stdio endpoint');
    expect(landingCopy).toContain('CLI ACP beta');
    expect(protocolDoc).toContain('**not** the Agent Client');
    expect(protocolDoc).toContain('share the acronym “ACP.”');
  });

  it('keeps branded public motion meaningful and fully reducible', () => {
    const landing = readFileSync(new URL('./LandingScreen.tsx', import.meta.url), 'utf8');
    const styles = readFileSync(new URL('./public.css', import.meta.url), 'utf8');
    const featureStyles = readFileSync(new URL('./coreFeatureProofs.css', import.meta.url), 'utf8');
    const mobileStyles = readFileSync(new URL('./mobileContinuityProof.css', import.meta.url), 'utf8');
    const scheduler = readFileSync(new URL('./SchedulerTopologyProof.tsx', import.meta.url), 'utf8');
    const schedulerStyles = readFileSync(new URL('./schedulerTopologyProof.css', import.meta.url), 'utf8');
    expect(landing).toContain('pub-product-frame');
    expect(landing).toContain('pub-product-facts');
    expect(landing).toContain('EXAMPLE WORKSPACE · DEMO DATA');
    expect(landing).toContain('PASTE FILE → SELECTED MACHINE');
    expect(landing).not.toContain('CONNECTED · 42 MS');
    expect(landing).not.toContain('FLEET / LIVE NOW');
    expect(styles).toContain('@keyframes pub-field-drift');
    expect(styles).toContain('@keyframes pub-frame-signal');
    expect(styles).toContain('@keyframes pub-title-sheen');
    expect(styles).toContain('@keyframes pub-hero-tunnel');
    expect(styles).toContain('@keyframes pub-stage-scan');
    expect(styles).toContain('@keyframes pub-stage-float');
    expect(styles).toContain('@keyframes pub-stage-orbit');
    expect(styles).toContain('@keyframes pub-stage-packet');
    expect(landing).not.toContain('pub-stage-node');
    expect(landing).not.toContain('EDGE-RELAY');
    expect(landing).not.toContain('STUDIO-MAC');
    expect(landing).not.toContain('BUILD-NODE');
    expect(landing).not.toContain('HW-SG');
    expect(landing).not.toContain('MAC-OFFICE');
    expect(styles).toContain('@media (prefers-reduced-motion: reduce)');
    expect(styles).toMatch(/\.pub-hero-product::before[^}]*animation: none/);
    expect(styles).toMatch(/\.pub-page::after[^}]*animation: none/);
    expect(styles).toMatch(/\.pub-hero::after[^}]*animation: none/);
    expect(styles).toMatch(/\.pub-stage-float[^}]*animation: none/);
    expect(styles).toMatch(/\.pub-stage-orbit[^}]*animation: none/);
    expect(styles).toMatch(/\.pub-stage-packet[^}]*animation: none/);
    expect(styles).not.toContain('.pub-stage-node');
    expect(styles).toMatch(/\.pub-agent-grid article[^}]*transition: none/);
    expect(featureStyles).toContain('@media (prefers-reduced-motion: reduce)');
    expect(featureStyles).toContain('animation-duration: 0.01ms !important');
    const phoneMotion = mobileStyles.slice(
      mobileStyles.indexOf('@keyframes mcp-phone-float'),
      mobileStyles.indexOf('@keyframes mcp-ring-breathe'),
    );
    expect(phoneMotion).toContain('filter: brightness');
    expect(phoneMotion).not.toContain('translate');
    expect(mobileStyles).toContain('--mcp-arrow-rotation: 90deg');
    expect(scheduler).toContain('Interactive sanitized Very Happy scheduler architecture');
    expect(scheduler).toContain('YOU CHOOSE THE ROUTE');
    expect(scheduler).toContain('Your computer');
    expect(scheduler).toContain('Remote server');
    expect(scheduler).toContain('Any runtime');
    expect(scheduler).toContain('Claude Code');
    expect(scheduler).toContain('Codex');
    expect(scheduler).toContain('Gemini');
    expect(scheduler).not.toContain("id: 'opencode'");
    expect(scheduler).toContain('Any text TUI');
    expect(scheduler).toContain('CLI + daemon');
    expect(scheduler).toContain('API + webhooks');
    expect(scheduler).toContain('MCP tools');
    expect(scheduler).toContain('Agent Teams');
    expect(scheduler).toContain('CLOUD OR SELF-HOSTED RELAY');
    expect(scheduler).toContain('CLI + DAEMON');
    expect(scheduler).toContain('opt-in');
    expect(scheduler).toContain('runner-specific');
    expect(schedulerStyles).toContain('@keyframes scheduler-route-flow');
    expect(schedulerStyles).toContain('@keyframes scheduler-orbit');
    expect(schedulerStyles).toContain('@container scheduler-proof (max-width: 520px)');
    expect(schedulerStyles).toMatch(/@media \(max-width: 680px\)[\s\S]*\.scheduler-proof \{ height: 520px; \}/);
    const schedulerContainerBlock = schedulerStyles.slice(
      schedulerStyles.indexOf('@container scheduler-proof'),
      schedulerStyles.indexOf('@media (max-width: 680px)'),
    );
    expect(schedulerContainerBlock).not.toContain('.scheduler-proof { height:');
    expect(schedulerStyles).toContain('@media (prefers-reduced-motion: reduce)');
    expect(schedulerStyles).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });

  it('shows personal workflows before the workspace demo and optional Teams tour', () => {
    const landing = readFileSync(new URL('./LandingScreen.tsx', import.meta.url), 'utf8');
    const why = readFileSync(new URL('./WhyVeryHappy.tsx', import.meta.url), 'utf8');
    const whyStyles = readFileSync(new URL('./whyVeryHappy.css', import.meta.url), 'utf8');
    const readme = readFileSync(new URL('../../../../../README.md', import.meta.url), 'utf8');
    const pageOrder = landing.slice(landing.indexOf('return <div className="pub-page pub-landing"'));
    const readmeWhy = readme.slice(readme.indexOf('## Why choose Very Happy?'), readme.indexOf('## One command to your first machine'));

    expect(pageOrder).toContain('<HeroProductStage />');
    const teamsStory = readFileSync(new URL('./TeamsStory.tsx', import.meta.url), 'utf8');
    expect(teamsStory).toContain('<TeamsDiagram />');
    expect(pageOrder).toContain('<TeamsStory />');
    expect(pageOrder).toContain('<ProductShowcase />');
    expect(pageOrder).toContain('<WhyVeryHappy />');
    expect(pageOrder).toContain('<StartAndTrust />');
    expect(pageOrder).toContain('<MobileContinuityProof />');
    expect(pageOrder).toContain('<CoreFeatureProofs />');
    expect(pageOrder.indexOf('<ProductShowcase />')).toBeLessThan(pageOrder.indexOf('<TeamsStory />'));
    expect(pageOrder.indexOf('<ProductShowcase />')).toBeLessThan(pageOrder.indexOf('<RuntimeArchitectureProof />'));
    expect(pageOrder.indexOf('<WhyVeryHappy />')).toBeLessThan(pageOrder.indexOf('<ProductShowcase />'));
    expect(pageOrder.indexOf('<WhyVeryHappy />')).toBeLessThan(pageOrder.indexOf('<StartAndTrust />'));
    expect(pageOrder.indexOf('<StartAndTrust />')).toBeLessThan(pageOrder.indexOf('<MobileContinuityProof />'));
    expect(pageOrder.indexOf('<MobileContinuityProof />')).toBeLessThan(pageOrder.indexOf('<CoreFeatureProofs />'));
    expect(why).toContain('routes.map');
    expect(whyStyles).toContain('@keyframes why-vh-packet');
    expect(whyStyles).toContain('@media (prefers-reduced-motion: reduce)');
    expect(readmeWhy.match(/^\| “/gm)).toHaveLength(5);
    expect(readmeWhy).toContain('My agents and terminals are scattered across several machines.');
    expect(readmeWhy).toContain('Remote control must fit my operating model.');
  });

  it('renders public product proof from production UI class contracts without app state imports', () => {
    const preview = readFileSync(new URL('./ProductWorkspacePreview.tsx', import.meta.url), 'utf8');
    const sidebar = readFileSync(new URL('../sessions/Sidebar.tsx', import.meta.url), 'utf8');
    expect(preview).toContain("import '../sessions/sidebar.css'");
    expect(preview).toContain("import '../terminal/terminal.css'");
    expect(preview).toContain("import '../files/fsbrowser.css'");
    expect(preview).toContain("import '../session/message.css'");
    expect(preview).toContain("import '../session/mirror.css'");
    expect(preview).toContain("import '../session/toolgroup.css'");
    expect(preview).toContain("import '../board/board.css'");
    expect(preview).toContain('className="term-screen"');
    expect(preview).toContain('className="fsb-viewer product-file-preview"');
    expect(preview).toContain('className="mrb"');
    expect(preview).toContain('className="mri"');
    expect(preview).toContain('className="tg tg--done"');
    expect(preview).toContain("'- font-size: var(--fs-14);");
    expect(preview).toContain('className="sd"');
    expect(preview).toContain('className="bd"');
    expect(preview).toContain('window.requestAnimationFrame');
    expect(preview.match(/\sinert[> }]/g)?.length).toBeGreaterThanOrEqual(2);
    expect(preview).not.toMatch(/@\/sync\//);
    expect(preview).not.toMatch(/@\/auth\//);
    expect(preview).not.toMatch(/from ['"].*WebTerminalScreen/);
    expect(preview).not.toContain('FsBrowser machineId');
    expect(sidebar).toContain('getSessionSidebarSubtitle(s)');
    expect(sidebar).toContain('`${tm.machineName} · terminal`');
  });

  it('makes every narrow product surface usable instead of shrinking desktop mockups', () => {
    const landing = readFileSync(new URL('./LandingScreen.tsx', import.meta.url), 'utf8');
    const preview = readFileSync(new URL('./ProductWorkspacePreview.tsx', import.meta.url), 'utf8');
    const styles = readFileSync(new URL('./productWorkspacePreview.css', import.meta.url), 'utf8');
    const publicStyles = readFileSync(new URL('./public.css', import.meta.url), 'utf8');
    expect(preview).toContain('onClose={closeFiles}');
    expect(preview).toContain('onClick={openFiles}');
    expect(preview).toContain('onBack={closeFile}');
    expect(preview).toContain('aria-controls={filesId}');
    expect(preview).toContain('aria-expanded={filesOpen}');
    expect(preview).toContain("window.getComputedStyle(event.currentTarget).position !== 'absolute'");
    expect(preview).toContain('onKeyDown={keepOverlayFocus}');
    expect(preview).toContain('useLayoutEffect(() =>');
    expect(preview).toContain('fileButtonRefs.current[lastFile.current]?.focus()');
    expect(preview).not.toMatch(/<button[^>]*className="fsb-crumb/);
    expect(preview).toContain('LOCAL PREVIEW · NOT SENT');
    expect(preview).toContain('initialFilesOpen = true');
    expect(preview).toContain('useState(initialFilesOpen)');
    expect(preview).not.toContain('Send to the running Claude terminal');
    expect(preview).toContain('useImeGuard()');
    expect(preview).toContain('ime.isGuarded(event)');
    expect(preview).toContain('onCompositionStart={ime.onCompositionStart}');
    expect(preview).not.toContain("'ArrowDown', 'ArrowLeft', 'ArrowUp'");
    expect(styles).toContain('container: product-preview / inline-size');
    expect(styles).toContain('@container product-preview (max-width: 760px)');
    expect(styles).toMatch(/@container product-preview \(max-width: 760px\)[\s\S]*\.product-term-files \{ position: absolute; inset: 0; z-index: 2; display: flex; width: 100%; max-width: 100%; \}/);
    expect(styles).toMatch(/\.term-screen:has\(\.product-term-files\)[^}]*\.term-header,[\s\S]*\.term-mid:has\(\.product-term-files\)[^}]*\.term-host \{ visibility: hidden; \}/);
    expect(styles).toMatch(/\.product-preview \.bd-cols \{ display: block; overflow-y: auto; \}/);
    expect(styles).toContain('@container product-preview (max-width: 480px)');
    expect(publicStyles).toContain('.pub-page.pub-landing { overflow: clip visible; }');
    expect(publicStyles).toMatch(/\.pub-start code \{[^}]*white-space: pre-line/);
    expect(landing).not.toContain('One thread. Three ways');
  });

  it('shows terminal-to-conversation continuity in authentic mobile product surfaces', () => {
    const landing = readFileSync(new URL('./LandingScreen.tsx', import.meta.url), 'utf8');
    const docs = readFileSync(new URL('./DocsScreen.tsx', import.meta.url), 'utf8');
    const proof = readFileSync(new URL('./MobileContinuityProof.tsx', import.meta.url), 'utf8');
    const styles = readFileSync(new URL('./mobileContinuityProof.css', import.meta.url), 'utf8');
    expect(landing).toContain('<MobileContinuityProof />');
    expect(docs).toContain('<MobileContinuityProof compact />');
    expect(proof).toContain('initialView="terminal" initialFilesOpen={false} sidebar={false}');
    expect(proof).toContain('initialView="conversation" sidebar={false}');
    expect(proof).toContain('SAME CLAUDE PROCESS');
    expect(proof).toMatch(/optional Claude hooks/i);
    expect(proof).toContain('TERM · SOURCE');
    expect(proof).toContain('CHAT · MIRROR');
    expect(proof).not.toContain('TERM · LIVE');
    expect(proof).toContain('Tap “Back to terminal”');
    expect(proof).not.toMatch(/@\/sync\//);
    expect(proof).not.toMatch(/@\/auth\//);
    expect(styles).toContain('container: mobile-continuity / inline-size');
    expect(styles).toContain('@container mobile-continuity (max-width: 620px)');
    expect(styles).toContain('@media (prefers-reduced-motion: reduce)');
    expect(styles).toMatch(/prefers-reduced-motion[\s\S]*\.mcp-phone:hover \.mcp-phone-shell \{ transform: none/);
    expect(styles).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });

  it('navigates the product proof through real product controls instead of marketing scene tabs', () => {
    const preview = readFileSync(new URL('./ProductWorkspacePreview.tsx', import.meta.url), 'utf8');
    const styles = readFileSync(new URL('./productWorkspacePreview.css', import.meta.url), 'utf8');
    const publicStyles = readFileSync(new URL('./public.css', import.meta.url), 'utf8');
    expect(preview).not.toContain('pub-product-tabs');
    expect(preview).not.toContain('role="tablist"');
    expect(preview).not.toContain('role="tab"');
    expect(preview).not.toContain('tabRefs');
    expect(publicStyles).not.toContain('.pub-product-tabs');
    expect(preview).toContain("'Open task board'");
    expect(preview).toContain('onClick={onBoard}');
    expect(preview).toContain('onClick={onStructured}');
    expect(preview).toContain('onClick={onFiles}');
    expect(preview).toContain('onClick={onBack}');
    expect(preview).toContain('data-product-session');
    expect(preview).toContain('product-app--nav-open');
    expect(preview).toContain('aria-live="polite"');
    expect(preview).toContain('event.target !== event.currentTarget');
    expect(preview).toContain("focusInsideProduct('.product-detail .vh-back')");
    expect(styles).toContain('.product-app--nav-open .product-sidebar');
    expect(styles).toContain('.product-app--nav-open .product-detail { visibility: hidden; }');
  });

  it('renders the ordinary session launcher without public-route app state', () => {
    const proof = readFileSync(new URL('./CoreFeatureProofs.tsx', import.meta.url), 'utf8');
    const styles = readFileSync(new URL('./coreFeatureProofs.css', import.meta.url), 'utf8');
    expect(proof).toContain("import '../sessions/newsession.css'");
    expect(proof).toContain("['claude', 'codex', 'agy', 'gemini', 'pi', 'dsh', 'openclaw']");
    expect(proof).toContain("status: 'FIRST-CLASS · NATIVE ACP'");
    expect(proof).toContain('OpenClaw gateway over its own protocol—not ACP');
    expect(proof).toContain('SANITIZED DEMO · NO CONNECTION');
    const landing = readFileSync(new URL('./LandingScreen.tsx', import.meta.url), 'utf8');
    const product = readFileSync(new URL('./ProductWorkspacePreview.tsx', import.meta.url), 'utf8');
    expect(landing).toContain('<ProductWorkspacePreview fileTransferDemo />');
    expect(product).toContain('Local file handoff preview: paste or drop a file here');
    expect(product).toContain('Uploaded to the selected machine · path pasted, not executed');
    expect(product).toContain('Preview screenshot handoff');
    expect(proof).toContain('aria-labelledby={sectionTitleId}');
    expect(proof).not.toContain('id="cfp-voice-title"');
    expect(proof).not.toMatch(/@\/sync\//);
    expect(proof).not.toMatch(/@\/auth\//);
    expect(styles).toContain('font-size: var(--fs-16)');
    expect(styles).toMatch(/\.cfp-surface-bar i \{[^}]*background: var\(--text-faint\)/);
    expect(styles).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });

  it('documents bounded terminal file handoff without claiming zero-knowledge transfer', () => {
    const text = JSON.stringify(PUBLIC_DOCS);
    const readme = readFileSync(new URL('../../../../../README.md', import.meta.url), 'utf8');
    const architecture = readFileSync(new URL('../../../../../docs/architecture.md', import.meta.url), 'utf8');
    const gettingStarted = readFileSync(new URL('../../../../../docs/getting-started.md', import.meta.url), 'utf8');
    const security = readFileSync(new URL('../../../../../docs/security.md', import.meta.url), 'utf8');
    for (const source of [text, readme, architecture, gettingStarted, security]) {
      expect(source).toContain('8 MB');
      expect(source).toContain('~/.happy/uploads/terminal/');
      expect(source).toMatch(/trusted relay/i);
    }
    expect(readme).toContain('It never presses Enter for you.');
    expect(architecture).toContain('atomically exposes');
    expect(gettingStarted).toContain('does not press Enter or execute a command');
    expect(security).toContain('not a private side channel');
  });

  it('keeps multiple product previews in separate id and focus scopes', () => {
    const hero = getProductPreviewIds('hero');
    const showcase = getProductPreviewIds('showcase');
    const preview = readFileSync(new URL('./ProductWorkspacePreview.tsx', import.meta.url), 'utf8');
    expect(new Set([
      hero.panel,
      hero.files,
      showcase.panel,
      showcase.files,
    ]).size).toBe(4);
    expect(preview).toContain('focusInsideProduct');
    expect(preview).toContain("window.getComputedStyle(sidebarElement).display !== 'none'");
    expect(preview).not.toContain('document.getElementById');
    expect(preview).not.toContain('<main className="product-detail">');
  });

  it('keeps anonymous public routes outside the authenticated app bundle', () => {
    const main = readFileSync(new URL('../../main.tsx', import.meta.url), 'utf8');
    const publicRoot = readFileSync(new URL('../../app/PublicRoot.tsx', import.meta.url), 'utf8');
    const landing = readFileSync(new URL('./LandingScreen.tsx', import.meta.url), 'utf8');
    expect(landing).not.toContain('to="/whats-new"');
    expect(landing).not.toContain('to="/changelog"');
    expect(landing).toContain('href={`${base}whats-new`}');
    expect(landing).toContain('href={`${base}changelog`}');
    const appRoot = readFileSync(new URL('../../app/AppRoot.tsx', import.meta.url), 'utf8');
    const publicShell = readFileSync(new URL('./PublicShell.tsx', import.meta.url), 'utf8');
    const publicLegal = readFileSync(new URL('../legal/PublicLegalScreen.tsx', import.meta.url), 'utf8');
    const readme = readFileSync(new URL('../../../../../README.md', import.meta.url), 'utf8');
    const vite = readFileSync(new URL('../../../vite.config.ts', import.meta.url), 'utf8');
    expect(main).not.toMatch(/^import .*AppRoot/m);
    expect(main).toContain("import('./app/PublicRoot.tsx')");
    expect(main).toContain("import('./app/AppRoot.tsx')");
    expect(main).toContain('auth_credentials');
    expect(main).toContain('shouldUsePublicRoot(routePath, hasStoredCredentials, BRAND.landingEnabled)');
    expect(publicRoot).toContain("path: '/welcome'");
    expect(appRoot).toContain("path: '/welcome'");
    expect(publicShell).toContain('to="/welcome"');
    expect(publicLegal).toContain('className="legal-brand" to="/welcome"');
    expect(readme).toContain('href="https://veryhappy.dev/welcome"');
    expect(publicRoot).not.toContain('AuthProvider');
    expect(publicRoot).not.toContain('@/sync/');
    expect(publicRoot).toContain('<PwaInstallPrompt />');
    expect(appRoot).toContain('<PwaInstallPrompt />');
    expect(vite).toContain('injectRegister: false');
    expect(vite).toContain('skipWaiting: true');
    expect(vite).toContain('clientsClaim: true');
    expect(vite).toContain("globPatterns: ['index.html', 'manifest.webmanifest']");
    expect(main).not.toContain('virtual:pwa-register');
    expect(main).toContain("navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js')");
    expect(main).toContain("window.addEventListener('pagehide', flushSignedIn)");
    expect(vite).toContain("handler: 'CacheFirst'");
    expect(vite).not.toContain("orientation: 'portrait'");
  });

  it('keeps the public IM adapter example fail-closed and environment-neutral', () => {
    const channels = readFileSync(new URL('../../../../../docs/channels.md', import.meta.url), 'utf8');
    const spec = readFileSync(new URL('../../../../../specs/2026-08-tanka-channel.md', import.meta.url), 'utf8');
    expect(channels).toContain('allowed_sender(msg.sender)');
    expect(channels).toContain('allowed_chat(msg.chat)');
    expect(channels).toContain('allowed_workdir(msg.chat)');
    expect(channels).toContain('routing key, not authentication');
    expect(spec).toContain('Fail closed unless both sender and chat are allowlisted');
    expect(spec).not.toMatch(/mac-office|hw-sg|happy\.mereith\.com\/session/);
  });
});

it('documents Teams setup and migration in both languages without claiming bare-terminal attachment', () => {
 const en = getPublicDocs('en').find(doc => doc.slug === 'agent-teams')!;
 const zh = getPublicDocs('zh-Hans').find(doc => doc.slug === 'agent-teams')!;
 expect(en.sections.length).toBe(zh.sections.length);
 expect(zh.sections.map(section => section.heading)).not.toEqual(en.sections.map(section => section.heading));
 const text=JSON.stringify(en);
 expect(text).toContain('one account and one execution machine');
 expect(text).toContain('does not connect an unmanaged terminal');
 expect(text).toContain('migration-preview');
 expect(text).toContain('cannot recall a message');
});

it('documents Automations in both languages as a gated, single-machine feature with fire as the only event entry', () => {
 const en = getPublicDocs('en').find(doc => doc.slug === 'automations')!;
 const zh = getPublicDocs('zh-Hans').find(doc => doc.slug === 'automations')!;
 expect(en.sections.length).toBe(zh.sections.length);
 expect(zh.sections.map(section => section.heading)).not.toEqual(en.sections.map(section => section.heading));
 const text = JSON.stringify(en);
 expect(text).toContain('VH_AUTOMATIONS_ENABLED');
 expect(text).toContain('no automatic cross-machine routing');
 expect(text).toContain('very-happy auto fire');
 expect(text).toContain('there is no inbound webhook');
 expect(text).toContain('Needs my decision');
 expect(JSON.stringify(zh)).toContain('需要我决策');
 expect(getPublicDocs('en').find(doc => doc.slug === 'integrations')!.sections[0].blocks.some(block => block.type === 'link' && block.href === '/docs/automations')).toBe(true);
});

it('documents automation prechecks, skip reasons, ×N folding and old-CLI compatibility in both languages (B-560)', () => {
 const en = getPublicDocs('en').find(doc => doc.slug === 'automations')!;
 const zh = getPublicDocs('zh-Hans').find(doc => doc.slug === 'automations')!;
 const enIndex = en.sections.findIndex(section => section.heading === 'Precheck: only run when there is something to do');
 expect(enIndex).toBeGreaterThan(0);
 expect(zh.sections[enIndex].heading).toBe('前置检查：有事可做才运行');
 const enText = JSON.stringify(en.sections[enIndex]);
 const zhText = JSON.stringify(zh.sections[enIndex]);
 // the CLI flags the docs teach must exist in the CLI parser
 const auto = readFileSync(new URL('../../../../happy-cli/src/commands/auto.ts', import.meta.url), 'utf8');
 for (const flag of ['--precheck-shell', '--precheck-argv', '--precheck-cwd', '--precheck-timeout', '--precheck-output', '--no-precheck']) {
  expect(enText).toContain(flag);
  expect(auto).toContain(`'${flag}'`);
 }
 // limits match the wire constants
 expect(enText).toContain('Timeout: default 60s, at most 10m;');
 expect(enText).toContain('4,000 characters');
 // every skip-reason wording the web shows is named in both languages
 const enUi = readFileSync(new URL('../../text/_default.ts', import.meta.url), 'utf8');
 const zhUi = readFileSync(new URL('../../text/translations/zh-Hans.ts', import.meta.url), 'utf8');
 for (const key of ['skipPrecheckFailed', 'skipPrecheckTimeout', 'skipPrecheckError', 'skipPrecheckUnsupportedCli', 'skipPreviousRunActive']) {
  const enLabel = new RegExp(`\\b${key}: '([^']+)'`).exec(enUi)![1];
  const zhLabel = new RegExp(`\\b${key}: '([^']+)'`).exec(zhUi)![1];
  expect(enText).toContain(enLabel);
  expect(zhText).toContain(zhLabel);
 }
 // folding: only scheduled skips fold; fire/manual keep their own row
 expect(enText).toContain('Consecutive scheduled skips for the same reason fold into one row marked ×N');
 expect(enText).toContain('Fired and manual runs always keep their own row');
 expect(zhText).toContain('×N');
 // compatibility: old CLI never runs the action; new CLI refuses on an old server
 expect(enText).toContain('never runs the action of an automation that has one');
 expect(enText).toContain('upgrade very-happy-cli on that machine');
 expect(enText).toContain('refuses to create or edit a precheck');
 expect(zhText).toContain('绝不会在它上面执行动作');
 expect(zhText).toContain('拒绝创建或编辑前置检查');
 // the code block stays untranslated and identical
 expect(zh.sections[enIndex].blocks[1]).toEqual(en.sections[enIndex].blocks[1]);
});

it('documents the 2026-10-21 batch (projects, drafts, @ mentions, session search, pi) in both languages', () => {
 const en = getPublicDocs('en').find(doc => doc.slug === 'projects')!;
 const zh = getPublicDocs('zh-Hans').find(doc => doc.slug === 'projects')!;
 expect(en.sections.length).toBe(zh.sections.length);
 const text = JSON.stringify(en);
 // the CLI flags the docs teach must exist in the CLI parser
 const spawn = readFileSync(new URL('../../../../happy-cli/src/commands/spawn.ts', import.meta.url), 'utf8');
 for (const flag of ['--project', '--no-project']) {
  expect(text).toContain(flag);
  expect(spawn).toContain(`'${flag}'`);
 }
 const sessions = JSON.stringify(getPublicDoc('sessions'));
 for (const heading of ['Fork a session', 'Editable drafts', 'Mention files with @', 'Search every session']) expect(sessions).toContain(heading);
 expect(sessions).not.toContain('grouped by workspace');
 // B-650: the sidebar search button opens session search, not the command palette
 expect(JSON.stringify(getPublicDoc('keyboard'))).not.toContain('tap the sidebar search button to open the same command palette');
 expect(JSON.stringify(getPublicDoc('architecture'))).toContain('pi runs through the managed pi-acp runner');
});

it('explains how projects, teams and sessions fit together in both languages (B-914)', () => {
 const en = getPublicDocs('en').find(doc => doc.slug === 'projects-teams-sessions')!;
 const zh = getPublicDocs('zh-Hans').find(doc => doc.slug === 'projects-teams-sessions')!;
 expect(zh.label).toBe('项目、团队和会话怎么组织');
 expect(en.sections.length).toBe(zh.sections.length);
 en.sections.forEach((section, i) => {
  expect(zh.sections[i].heading).not.toBe(section.heading);
  expect(zh.sections[i].blocks.map(block => block.type)).toEqual(section.blocks.map(block => block.type));
  section.blocks.forEach((block, j) => { if (block.type === 'list') expect((zh.sections[i].blocks[j] as { items: string[] }).items.length).toBe(block.items.length); });
 });
 // it sits right before the session guide and links to the detailed guides
 const slugs = PUBLIC_DOCS.map(doc => doc.slug);
 expect(slugs.indexOf('projects-teams-sessions')).toBe(slugs.indexOf('sessions') - 1);
 const links = en.sections.flatMap(section => section.blocks).filter(block => block.type === 'link').map(block => (block as { href: string }).href);
 for (const href of links) expect(getPublicDoc(href.replace('/docs/', ''))).toBeDefined();
 // a new team gets a same-name project by default; a project never touches the repository
 const text = JSON.stringify(en);
 expect(text).toContain('New team creates a project with the team’s name');
 expect(text).toContain('does not touch your files, branches or Git history');
 expect(JSON.stringify(zh)).toContain('新建团队会新建一个同名项目');
});

it('documents plugins in both languages with real commands, switches and cross-links (B-974i)', () => {
 const en = getPublicDocs('en').find(doc => doc.slug === 'plugins')!;
 const zh = getPublicDocs('zh-Hans').find(doc => doc.slug === 'plugins')!;
 expect(zh.label).toBe('插件');
 // translations are index-aligned: every page that gained a plugin block keeps its block types
 for (const slug of ['plugins', 'integrations', 'self-hosting', 'configuration', 'security']) {
  const a = getPublicDocs('en').find(doc => doc.slug === slug)!;
  const b = getPublicDocs('zh-Hans').find(doc => doc.slug === slug)!;
  expect(b.sections.length).toBe(a.sections.length);
  a.sections.forEach((section, i) => section.blocks.forEach((block, j) => {
   const other = b.sections[i].blocks[j];
   expect(other.type).toBe(block.type);
   if (block.type === 'list') expect((other as typeof block).items.length).toBe(block.items.length);
   if (slug === 'plugins' && block.type !== 'code') expect(other).not.toEqual(block);
   if (block.type === 'link' && block.href === '/docs/plugins') expect((other as typeof block).label).toMatch(/插件/);
  }));
  if (slug !== 'plugins') expect(a.sections.flatMap(section => section.blocks).some(block => block.type === 'link' && block.href === '/docs/plugins'), slug).toBe(true);
 }
 const text = JSON.stringify(en);
 const cli = readFileSync(new URL('../../../../happy-cli/src/commands/plugin.ts', import.meta.url), 'utf8');
 const commands = [...new Set([...text.matchAll(/very-happy plugin ([a-z]+)/g)].map(match => match[1]))];
 expect(commands).toEqual(expect.arrayContaining(['add', 'disable', 'enable', 'remove']));
 for (const command of commands) expect(cli).toContain(`case '${command}'`);
 const server = readFileSync(new URL('../../../../happy-server/sources/app/plugins/pluginConfig.ts', import.meta.url), 'utf8');
 const board = readFileSync(new URL('../../../../happy-server/sources/app/attention/rules.ts', import.meta.url), 'utf8');
 const switches = [...new Set(text.match(/VH_[A-Z_]+[A-Z]/g) ?? [])];
 expect(switches).toEqual(expect.arrayContaining(['VH_PLUGINS_ENABLED', 'VH_PLUGIN_HOST', 'VH_OWNER_BOARD_ENABLED']));
 for (const name of switches) expect(server + board).toContain(`env.${name}`);
 expect(text).toContain('If Settings has no Plugins entry, they are not on for your account yet');
 expect(JSON.stringify(zh)).toContain('逐步开放中；设置里没有「插件」就是还没对你的账号打开');
 for (const path of ['docs/plugins.md', 'docs/plugin-api-v1.md', 'examples/plugins/hello-board/server.mjs']) expect(readFileSync(new URL(`../../../../../${path}`, import.meta.url), 'utf8').length).toBeGreaterThan(0);
});
