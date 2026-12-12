// @vitest-environment happy-dom
/**
 * B-993: hold-to-talk in the main agent composer, driven through the REAL
 * recorder hook (useHoldToTalk + recorderMachine) with a fake microphone and
 * MediaRecorder: the transcript fills the draft and is never sent; a refused
 * permission, a failed or empty transcription and a mis-tap leave the draft
 * alone with the right notice.
 */
import { flushPendingDrafts } from '@/app/draftFlush';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { MainAgentState } from '@/assistant/mainAgent';

const sendMessage = vi.fn();
const transcribeAudio = vi.fn<(...a: unknown[]) => Promise<string>>();
const toastError = vi.fn();
const toastShow = vi.fn();

const sessionBuffer = vi.hoisted(() => ({ draft: '' }));
vi.mock('@/sync/storage', () => ({
    storage: { getState: () => ({ updateSessionDraft: (id: string, text: string | null) => {
        if (id === 's1') sessionBuffer.draft = text ?? '';
    } }) },
    useSession: () => ({ id: 's1', thinking: false, agentState: null, draft: sessionBuffer.draft }),
    useSessionMessages: () => ({ messages: [], isLoaded: true }),
    useLocalSetting: () => null,
    useSetting: (k: string) => (k === 'voicePttSound' ? false : null),
}));
vi.mock('@/sync/sync', () => ({ sync: { onSessionEnter: vi.fn(), sendMessage } }));
vi.mock('@/sync/apiVoice', () => ({ transcribeAudio, mintVoiceStreamToken: vi.fn(async () => ({ kind: 'error' })) }));
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => ({ credentials: { token: 't', secret: 's' } }) }));
vi.mock('@/screens/session/Markdown', () => ({ Markdown: () => null }));
vi.mock('@/assistant/useMainAgent', () => ({ useMainAgentActions: () => ({ spawning: false, spawnError: null, enable: vi.fn(), replace: vi.fn() }) }));
vi.mock('@/modal', () => ({ Modal: { confirm: vi.fn() } }));
vi.mock('@/ui', async (orig) => ({ ...(await orig<typeof import('@/ui')>()), toast: { error: toastError, show: toastShow } }));

class FakeRecorder {
    static isTypeSupported = (m: string) => m === 'audio/webm;codecs=opus';
    state: 'inactive' | 'recording' = 'inactive';
    mimeType = 'audio/webm;codecs=opus';
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    start() { this.state = 'recording'; }
    stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['fake-audio'], { type: this.mimeType }) });
        this.onstop?.();
    }
}
const track = { stop: vi.fn(), onmute: null as null | (() => void) };
const getUserMedia = vi.fn();

let MainAgentPanel: typeof import('./MainAgentPanel').MainAgentPanel;
beforeAll(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, MediaRecorder: FakeRecorder });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    ({ MainAgentPanel } = await import('./MainAgentPanel'));
});

let host: HTMLDivElement | null = null;
let root: Root | null = null;
let now = 1_000_000;
beforeEach(() => {
    vi.clearAllMocks();
    sessionBuffer.draft = '';
    getUserMedia.mockResolvedValue({ getTracks: () => [track], getAudioTracks: () => [track] });
    now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(async () => {
    vi.restoreAllMocks();
    if (root) await act(async () => root!.unmount());
    host?.remove();
    host = null; root = null;
});

const ready = { kind: 'ready', session: { id: 's1', metadata: { capabilities: ['main-agent-gates-v1'] } }, machine: { id: 'm1', metadata: { host: 'box' } }, offline: false } as unknown as MainAgentState;

async function mount() {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<MemoryRouter><MainAgentPanel state={ready} variant="page" onClose={() => {}} /></MemoryRouter>));
    return {
        btn: () => host!.querySelector<HTMLButtonElement>('.ma-voice-btn')!,
        input: () => host!.querySelector<HTMLTextAreaElement>('.ma-input')!,
    };
}
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); });

async function hold(btn: HTMLButtonElement, ms: number) {
    await act(async () => { btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1 })); });
    await flush();
    now += ms;
    await act(async () => { btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1 })); });
    await flush();
}

