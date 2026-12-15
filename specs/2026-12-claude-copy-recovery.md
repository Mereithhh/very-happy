# B-1077 — Recover a Claude fork after a lost copy reply

Status: Final

## Facts
- `claudeSessionFork.ts` decodes the whole file, splits and joins it, and parses the retained history even after finding a prompt. Appends can overlap the read.
- `forkFlow.ts` can reconcile a lost spawn acknowledgement by native ID, but loses the ID if the preceding copy reply is lost. `RpcHandlerManager.handleRequest` returns daemon exceptions as encrypted {error}, including startup timeouts.
- A copy deadline is 90s on both routes (`rpcDeadline.ts`). Regional relay errors can return Machine unavailable. Resending a copy or launch is unsafe.

## Contract and verification
New Web adds a random forkRequestId to Claude whole, completed and before-message copies. New CLI remembers a bounded, temporary result for that request on the same authenticated machine. A slow copy returns pending. After pending or an ambiguous network failure only read the result via claude-fork-result, never resend a mutation. Only a matching receipt can resume that copy. Missing or expired receipts fail closed. No tokens, prompts or results in logs or persistent storage. A read-only list may retry a transient transport failure once.
Old clients omit the field and receive the original blocking response. Old daemons ignore the field and do not support lookup. Server and relay forward the encrypted calls unchanged. Web may ship first. Roll back Web independently.
Snapshot a fixed byte range, preserve complete records and only publish a complete copy by rename. Retry transient filesystem timeouts before publication only. The original 60s registration in `api.ts` can outlive the 25s daemon deadline (15s under tmux) in `daemon/run.ts`. For daemon Claude forks, bound a stalled POST to 4s, then allow one more 7s request with the same encrypted payload and tag. Retain the session key across outer startup attempts. Only reconcile lost transport replies. A row created before the startup webhook does not prove a stopped wrapper is usable. Distinguish daemon startup failures from copy failures. Test torn tails, a large live transcript, delayed and lost replies, missing/mismatched results, and a single launch with exact lineage.
