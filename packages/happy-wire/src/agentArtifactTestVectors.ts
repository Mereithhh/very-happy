// B-994 shared Artifacts v2 crypto vectors. TEST-ONLY material: the key and
// nonces are a fixed byte pattern (`testPattern`), not secrets. The expected
// outputs were generated once with node:crypto (AES-256-GCM) and tweetnacl
// (box). The wire test re-derives the AES bundles; the server, CLI and Web
// tests must decrypt the same bundles and open `wrapped` with the recipient
// pattern using their own crypto (spec 接口契约 / 加密).

/** Bytes `(start + i * 7) & 0xff`, i = 0..length-1. */
export function agentArtifactTestPattern(length: number, start: number): Uint8Array {
    return Uint8Array.from({ length }, (_, i) => (start + i * 7) & 0xff);
}

export const AGENT_ARTIFACT_TEST_VECTORS = {
    /** Artifact DEK = pattern(32, 1). */
    dek: { length: 32, start: 1 },
    /** Recipient (account content) box secret = pattern(32, 101); its public half: */
    recipient: { length: 32, start: 101, publicHex: '15b60993864de96e8a012b00d4ae5b281f917e5d0e76f6a4d8ab8ed3f831a81a' },
    /** Ephemeral box secret = pattern(32, 201); nonce = pattern(24, 31). */
    ephemeral: { length: 32, start: 201 },
    wrapNonce: { length: 24, start: 31 },
    /** `0x00 || ephemeralPublic || nonce || box(dek)`, base64. */
    wrapped: 'AJV62nyY0vJRQXQfbMYxSPWrWmA7tnk5jHohR6j4YF9QHyYtNDtCSVBXXmVsc3qBiI+WnaSrsrnAiN3uguhpNf4wfaIkZFGcoRw3wIS/FSBitA9K/93FYvJU5fwWSGeGAaK6rqzHsHhM',
    header: {"v": 1, "title": "Weekly board", "source": {"agent": "claude"}},
    headerNonce: { length: 12, start: 51 },
    headerBundle: 'ADM6QUhPVl1ka3J5gGASqol0drJmKJ2QgrJue2RZ63wd4rd0YDeig/seEZ+YDL+dFgIGRJL4XP/pCtadVSz55d2Oy3RjshmDFG8YpKIVk/fGALxw4GZz',
    body: {"v": 1, "kind": "html", "encoding": "utf8", "content": "<!doctype html><title>t</title><h1>你好 board</h1>"},
    bodyNonce: { length: 12, start: 71 },
    bodyBundle: 'AEdOVVxjanF4f4aNlFdpg1KcOW+BLfCgiNugGSJ0mJdBKVWrhI6teITwyZQeQxVYpi6XTsy0UNVNrQA25kh/P6XSrqRWCkaK0pdU9Ki9HOZZ7srDtvcDHcxkdN2/q10AdU3Qi9Z3Px+C9UjSUSImlEjwSGjLJQQ6a3t1ycGFg1DTctDhxg==',
} as const;
