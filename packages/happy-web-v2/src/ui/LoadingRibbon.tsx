import { useEffect, useRef } from 'react';

const tau = Math.PI * 2;
const { sin, cos } = Math;

// Project thirteen strands of a twisting loop onto one small canvas. Keep
// this out of the pre-paint path and out of React's render loop.
function draw(ctx: CanvasRenderingContext2D, angle: number, ink: string, accent: string) {
    ctx.clearRect(-80, -80, 160, 160);
    ctx.lineWidth = 1.55;
    for (let j = 0; j < 13; j++) {
        const k = j / 6 - 1;
        const rotation = 0.41 * Math.PI + 0.5 * sin(angle) + k * 0.16;
        const x = cos(rotation) * 70,
            y = sin(rotation) * 70;
        const gradient = ctx.createLinearGradient(x, y, -x, -y);
        gradient.addColorStop(0, ink);
        gradient.addColorStop(0.62 - k * 0.28, accent);
        gradient.addColorStop(1, accent);
        ctx.strokeStyle = gradient;
        ctx.globalAlpha = 0.56 + 0.28 * cos(Math.PI * k * 0.73);
        ctx.beginPath();
        for (let i = 0; i < 80; i++) {
            const t = (i / 80) * tau;
            const twist = 2 * (t - angle) + k * 1.08;
            const r = 46 + 14.3 * sin(twist) + 3.3 * cos(3 * t + angle + k * 0.35) + 3.7 * k;
            const tx = r * cos(t),
                ty = r * sin(t);
            const z = 16 * cos(twist) + 3.3 * k;
            const yy = ty * 0.84 + z * 0.54;
            const f = 1 / (1 + 0.0019 * (z * 0.84 - ty * 0.54));
            ctx.lineTo((tx * 0.916 + yy * 0.4) * f, (-tx * 0.4 + yy * 0.916) * f);
        }
        ctx.closePath();
        ctx.stroke();
    }
}

export function LoadingRibbon({ still }: { still: boolean }) {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        const size = Math.round(80 * Math.min(3, window.devicePixelRatio || 1));
        canvas.width = canvas.height = size;
        ctx.setTransform(size / 160, 0, 0, size / 160, size / 2, size / 2);
        const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
        let frame = 0;
        const start = performance.now();
        const paint = () => {
            cancelAnimationFrame(frame);
            const ink = getComputedStyle(canvas.parentElement!).color;
            const accent = getComputedStyle(canvas).color;
            let last = -Infinity;
            function tick(time: number) {
                if (time - last >= 32) {
                    draw(ctx!, still || motion.matches ? 0 : ((time - start) / 4800) * tau, ink, accent);
                    last = time;
                }
                if (!still && !motion.matches && !document.hidden) frame = requestAnimationFrame(tick);
            }
            tick(performance.now());
        };
        paint();
        motion.addEventListener('change', paint);
        document.addEventListener('visibilitychange', paint);
        return () => {
            cancelAnimationFrame(frame);
            motion.removeEventListener('change', paint);
            document.removeEventListener('visibilitychange', paint);
        };
    }, [still]);
    return <canvas className="vh-ribbon" aria-hidden="true" ref={ref} />;
}
