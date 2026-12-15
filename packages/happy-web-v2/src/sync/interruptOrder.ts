import type { ReducerState } from './reducer/reducer';
import type { Message } from './typesMessage';
import { compareMessagesNewestFirst } from './messageOrder';

export function interruptsTurn(flavor?: string | null) {
    return flavor === 'agy' || flavor === 'dsh';
}

/**
 * Agy and DSH interrupt the active prompt before starting a steer. The old
 * runner can flush its last thought *after* the new input has been stored.
 * Project only the display order, keeping source seq, message identity and
 * the outbox intact. Native in-turn steering must stay in its original spot.
 */
export function orderInterrupts(messages: Message[], state: ReducerState, flavor?: string | null): Message[] {
    if (!interruptsTurn(flavor)) return messages;
    const interrupt = (m: Message) => m.kind === 'user-text' && m.meta?.delivery === 'steer'
        && m.meta.sentFrom !== 'session-peer' && !m.inputState && !m.sendState && typeof m.seq === 'number';
    if (!messages.some(interrupt)) return messages;

    // Only trust a paired root id. While draining, the last output carrying
    // that id already establishes a lower bound even before turn-end arrives.
    const spans = [];
    for (const turn of state.feedbackTurns.values()) {
        if (turn.startSeq == null) continue;
        const end = turn.ends?.[0]?.seq;
        const last = Math.max(turn.activity?.seq ?? 0, turn.answer?.seq ?? 0);
        if (end != null || last > turn.startSeq) spans.push({ start: turn.startSeq, through: end ?? last });
    }
    if (!spans.length) return messages;
    spans.sort((a, b) => a.start - b.start);
    const placement = new Map<Message, number>();
    let current = -1;
    let reserved = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
        const input = messages[i];
        if (input.kind !== 'user-text') continue;
        if (!interrupt(input) || input.seq == null) {
            reserved = -1;
            continue;
        }
        while (current + 1 < spans.length && spans[current + 1].start < input.seq) current++;
        if (current < 0 || spans[current].through <= input.seq) continue;
        // MessageQueue2.pushSteer isolates consecutive interrupts in FIFO
        // order. Each additional input waits for one more observed run.
        const k = Math.max(current, reserved);
        if (!spans[k]) continue;
        const { through } = spans[k];
        const start = spans[current].start;
        if (k + 1 < spans.length && through >= spans[k + 1].start) continue;
        reserved = k + 1;
        // A fractional rank keeps equal-timestamp file rows and consecutive
        // interrupts together. Never pull a queued attachment out of its dock.
        placement.set(input, through + 0.5);
        for (let j = i + 1; j < messages.length; j++) {
            const file = messages[j];
            if (file.kind !== 'tool-call' || file.tool.name !== 'file' || file.inputState
                || file.seq == null || file.seq <= start) break;
            placement.set(file, through + 0.5);
        }
    }
    if (!placement.size) return messages;
    const rank = (m: Message) => placement.get(m) ?? m.displaySeq ?? m.seq;
    return messages.sort((a, b) => {
        const x = rank(a), y = rank(b);
        return x != null && y != null ? y - x : compareMessagesNewestFirst(a, b);
    });
}
