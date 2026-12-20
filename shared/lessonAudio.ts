export const microphoneRate = 16000;
export const maxRecordingSeconds = 12;
export const frameBytes = microphoneRate * 2 / 5; // 200 ms, mono 16-bit PCM
export const maxPcmBytes = microphoneRate * 2 * maxRecordingSeconds;

export function wavFromPcm(pcm: Uint8Array, rate: number): ArrayBuffer {
  const buffer = new ArrayBuffer(pcm.length + 44);
  const bytes = new Uint8Array(buffer);
  const header = new DataView(buffer);
  const write = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) bytes[offset + i] = value.charCodeAt(i);
  };
  write(0, 'RIFF'); header.setUint32(4, buffer.byteLength - 8, true);
  write(8, 'WAVE'); write(12, 'fmt '); header.setUint32(16, 16, true);
  header.setUint16(20, 1, true); header.setUint16(22, 1, true);
  header.setUint32(24, rate, true); header.setUint32(28, rate * 2, true);
  header.setUint16(32, 2, true); header.setUint16(34, 16, true);
  write(36, 'data'); header.setUint32(40, pcm.length, true);
  bytes.set(pcm, 44);
  return buffer;
}
