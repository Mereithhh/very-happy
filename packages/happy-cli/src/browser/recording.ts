import type { Page } from 'playwright-core';
import { BROWSER_FILE_LIMIT } from '@slopus/happy-wire';
import gifenc from 'gifenc';
import jpeg from 'jpeg-js';
import { setImmediate as yieldLoop } from 'node:timers/promises';

type Frame = { bytes: Buffer; at: number };
const maxFrames = 80;
const maxMs = 60_000;

// The capture ends on timeout even if the model never sends another tool call.
export class Recording {
    private frames: Frame[] = [];
    private timer?: NodeJS.Timeout;
    private stopping?: Promise<void>;
    private canceled = false;
    private bufferSize = 0;
    constructor(readonly page: Page, readonly tab: number, private allowed: () => boolean) {}

    get active() { return !this.stopping && !this.canceled; }

    async start() {
        await this.page.screencast.start({
            size: { width: 720, height: 480 }, quality: 70, fps: 4,
            onFrame: ({ data }) => {
                if (!this.active || !this.allowed()) return;
                const now = Date.now();
                if (now - (this.frames.at(-1)?.at ?? 0) < 240) return;
                if (this.bufferSize + data.length > BROWSER_FILE_LIMIT || this.frames.length >= maxFrames) {
                    void this.stop();
                    return;
                }
                this.bufferSize += data.length;
                this.frames.push({ bytes: data, at: now });
            },
        });
        if (!this.active) { await this.page.screencast.stop().catch(() => {}); return; }
        this.timer = setTimeout(() => void this.stop(), maxMs);
        this.timer.unref();
    }

    private stop() {
        clearTimeout(this.timer);
        return this.stopping ??= this.page.screencast.stop().catch(() => {});
    }

    cancel() {
        this.canceled = true;
        this.frames = [];
        return this.stop();
    }

    async finish() {
        await this.stop();
        const gif = gifenc.GIFEncoder();
        let count = 0, w = 0, h = 0;
        for (const [i, frame] of this.frames.entries()) {
            if (this.canceled || !this.allowed()) throw Error('Capture ended');
            const { width, height, data } = jpeg.decode(frame.bytes, { useTArray: true, maxResolutionInMP: 2, maxMemoryUsageInMB: 32 });
            if (count && (w !== width || h !== height)) continue;
            w = width; h = height;
            const palette = gifenc.quantize(data, 128);
            const delay = Math.min(1500, Math.max(100, (this.frames[i + 1]?.at ?? frame.at + 800) - frame.at));
            gif.writeFrame(gifenc.applyPalette(data, palette), width, height, { palette, delay });
            if (gif.bytesView().length > BROWSER_FILE_LIMIT) throw Error('Recording too large');
            count++;
            await yieldLoop();
        }
        if (!count || this.canceled) throw Error('No captured frames');
        gif.finish();
        return { file: 'recording.gif', bytes: Buffer.from(gif.bytesView()) };
    }
}
