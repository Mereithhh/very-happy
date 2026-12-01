import { describe, expect, it } from 'vitest'
import { RELAY_MESSAGE_ORIGIN_HEADER, relayMessageOriginHeader } from './relayMessageOrigin'

describe('B-1009 relayMessageOriginHeader', () => {
    it('passes a compact JWT through unchanged', () => {
        expect(relayMessageOriginHeader('aGVh.cGF5bG9hZA.c2ln-_')).toEqual({ [RELAY_MESSAGE_ORIGIN_HEADER]: 'aGVh.cGF5bG9hZA.c2ln-_' })
    })
    it.each([undefined, null, 42, '', 'no-dots', 'a.b.c\r\nX-Evil: 1', 'a.b.c d', `a.b.${'x'.repeat(33 * 1024)}`])('drops %j', (value) => {
        expect(relayMessageOriginHeader(value)).toBeNull()
    })
})
