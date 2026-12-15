import { StringDecoder } from 'node:string_decoder'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { decodeBase64, decryptWithDataKey, encodeBase64, encryptWithDataKey, libsodiumEncryptForPublicKey } from '@/api/encryption'
import type { WebTerminalManager } from './webTerminal'

// Outside the grammar of real terminal IDs. A lease never replaces a Web subscriber.
export const CLI_ALIAS = 'cli.'
export const CLI_TERMINAL_METHOD = 'terminal.cli'
const alias = z.string().regex(/^cli\.[a-f0-9]{32}$/)
const dimension = z.number().int().min(2).max(1000)
const request = z.discriminatedUnion('op', [
    z.object({ op: z.literal('list') }).strict(),
    z.object({ op: z.literal('ping'), alias }).strict(),
    z.object({
        op: z.literal('attach'), alias, terminalId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
        publicKey: z.string().regex(/^[a-zA-Z0-9+/]{43}=$/), cols: dimension, rows: dimension,
    }).strict(),
])

type Manager = Pick<WebTerminalManager, 'buildTerminalList' | 'open' | 'unsubscribe' | 'hasSubscribers' | 'write' | 'resize'>
type Lease = { id: string; key: Uint8Array; timer: NodeJS.Timeout; inputSeq: number; subscribed: boolean; decoder: StringDecoder }
type Event = 'terminal-output' | 'terminal-exit'
type Frame = { terminalId: string; data?: string; enc?: boolean; seq?: number; exitCode?: number }

export function sealFrame(key: Uint8Array, value: unknown) {
    return encodeBase64(encryptWithDataKey(value, key))
}

export function openFrame(key: Uint8Array, data: string) {
    return decryptWithDataKey(decodeBase64(data), key)
}

/** Account-scoped RPC only. No access to machine keys, session creation or grant resolution. */
export class CliTerminalLeases {
    private readonly leases = new Map<string, Lease>()
    constructor(
        private readonly manager: Manager,
        private readonly protectStream: (id: string) => void,
        private readonly disconnected: (alias: string) => void,
    ) {}

    async handle(raw: unknown) {
        if (process.env.VH_DISABLE_TERMINAL_ATTACH === '1') throw new Error('CLI terminal attach disabled')
        const parsed = request.safeParse(raw)
        if (!parsed.success) throw new Error('Invalid terminal request')
        const req = parsed.data
        if (req.op === 'list') {
            return { terminals: this.manager.buildTerminalList().map(({ id, title, cwd }) => ({ id, title, cwd })) }
        }
        const name = req.alias
        if (req.op === 'ping') {
            const lease = this.leases.get(name)
            if (!lease) throw new Error('Terminal detached')
            lease.timer.refresh()
            return { alive: true }
        }
        if (this.leases.size >= 16 || this.leases.has(name)) throw new Error('Terminal connection limit')
        if (!this.manager.buildTerminalList().some(t => t.id === req.terminalId)) throw new Error('terminal-gone')
        const key = randomBytes(32)
        const wrapped = encodeBase64(libsodiumEncryptForPublicKey(key, decodeBase64(req.publicKey)))
        const timer = setTimeout(() => this.close(name), 60_000).unref()
        const lease = { id: req.terminalId, key, timer, inputSeq: 0, subscribed: false, decoder: new StringDecoder() }
        this.leases.set(name, lease)
        try {
            // A cold tmux attach has no previous Web encryption negotiation.
            // Protect the original channel too, without changing an active legacy viewer.
            if (!this.manager.hasSubscribers(req.terminalId)) this.protectStream(req.terminalId)
            const state = await this.manager.open({
                terminalId: req.terminalId, cols: req.cols, rows: req.rows, attachOnly: true, streamMode: 'lines',
            }, () => { lease.subscribed = true })
            if (state.mode !== 'snapshot' || this.leases.get(name)?.key !== key) throw new Error('Terminal detached')
            return { wrapped, snapshot: sealFrame(key, { seq: state.seq, data: state.data }) }
        } catch (error) {
            if (this.leases.get(name) === lease) this.close(name)
            throw error
        }
    }

    forward(event: Event, frame: Frame, send: (out: Frame) => void) {
        for (const [name, lease] of this.leases) {
            if (lease.id !== frame.terminalId) continue
            if (event === 'terminal-exit') {
                this.close(name, false)
                send({ terminalId: name, exitCode: frame.exitCode })
            } else {
                const data = sealFrame(lease.key, { seq: frame.seq, data: frame.data })
                send({ terminalId: name, seq: frame.seq, data, enc: true })
            }
        }
    }

    input(name: string, data: unknown) {
        const lease = this.leases.get(name)
        if (!lease || typeof data !== 'string') return
        const input = openFrame(lease.key, data)
        if (!input || !Number.isSafeInteger(input.inputSeq) || input.inputSeq <= lease.inputSeq || typeof input.bytes !== 'string') return
        if (input.inputSeq !== lease.inputSeq + 1) {
            this.close(name)
            this.disconnected(name)
            return
        }
        lease.inputSeq++
        const text = lease.decoder.write(Buffer.from(input.bytes, 'base64'))
        if (text) this.manager.write(lease.id, Buffer.from(text).toString('base64'))
    }

    resize(name: string, cols: number, rows: number) {
        const lease = this.leases.get(name)
        if (lease && dimension.safeParse(cols).success && dimension.safeParse(rows).success) {
            this.manager.resize(lease.id, cols, rows)
        }
    }

    close(name: string, unsubscribe = true) {
        const lease = this.leases.get(name)
        if (!lease) return
        clearTimeout(lease.timer)
        this.leases.delete(name)
        if (unsubscribe && lease.subscribed) this.manager.unsubscribe(lease.id)
    }

    // Eviction and explicit close dispose the transport without emitting a
    // PTY exit. A later restore of this ID must never inherit an old keyboard.
    detached(id: string) {
        for (const [name, lease] of this.leases) {
            if (lease.id !== id) continue
            this.close(name, false)
            this.disconnected(name)
        }
    }

    disconnect() {
        for (const name of this.leases.keys()) this.close(name)
    }
}
