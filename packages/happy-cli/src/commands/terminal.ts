import { randomBytes } from 'node:crypto'
import nacl from 'tweetnacl'
import { decodeBase64, encodeBase64 } from '@/api/encryption'
import { openUserScopedSocket } from '@/api/userSocket'
import { readCredentialsForConfiguredRelay } from '@/persistence'
import { listAccountMachines } from '@/sessions/remoteSessionClient'
import { CLI_ALIAS, CLI_TERMINAL_METHOD, openFrame, sealFrame } from '@/terminal/cliAttach'
import { decryptWithEphemeralKey } from '@/ui/auth'

const HELP = `very-happy terminal list
very-happy terminal attach MACHINE/TERMINAL

Copy the attach command from the Web terminal toolbar or use a target from list.
Sign in to the same account on both machines (CLI 0.2.273 or newer).
Both views control the same shell and share its size. Ctrl+] detaches without
ending the process. Ctrl+C goes to the remote shell. Re-run attach to reconnect.`

type Client = Awaited<ReturnType<typeof openUserScopedSocket>>
type Frame = { machineId: string; terminalId: string; data: string; seq: number; enc: boolean; exitCode?: number }

export function parseTerminalTarget(target: string) {
    const match = /^([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,64})$/.exec(target)
    if (!match) throw new Error(HELP)
    return { machineId: match[1], terminalId: match[2] }
}

async function rpc(client: Client, machineId: string, params: object) {
    const ack = await client.rpcCall({ method: machineId + ':' + CLI_TERMINAL_METHOD, params: JSON.stringify(params) }, 18_000)
        .catch(() => { throw new Error('Terminal timed out. Check connectivity and the remote daemon version (0.2.273+).') })
    if (!ack?.ok || !ack.result) throw new Error('Terminal unavailable. Check connectivity and upgrade the remote daemon to 0.2.273 or newer.')
    const result = JSON.parse(ack.result)
    if (result?.error) throw new Error(result.error)
    return result
}

const clean = (value: string) => value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')

async function list(client: Client, machines: string[]) {
    if (!machines.length) throw new Error('No machines online. Start very-happy daemon on the remote machine.')
    let count = 0
    let reached = 0
    const queue = [...machines]
    const worker = async () => {
        while (queue.length) {
            const id = queue.shift()!
            try {
                const { terminals } = await rpc(client, id, { op: 'list' })
                for (const t of terminals) {
                    const target = id + '/' + t.id
                    parseTerminalTarget(target)
                    console.log(target + '\t' + clean(t.title || t.cwd || ''))
                    count++
                }
                reached++
            } catch (err) {
                console.error(clean(id + ': ' + (err as Error).message))
            }
        }
    }
    await Promise.all(Array.from({ length: 4 }, worker))
    if (!reached) throw new Error('Could not list Web terminals.')
    if (!count) console.log('No terminals found on responding machines. Open one in Very Happy first.')
}

export function readTerminalFrame(key: Uint8Array, data: string, previous?: number) {
    const frame = openFrame(key, data)
    if (!frame || !Number.isSafeInteger(frame.seq) || frame.seq < 0 || typeof frame.data !== 'string') {
        throw new Error('Invalid terminal stream')
    }
    if (previous !== undefined) {
        if (frame.seq <= previous) return null
        if (frame.seq !== previous + 1) throw new Error('Missed terminal output. Run attach again to refresh.')
    }
    return { seq: frame.seq as number, bytes: Buffer.from(frame.data, 'base64') }
}

