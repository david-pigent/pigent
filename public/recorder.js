// Runs next to the sound card and passes short pieces of sound to the page.
registerProcessor('recorder', class extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(1024); this.n = 0; }
  process([input]) {
    const c = input[0]; if (c) for (const v of c) { this.buf[this.n++] = v; if (this.n === 1024) { this.port.postMessage(this.buf.slice()); this.n = 0; } }
    return true;
  }
});
