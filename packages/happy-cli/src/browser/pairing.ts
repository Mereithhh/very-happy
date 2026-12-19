import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrowserFamilySchema, type BrowserFamily } from '@slopus/happy-wire';

export type PairIdentity = { id: string; browser: BrowserFamily; key: KeyObject };
export type PairHandshake = { mode: 'pair' | 'open'; identity: PairIdentity; revoked?: () => void };
export function createIdentity(id: string, browser: BrowserFamily): PairIdentity {
    return { id, browser, key: generateKeyPairSync('ed25519').privateKey };
}
export function publicId(identity: PairIdentity) {
    return createPublicKey(identity.key).export({ type: 'spki', format: 'der' }).toString('base64');
}
// The extension challenges the desktop with a fresh nonce. Sign only this
// launch, including its single-use local URL. No private key in a URL or RPC.
export function signLaunch(proof: PairHandshake, relay: string, code: string, nonce: string) {
    if (!/^[a-f0-9]{64}$/.test(nonce)) throw Error('Invalid challenge');
    const message = JSON.stringify(['very-happy-browser-v1', proof.mode, relay, code, nonce]);
    return sign(null, Buffer.from(message), proof.identity.key).toString('base64');
}

/** One per relay and machine. Never included in the synchronized account settings. */
export class BrowserPairStore {
    private readonly path: string;
    constructor(home: string, server: string, machine: string) {
        const scope = createHash('sha256').update(JSON.stringify([server, machine])).digest('hex');
        this.path = join(home, 'browser-pair-' + scope + '.json');
    }
    load(): PairIdentity | undefined {
        try {
            const data = JSON.parse(readFileSync(this.path, 'utf8'));
            if (typeof data.id !== 'string' || !/^[a-f0-9]{32}$/.test(data.id) || typeof data.key !== 'string') return;
            const key = createPrivateKey(data.key);
            if (key.asymmetricKeyType !== 'ed25519') return;
            return { id: data.id, browser: BrowserFamilySchema.parse(data.browser), key };
        } catch { return undefined; }
    }
    save({ id, browser, key }: PairIdentity) {
        const tmp = this.path + '.' + id + '.tmp';
        writeFileSync(tmp, JSON.stringify({ id, browser, key: key.export({ type: 'pkcs8', format: 'pem' }) }), { mode: 0o600, flag: 'wx' });
        try {
            chmodSync(tmp, 0o600);
            renameSync(tmp, this.path);
        } finally { rmSync(tmp, { force: true }); }
    }
    forget() { rmSync(this.path, { force: true }); }
}