it('puts the transcript into the draft and does not send it', async () => {
    transcribeAudio.mockResolvedValue('check last night’s runs');
    sessionBuffer.draft = 'please';
    const ui = await mount();
    expect(ui.btn().dataset.state).toBe('idle');
    await hold(ui.btn(), 1200);
    expect(transcribeAudio).toHaveBeenCalledTimes(1);
    expect(transcribeAudio.mock.calls[0][2]).toBe('audio/webm;codecs=opus');
    expect(ui.input().value).toBe('please check last night’s runs');
    flushPendingDrafts();
    expect(sessionBuffer.draft).toBe('please check last night’s runs');
    expect(sendMessage).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
    expect(ui.btn().dataset.state).toBe('idle');
});

it('shows the live state while held', async () => {
    transcribeAudio.mockResolvedValue('x');
    const ui = await mount();
    await act(async () => { ui.btn().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1 })); });
    await flush();
    expect(ui.btn().dataset.state).toBe('recording');
    expect(ui.btn().getAttribute('aria-pressed')).toBe('true');
    expect(host!.querySelector('.ma-voice-live')?.textContent).toMatch(/let go|松开/);
    now += 800;
    await act(async () => { ui.btn().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 })); });
    await flush();
    expect(host!.querySelector('.ma-voice-live')).toBeNull();
});

it('a refused microphone shows the permission notice and leaves the draft alone', async () => {
    getUserMedia.mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    sessionBuffer.draft = 'typed';
    const ui = await mount();
    await hold(ui.btn(), 1200);
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError.mock.calls[0][0]).toMatch(/denied|拒绝/);
    expect(transcribeAudio).not.toHaveBeenCalled();
    expect(ui.input().value).toBe('typed');
    expect(ui.btn().dataset.state).toBe('idle');
    expect(sendMessage).not.toHaveBeenCalled();
});

it('a missing device gets the generic microphone notice', async () => {
    getUserMedia.mockRejectedValue(new DOMException('none', 'NotFoundError'));
    const ui = await mount();
    await hold(ui.btn(), 1200);
    expect(toastError.mock.calls[0][0]).toMatch(/unavailable|不可用/);
});

it('a failed transcription says so, keeps the draft, and the button works again', async () => {
    transcribeAudio.mockRejectedValueOnce(new Error('Transcription failed: 502'));
    sessionBuffer.draft = 'typed';
    const ui = await mount();
    await hold(ui.btn(), 1200);
    expect(toastShow).toHaveBeenCalledWith(expect.stringMatching(/transcribe|识别/), 'error');
    expect(ui.input().value).toBe('typed');
    expect(ui.btn().dataset.state).toBe('idle');
    expect(ui.btn().disabled).toBe(false);
    transcribeAudio.mockResolvedValueOnce('second try');
    await hold(ui.btn(), 900);
    expect(ui.input().value).toBe('typed second try');
    expect(sendMessage).not.toHaveBeenCalled();
});

it('nothing heard gets a gentle notice, no text', async () => {
    transcribeAudio.mockResolvedValue('   ');
    const ui = await mount();
    await hold(ui.btn(), 1200);
    expect(toastShow).toHaveBeenCalledWith(expect.stringMatching(/catch|没听清/), 'info');
    expect(ui.input().value).toBe('');
});

it('a mis-tap (< 500 ms) is discarded without transcribing', async () => {
    const ui = await mount();
    await hold(ui.btn(), 200);
    expect(transcribeAudio).not.toHaveBeenCalled();
    expect(toastShow).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
    expect(ui.btn().dataset.state).toBe('idle');
});

it('pointercancel (scroll / system gesture) discards the clip', async () => {
    const ui = await mount();
    await act(async () => { ui.btn().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1 })); });
    await flush();
    now += 2000;
    await act(async () => { ui.btn().dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1 })); });
    await flush();
    expect(transcribeAudio).not.toHaveBeenCalled();
    expect(ui.btn().dataset.state).toBe('idle');
});

it('the voice button is a plain button, not a second submit', async () => {
    const ui = await mount();
    expect(ui.btn().type).toBe('button');
    expect(ui.btn().getAttribute('aria-label')).toBeTruthy();
});
