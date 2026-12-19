# New conversations and account models

> Status: Final · 2026-12-19 · B-1093

## User path and scope

Add a key on the target machine and start a conversation. A gateway additionally needs its address. Never infer the destination of a credential. Prefer the newest supported release within the chosen provider and model family. Preserve deliberate pins, permissions, and active or resumed work. Never change a shared gateway session behind another client's back.

## Existing behavior

| Evidence | Effect |
| --- | --- |
| `happy-wire/src/agentCodeDefaults.ts:88–109`, `modelLatest.ts:25` | Claude, Codex and Gemini have a latest tier. Antigravity hardcodes one model. |
| `happy-cli/src/agent/acp/runAcp.ts:623–629,889–901` | DeepSeek loads the account but omits the switch capability. |
| `happy-wire/src/agentProfiles.ts:242`, `happy-cli/src/agentProfiles/accountService.ts:237`, `happy-web-v2/src/components/accounts/MachineAccounts.tsx:186` | DSH cannot add or edit a model list. |
| `happy-cli/src/agent/acp/acpAgentConfig.ts:19`, `runAcp.ts:1285` | The ACP profile can start on a legacy model, and selectors require the exact advertised value. |
| `happy-cli/src/openclaw/OpenClawBackend.ts:105` | OpenClaw attaches to the gateway's shared main session. |

## Design

- A DSH API account reuses the existing optional models list and session binding. An empty list follows Flash. Explicit model choices win. Resolve gateway models against the account's own endpoint, compare numeric versions in the same tier, keep the rolling alias for official API calls and for gateways without discovery. Do not rank across tiers by list order.
- Use a private process overlay for the DSH ACP application and key reference. Never change the user's profile or put secrets in files, metadata or command arguments. Preserve the provider identity in grouped ACP options. Inspect the effective model after startup. Native machine logins keep their own credentials.
- Resolve new sessions using the live catalog whenever possible. Leave existing same-tier handling and configuration pins intact. Pi stays within its active provider and model family. Shared gateway defaults and external ACP adapters remain authoritative where the adapter lacks independent model selection.
- The account form uses the existing compact workspace, text on canvas, IBM Plex Sans and Mono for IDs only. Show the paste route and automatic model first. Keep file and environment options accessible. No nested panels, new palette, glow, native pickers or hidden touch-only actions.

## Compatibility and rollback

Server and Web first, then CLI. New Web offers DSH model editing only with the daemon's `dsh-models` feature. Session switching depends separately on the running wrapper. Older Web can still submit key-only accounts. Older daemons ignore the optional fields. The official root is stored explicitly for new accounts with no address, including when an address is cleared. Pre-existing records without a URL keep the daemon's inherited gateway. On older wrappers show the reported account even if switching is unavailable. No database migration. Roll back the Web image and CLI separately. Clearing DSH models restores automatic selection.

## Acceptance

Check key-only and gateway requests, grouped model IDs, explicit version, reset and resume, separate credentials, unsupported catalogs, old clients, new conversation defaults, and desktop and narrow touch account forms in both themes. Use a loopback model to check actual outgoing IDs without charging a user.
