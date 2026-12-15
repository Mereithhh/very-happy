import { afterEach, describe, expect, it, vi } from 'vitest'
import nacl from 'tweetnacl'
import { decodeBase64, encodeBase64 } from '@/api/encryption'
import { decryptWithEphemeralKey } from '@/ui/auth'
import { parseTerminalTarget, readTerminalFrame } from '@/commands/terminal'
import { CliTerminalLeases, sealFrame } from './cliAttach'

function setup() {
    const pair = nacl.box.keyPair()
    const manager = {
        buildTerminalList: () => [{ id: 'abc', cwd: '/tmp', agentKind: 'claude' as const }],
        open: vi.fn(async (_opts: unknown, subscribed?: () => void) => {
            subscribed?.()
            return { terminalId: 'abc', mode: 'snapshot' as const, seq: 4, data: 'YQ==' }
        }),
        unsubscribe: vi.fn(), hasSubscribers: vi.fn(() => false), write: vi.fn(), resize: vi.fn(),
    }
    const protect = vi.fn(), ended = vi.fn()
    const leases = new CliTerminalLeases(manager, protect, ended)
    const req = { op: 'attach', alias: 'cli.' + 'f'.repeat(32), terminalId: 'abc', publicKey: encodeBase64(pair.publicKey), cols: 80, rows: 24 }
    const connect = async () => {
        const result = await leases.handle(req)
        if (!result.wrapped || !result.snapshot) throw new Error('Expected attach')
        const key = decryptWithEphemeralKey(decodeBase64(result.wrapped), pair.secretKey)!
        return { key, snapshot: result.snapshot }
    }
    return { manager, leases, req, connect, protect, ended }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

describe('account terminal lease', () => {
    it('requires an exact target, never forwards startup, share or creation options', async () => {
        const { manager, leases, req } = setup()
        expect(parseTerminalTarget('m-1/abc')).toEqual({ machineId: 'm-1', terminalId: 'abc' })
        for (const bad of ['m:1/abc', 'm/../t', 'm/a;true', '/abc']) expect(() => parseTerminalTarget(bad)).toThrow()
        for (const override of [{ terminalId: 'gone' }, { terminalId: '' }, { alias: 'abc' }, { shareGrantId: 'id' }, { startupCommand: 'x' }, { cols: 99999 }]) {
            await expect(leases.handle({ ...req, ...override })).rejects.toThrow()
        }
        vi.stubEnv('VH_DISABLE_TERMINAL_ATTACH', '1')
        await expect(leases.handle(req)).rejects.toThrow('disabled')
        await expect(leases.handle({ op: 'list' })).rejects.toThrow('disabled')
        expect(manager.open).not.toHaveBeenCalled()
    })

    it('scopes the snapshot, deduplicates early output, detects gaps and protects input', async () => {
        const { manager, leases, req, connect } = setup()
        const { key, snapshot } = await connect()
        expect(manager.open).toHaveBeenCalledWith({ terminalId: 'abc', cols: 80, rows: 24, attachOnly: true, streamMode: 'lines' }, expect.any(Function))
        expect(readTerminalFrame(key, snapshot)?.bytes.toString()).toBe('a')
        expect(readTerminalFrame(key, snapshot, 4)).toBeNull()
        const send = vi.fn()
        leases.forward('terminal-output', { terminalId: 'other', data: 'Yg==', seq: 5 }, send)
        expect(send).not.toHaveBeenCalled()
        leases.forward('terminal-output', { terminalId: 'abc', data: 'Yg==', seq: 5 }, send)
        const frame = send.mock.calls[0][0]
        expect(frame).toMatchObject({ terminalId: req.alias, enc: true })
        expect(readTerminalFrame(key, frame.data, 4)?.bytes.toString()).toBe('b')
        expect(() => readTerminalFrame(key, frame.data, 2)).toThrow('Missed')
        expect(() => readTerminalFrame(new Uint8Array(32), frame.data)).toThrow()
        const input = sealFrame(key, { inputSeq: 1, bytes: 'Yg==' })
        for (const data of [frame.data, 'Yg==', input, input]) leases.input(req.alias, data)
        expect(manager.write).toHaveBeenCalledExactlyOnceWith('abc', 'Yg==')
        leases.resize(req.alias, 97, 33)
        expect(manager.resize).toHaveBeenCalledWith('abc', 97, 33)
        leases.close(req.alias)
        leases.close(req.alias)
        expect(manager.unsubscribe).toHaveBeenCalledExactlyOnceWith('abc')
    })

    it('protects a cold open and does not transfer the lease to a restored terminal', async () => {
        const { manager, leases, req, connect, protect, ended } = setup()
        const { key } = await connect()
        expect(protect).toHaveBeenCalledWith('abc')
        const text = Buffer.from('中')
        const send = (inputSeq: number, bytes: Buffer) => leases.input(req.alias, sealFrame(key, { inputSeq, bytes: bytes.toString('base64') }))
        send(1, text.subarray(0, 2))
        send(2, text.subarray(2))
        expect(manager.write).toHaveBeenCalledExactlyOnceWith('abc', text.toString('base64'))
        leases.detached('abc')
        expect(ended).toHaveBeenCalledWith(req.alias)
        send(3, text)
        expect(manager.write).toHaveBeenCalledOnce()
        await expect(leases.handle({ op: 'ping', alias: req.alias })).rejects.toThrow()
        manager.hasSubscribers.mockReturnValue(true)
        await connect()
        expect(protect).toHaveBeenCalledOnce()
        send(4, text)
        expect(manager.write).toHaveBeenCalledOnce()
        leases.disconnect()
        expect(manager.unsubscribe).toHaveBeenCalledOnce()
    })

    it('releases only an acquired subscription when capture fails, even across disconnect', async () => {
        const { manager, leases, connect } = setup()
        manager.open.mockRejectedValueOnce(new Error('gone'))
        await expect(connect()).rejects.toThrow('gone')
        expect(manager.unsubscribe).not.toHaveBeenCalled()
        for (const disconnect of [false, true]) {
            manager.open.mockImplementationOnce(async (_, acquired) => {
                acquired?.()
                if (disconnect) leases.disconnect()
                throw new Error('capture timeout')
            })
            await expect(connect()).rejects.toThrow('capture timeout')
            expect(manager.unsubscribe).toHaveBeenCalledExactlyOnceWith('abc')
            manager.unsubscribe.mockClear()
        }
    })

    it('expires only the stale lease, never kills or detaches another subscriber', async () => {
        vi.useFakeTimers()
        const { manager, leases, req, connect } = setup()
        await connect()
        await expect(connect()).rejects.toThrow()
        vi.advanceTimersByTime(40_000)
        await leases.handle({ op: 'ping', alias: req.alias })
        vi.advanceTimersByTime(40_000)
        expect(manager.unsubscribe).not.toHaveBeenCalled()
        vi.advanceTimersByTime(21_000)
        expect(manager.unsubscribe).toHaveBeenCalledOnce()
        await expect(leases.handle({ op: 'ping', alias: req.alias })).rejects.toThrow()
        await connect()
        leases.forward('terminal-exit', { terminalId: 'abc', exitCode: 0 }, vi.fn())
        vi.advanceTimersByTime(61_000)
        expect(manager.unsubscribe).toHaveBeenCalledOnce()
    })
})
