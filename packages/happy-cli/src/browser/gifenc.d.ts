declare module 'gifenc' {
    const gifenc: {
        GIFEncoder(): {
            writeFrame(frame: Uint8Array, width: number, height: number, options: { palette: number[][]; delay: number }): void;
            finish(): void;
            bytesView(): Uint8Array;
        };
        quantize(data: Uint8Array, colors: number): number[][];
        applyPalette(data: Uint8Array, palette: number[][]): Uint8Array;
    };
    export default gifenc;
}
