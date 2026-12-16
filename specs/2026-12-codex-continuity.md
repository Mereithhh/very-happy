# B-1081 — Resume, sidebar views and Codex updates

## Contract
A restart must not start a second writer when stopping the old process
tree failed. Only retry an explicit -32600 active writer rejection for
the exact same Codex thread. Use bounded backoff inside one deadline. A
timeout has an ambiguous outcome and is never retried. Never fork or
resend a turn to work around contention. Preserve offline recovery.

Keep the compact conversation menu by default. A per-device preference
in that menu exposes project, tag, recent, status and archive buttons.
Both presentations share one selection path. Sorting and location actions
stay available. Check both themes, touch, keyboard and narrow layouts.

A daemon with a verified npm prefix can encounter a separately installed
codex binary. Preserve it. In this case use a private npm prefix beside
the CLI, validate the package and executable before atomically selecting
it for Very Happy. Do not change shell configuration, replace unrelated
binaries or use force. Future updates and probes use the selected path.
Manual install and opted-in automatic update use the same installer and
existing concurrency gates. Legacy clients keep their existing resolution.

An installed CLI waiting for handover must be distinguished from installing
to a different prefix. Keep busy checks and preflight on handover.
No relay, credential, or database changes. Deploy Web before CLI. To roll
back, restore the prior image and CLI. Reverting the view preference has
no effect on conversations.
