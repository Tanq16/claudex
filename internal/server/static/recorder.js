const CHUNK = 2048;

registerProcessor('recorder', class extends AudioWorkletProcessor {
    constructor() {
        super();
        this.chunk = new Int16Array(CHUNK);
        this.filled = 0;
        this.port.onmessage = () => {
            const rest = this.chunk.slice(0, this.filled).buffer;
            this.filled = 0;
            this.stopped = true;
            this.port.postMessage({ audio: rest, last: true }, [rest]);
        };
    }

    process([input]) {
        if (this.stopped) return false;
        for (const v of input[0] || []) {
            this.chunk[this.filled++] = Math.max(-1, Math.min(1, v)) * 32767;
            if (this.filled < CHUNK) continue;
            this.port.postMessage({ audio: this.chunk.buffer }, [this.chunk.buffer]);
            this.chunk = new Int16Array(CHUNK);
            this.filled = 0;
        }
        return true;
    }
});
