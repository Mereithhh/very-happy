import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import axios from 'axios'
import { encodeBase64, encrypt } from '@/api/encryption'
import { sessionWebUrl } from '@/commands/sessionMessage'
import { listDaemonSessions } from '@/daemon/controlClient'
import { readPersistedSessions } from '@/persistence'
import { readRemoteTranscript } from '@/sessions/remoteSessionClient'
import { handleSessionsCommand, parseSessionsArgs } from './sessions'

vi.mock('axios', () => ({ default: { get: vi.fn() } }))
vi.mock('@/daemon/controlClient', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/daemon/controlClient')>(), listDaemonSessions: vi.fn(),
}))
vi.mock('@/persistence', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/persistence')>(),
    readCredentialsForConfiguredRelay: async () => ({ token: 'test-token' }),
    readPersistedSessions: vi.fn(),
}))
vi.mock('@/sessions/remoteSessionClient', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sessions/remoteSessionClient')>(), readRemoteTranscript: vi.fn(),
}))
vi.mock('@/utils/exitAfterFlush', () => ({ exitAfterFlush: (code: number) => Promise.resolve(code) }))

const ID = 'test-session'
const KEY = new Uint8Array(32)
const PERSISTED = {
    encryptionKey: encodeBase64(KEY), encryptionVariant: 'legacy' as const, seq: 0,
    metadataVersion: 1, agentStateVersion: 1, savedAt: 100,
    metadata: { path: '/fixture', host: 'fixture-host', homeDir: '/', happyHomeDir: '/', happyLibDir: '/', happyToolsDir: '/' },
}
const TURN = { userSeq: null, ended: false, status: null, error: null, answer: '', lastSeq: 0 }

function user(seq: number, sentFrom?: string, localId?: string, text = `prompt ${seq}`) {
    return {
        seq, localId, createdAt: sentFrom === undefined ? undefined : 1000 + seq,
        content: {
            t: 'encrypted', c: encodeBase64(encrypt(KEY, 'legacy', {
                role: 'user', content: { type: 'text', text },
                ...(sentFrom !== undefined ? { meta: { sentFrom } } : {}),
            })),
        },
    }
}

function unreadable(seq: number) {
    return { seq, content: { t: 'encrypted', c: 'AAAA' } }
}

function agent(seq: number) {
    return { seq, content: { t: 'encrypted', c: encodeBase64(encrypt(KEY, 'legacy', { role: 'agent' })) } }
}

function page(messages: Array<ReturnType<typeof unreadable>>) {
    vi.mocked(axios.get).mockResolvedValueOnce({ data: { messages: [...messages].reverse() } })
}

let stdout: string[]

beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(readPersistedSessions).mockReturnValue({ [ID]: PERSISTED })
    vi.mocked(listDaemonSessions).mockResolvedValue([])
    stdout = []
    vi.spyOn(console, 'log').mockImplementation((line) => { stdout.push(String(line)) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => vi.restoreAllMocks())

describe('sessions read --users', () => {
    it.each(['0', '51', '1.5', 'invalid'])('rejects count %s', (count) => {
        expect(() => parseSessionsArgs(['read', ID, '--users', count])).toThrow('--users must be an integer from 1 to 50')
    })

    it.each([1, 50])('accepts count %d', (count) => {
        expect(parseSessionsArgs(['read', ID, '--users', String(count)]).users).toBe(count)
    })

    it('requires a count and is exclusive to the read action', () => {
        expect(() => parseSessionsArgs(['read', ID, '--users'])).toThrow('--users requires a value')
        expect(() => parseSessionsArgs(['list', '--users', '1'])).toThrow('--users only applies to')
    })

    it('keeps the default JSON byte-for-byte and makes no extra requests', async () => {
        page(Array.from({ length: 500 }, (_, i) => unreadable(i + 10)))
        expect(await handleSessionsCommand(['read', ID, '--json'])).toBe(0)
        expect(stdout).toEqual([JSON.stringify({
            summary: { id: ID, live: false, cwd: '/fixture', url: sessionWebUrl(ID), savedAt: 100 },
            messageCount: 20, transcript: '', turn: { ...TURN, lastSeq: 509 },
        })])
        expect(axios.get).toHaveBeenCalledTimes(1)
        expect(axios.get).toHaveBeenCalledWith(expect.stringContaining(`/v3/sessions/${ID}/messages`), expect.objectContaining({
            params: { before_seq: 2147483647, limit: 500 },
        }))
        expect(listDaemonSessions).toHaveBeenCalledTimes(1)
    })

    it('keeps chronological order, client provenance and nullable fields, skipping agent and unreadable bodies', async () => {
        const long = '😀'.repeat(2001)
        page([
            user(1, 'cli'), user(2, 'web', 'web-message'), agent(3), unreadable(4), user(5, 'mobile'),
            user(6, 'cli'), user(7, 'session-peer'), user(8, 'automation'),
            user(9, 'web', 'option-fake'), user(10, 'mobile', 'retry-fake'), user(11, undefined, undefined, long),
        ])
        expect(await handleSessionsCommand(['read', ID, '--limit', '1', '--users', '8', '--json', '--answer'])).toBe(0)
        const record = JSON.parse(stdout[0])
        expect(record.users).toEqual([
            { seq: 2, at: 1002, sentFrom: 'web', localId: 'web-message', ownerTyped: true, senderAuth: null, text: 'prompt 2' },
            { seq: 5, at: 1005, sentFrom: 'mobile', localId: null, ownerTyped: true, senderAuth: null, text: 'prompt 5' },
            { seq: 6, at: 1006, sentFrom: 'cli', localId: null, ownerTyped: false, senderAuth: null, text: 'prompt 6' },
            { seq: 7, at: 1007, sentFrom: 'session-peer', localId: null, ownerTyped: false, senderAuth: null, text: 'prompt 7' },
            { seq: 8, at: 1008, sentFrom: 'automation', localId: null, ownerTyped: false, senderAuth: null, text: 'prompt 8' },
            { seq: 9, at: 1009, sentFrom: 'web', localId: 'option-fake', ownerTyped: false, senderAuth: null, text: 'prompt 9' },
            { seq: 10, at: 1010, sentFrom: 'mobile', localId: 'retry-fake', ownerTyped: false, senderAuth: null, text: 'prompt 10' },
            { seq: 11, at: null, sentFrom: null, localId: null, ownerTyped: false, senderAuth: null, text: '😀'.repeat(2000), truncated: true },
        ])
        expect(axios.get).toHaveBeenCalledTimes(1)
    })

    it('does not page when the first full page already has enough user messages', async () => {
        page([...Array.from({ length: 499 }, (_, i) => unreadable(401 + i)), user(900, 'web')])
        expect(await handleSessionsCommand(['read', ID, '--users', '1', '--json'])).toBe(0)
        expect(JSON.parse(stdout[0]).users).toMatchObject([{ seq: 900, ownerTyped: true }])
        expect(axios.get).toHaveBeenCalledTimes(1)
    })

    it.each([2, 3])('uses before_seq and stops after finding a full result or scanning 1000 messages (n=%d)', async (count) => {
        page([...Array.from({ length: 499 }, (_, i) => unreadable(701 + i)), user(1200, 'cli')])
        page([user(201, 'web'), ...Array.from({ length: 499 }, (_, i) => unreadable(202 + i))])
        expect(await handleSessionsCommand(['read', ID, '--users', String(count), '--json'])).toBe(0)
        expect(JSON.parse(stdout[0]).users.map((entry: { seq: number }) => entry.seq)).toEqual([201, 1200])
        expect(vi.mocked(axios.get).mock.calls.map(([, config]) => config?.params)).toEqual([
            { limit: 500, before_seq: 2147483647 }, { limit: 500, before_seq: 701 },
        ])
    })

    it('appends a one-line text preview with an ISO timestamp', async () => {
        page([user(1, 'web', 'web-message', 'a\nb' + '😀'.repeat(90))])
        expect(await handleSessionsCommand(['read', ID, '--users', '1', '--answer'])).toBe(0)
        expect(stdout).toEqual([
            '--- Recent user messages ---',
            `#1 1970-01-01T00:00:01.001Z sentFrom="web" ownerTyped=true senderAuth=null ${JSON.stringify('a\nb' + '😀'.repeat(77))}`,
        ])
    })

    it('B-1009: carries the server-recorded senderAuth; unknown values read as null', async () => {
        const withAuth = (message: ReturnType<typeof user>, senderAuth: unknown) => ({ ...message, senderAuth })
        page([
            withAuth(user(1, 'web'), 'user'), withAuth(user(2, 'web'), 'machine'), withAuth(user(3, 'shared'), 'shared'),
            withAuth(user(4, 'web'), null), withAuth(user(5, 'web'), 'admin'), user(6, 'web'),
        ])
        expect(await handleSessionsCommand(['read', ID, '--users', '6', '--json'])).toBe(0)
        const users = JSON.parse(stdout[0]).users
        expect(users.map((entry: { seq: number; ownerTyped: boolean; senderAuth: unknown }) => [entry.seq, entry.ownerTyped, entry.senderAuth])).toEqual([
            // A forged sentFrom 'web' with a machine credential stays ownerTyped (client claim) but senderAuth exposes it.
            [1, true, 'user'], [2, true, 'machine'], [3, false, 'shared'], [4, true, null], [5, true, null], [6, true, null],
        ])
    })

    it('B-1009: rows from a remote daemon that predates senderAuth keep no senderAuth key, exit 0', async () => {
        const summary = { id: ID, live: false, url: 'https://example.test/session' }
        const legacyRow = { seq: 3, at: 1003, sentFrom: 'web', localId: null, ownerTyped: true, text: 'hi' }
        vi.mocked(readRemoteTranscript).mockResolvedValue({
            summary, messageCount: 0, transcript: '', turn: TURN, machineId: 'other-machine', host: 'fixture-host', users: [legacyRow],
        })
        expect(await handleSessionsCommand(['read', ID, '--machine', 'other-machine', '--users', '5', '--json'])).toBe(0)
        expect(JSON.parse(stdout[0]).users).toEqual([legacyRow])
        stdout.length = 0
        expect(await handleSessionsCommand(['read', ID, '--machine', 'other-machine', '--users', '5'])).toBe(0)
        expect(stdout.at(-1)).toBe('#3 1970-01-01T00:00:01.003Z sentFrom="web" ownerTyped=true "hi"')
    })

    it('exits 0 and omits users when a legacy remote daemon ignores the argument', async () => {
        const summary = { id: ID, live: false, url: 'https://example.test/session' }
        vi.mocked(readRemoteTranscript).mockResolvedValue({
            summary, messageCount: 0, transcript: '', turn: TURN, machineId: 'other-machine', host: 'fixture-host',
        })
        expect(await handleSessionsCommand(['read', ID, '--machine', 'other-machine', '--users', '5', '--json'])).toBe(0)
        expect(readRemoteTranscript).toHaveBeenCalledWith(ID, { machineId: 'other-machine', limit: 20, full: false, users: 5 })
        expect(stdout).toEqual([JSON.stringify({
            summary, messageCount: 0, transcript: '', turn: TURN, machine: { id: 'other-machine', host: 'fixture-host' },
        })])
    })
})
