import { z } from 'zod'

const TITLE_MAX = 200

function example(mainAgent: boolean): string {
    return mainAgent
        ? 'project_note {"projectId":"<id from project_list>","kind":"finding","body":"Tests passed"}'
        : 'project_note {"kind":"finding","body":"Tests passed"}'
}

export function projectNoteFields(mainAgent: boolean) {
    const usage = `Example: ${example(mainAgent)}`
    const titleError = `Pass "title" as a string with 1–${TITLE_MAX} characters, or omit it to use the first line of "body". ${usage}`
    const bodyError = `Pass "body" as a string with up to 4000 characters. ${usage}`
    const kind = z.enum(['decision', 'finding', 'handoff'], { error: `Pass "kind" as decision, finding, or handoff. ${usage}` })
    const title = z.string({ error: titleError }).min(1, titleError).max(TITLE_MAX, titleError).optional()
    const body = z.string({ error: bodyError }).max(4000, bodyError).optional()
    return {
        kind: kind.describe('decision | finding | handoff'),
        title: title.describe('One line. Defaults to the first line of body, truncated to 200 characters'),
        body: body.describe('Details (≤4KB)'),
    }
}

export function projectNoteTitle(args: { title?: unknown; body?: unknown }, mainAgent = false): string {
    if (typeof args.title === 'string' && args.title.length > 0) return args.title
    const firstLine = typeof args.body === 'string' ? args.body.split(/\r\n|\r|\n/, 1)[0].trim() : ''
    if (!firstLine) throw new Error(`Missing "title": pass a title or put it on the first line of "body". Example: ${example(mainAgent)}`)
    if (firstLine.length <= TITLE_MAX) return firstLine
    return firstLine.slice(0, TITLE_MAX - 1).replace(/[\uD800-\uDBFF]$/, '') + '…'
}
