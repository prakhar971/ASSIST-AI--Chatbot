class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunkSize = Math.round(sampleRate * 0.04);
    this.chunk = new DataView(new ArrayBuffer(this.chunkSize * 2));
    this.offset = 0;
  }

  process(inputs) {
    const samples = inputs[0]?.[0];
    if (!samples) return true;

    for (const sample of samples) {
      const clamped = Math.max(-1, Math.min(1, sample));
      this.chunk.setInt16(this.offset * 2, clamped * (clamped < 0 ? 32768 : 32767), true);
      this.offset++;
      if (this.offset === this.chunkSize) {
        const buffer = this.chunk.buffer;
        this.port.postMessage(buffer, [buffer]);
        this.chunk = new DataView(new ArrayBuffer(this.chunkSize * 2));
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor("voice-capture", VoiceCapture);
