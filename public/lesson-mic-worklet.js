class LessonMicProcessor extends AudioWorkletProcessor {
  buffer = new Float32Array(Math.round(sampleRate / 50));
  offset = 0;

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (const value of input) {
      this.buffer[this.offset++] = value;
      if (this.offset === this.buffer.length) {
        this.port.postMessage(this.buffer, [this.buffer.buffer]);
        this.buffer = new Float32Array(Math.round(sampleRate / 50));
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('studynotes-lesson-mic', LessonMicProcessor);
