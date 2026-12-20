import type { Transcription } from '../../shared/vision.js';

export interface VisionProvider {
  transcribe(jpeg: Buffer, signal: AbortSignal): Promise<Transcription>;
}

export class VisionError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