async function attach(client: Client, machineId: string, terminalId: string) {
    const { stdin, stdout } = process
    if (!stdin.isTTY || !stdout.isTTY) throw new Error('Attach requires an interactive terminal.')
    const { socket } = client
    const pair = nacl.box.keyPair()
    const alias = CLI_ALIAS + randomBytes(16).toString('hex')
    const target = { machineId, terminalId: alias }
    const matches = (f: Frame) => f?.terminalId === alias && f.machineId === machineId
    const size = () => ({ cols: stdout.columns || 80, rows: stdout.rows || 24 })
    const early: Frame[] = []
    let queued = 0
    let key: Uint8Array | undefined
    let last: number | undefined
    let inputSeq = 0
    let raw = false
    let stopped = false
    let failure: Error | undefined
    let finish!: () => void
    const done = new Promise<void>(resolve => { finish = resolve })
    const stop = (err?: Error) => {
        if (stopped) return
        stopped = true
        failure = err
        finish()
    }
    const detach = () => stop()
    const lost = () => stop(new Error('Connection lost. Run attach again to reconnect.'))
    const write = (data: string) => {
        const frame = readTerminalFrame(key!, data, last)
        if (frame) {
            last = frame.seq
            if (stdout.writableLength > 4 * 1024 * 1024) throw new Error('Local terminal is too slow. Reattach to refresh.')
            stdout.write(frame.bytes)
        }
    }
    const output = (f: Frame) => {
        if (stopped || !matches(f)) return
        if (!f.enc || typeof f.data !== 'string') return lost()
        if (!key) {
            queued += f.data.length
            if (queued > 4 * 1024 * 1024) return lost()
            early.push(f)
        } else {
            try { write(f.data) } catch (err) { stop(err as Error) }
        }
    }
    const exit = (f: Frame) => {
        if (!matches(f)) return
        if (f.exitCode === -1) return lost()
        if (f.exitCode) process.exitCode = f.exitCode
        stop()
    }
    const input = (chunk: Buffer) => {
        if (!socket.connected || !key || stopped) return
        const split = chunk.indexOf(0x1d)
        const bytes = split < 0 ? chunk : chunk.subarray(0, split)
        for (let i = 0; i < bytes.length; i += 8192) {
            const data = sealFrame(key, { inputSeq: ++inputSeq, bytes: bytes.subarray(i, i + 8192).toString('base64') })
            socket.emit('terminal-input', { ...target, data, enc: true })
        }
        if (split >= 0) stop()
    }
    const resize = () => socket.emit('terminal-resize', { ...target, ...size() })
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
    const wasRaw = !!stdin.isRaw
    let timer: NodeJS.Timeout | undefined
    socket.on('terminal-output', output).on('terminal-exit', exit).on('disconnect', lost)
    for (const sig of signals) process.on(sig, detach)
    try {
        const result = await rpc(client, machineId, { op: 'attach', terminalId, alias, publicKey: encodeBase64(pair.publicKey), ...size() })
        if (stopped) throw failure ?? new Error('Terminal detached during connection')
        const decoded = decryptWithEphemeralKey(decodeBase64(result.wrapped), pair.secretKey)
        if (!decoded || decoded.length !== 32) throw new Error('Invalid terminal key')
        key = decoded
        console.error('Attached. Ctrl+] detaches without stopping the remote shell.')
        stdin.setRawMode(true)
        raw = true
        stdout.write('\x1b[?1049h\x1b[2J\x1b[H')
        write(result.snapshot)
        for (const f of early) write(f.data)
        early.length = 0
        stdin.on('data', input).once('end', detach).once('error', lost)
        stdout.on('resize', resize)
        timer = setInterval(() => {
            void rpc(client, machineId, { op: 'ping', alias }).catch(lost)
        }, 20_000)
        await done
        if (failure) throw failure
    } finally {
        clearInterval(timer)
        for (const sig of signals) process.off(sig, detach)
        socket.off('terminal-output', output).off('terminal-exit', exit).off('disconnect', lost)
        stdout.off('resize', resize)
        stdin.off('data', input).off('end', detach).off('error', lost)
        if (raw) {
            stdin.pause()
            stdin.setRawMode(wasRaw)
            stdout.write('\x1b[0m\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1006l\x1b[?2004l\x1b[?25h\x1b[?1049l')
        }
        if (socket.connected) socket.emit('terminal-close', target)
    }
}

export async function handleTerminalCommand(args: string[]) {
    if (args.some(a => a === '--help' || a === '-h')) return console.log(HELP)
    const target = args[0] === 'attach' && args.length === 2 ? parseTerminalTarget(args[1]) : null
    if (!target && args.length && !(args.length === 1 && args[0] === 'list')) throw new Error(HELP)
    const creds = await readCredentialsForConfiguredRelay()
    if (!creds) throw new Error('Sign in with very-happy auth login first.')
    const machines = (await listAccountMachines()).filter(m => m.active).map(m => m.id)
    if (target && !machines.includes(target.machineId)) throw new Error('Machine not online under this account.')
    const client = await openUserScopedSocket(creds.token)
    try {
        if (target) await attach(client, target.machineId, target.terminalId)
        else await list(client, machines)
    } finally { client.close() }
}
