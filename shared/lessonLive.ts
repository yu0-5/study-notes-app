import { z } from 'zod';
import { cueSchema, lessonActionSchema, lessonSnapshotSchema } from './lesson.js';

const streamId = z.number().int().positive().max(0xffffffff);
const turn = lessonActionSchema.shape.turn;
const cueId = lessonActionSchema.shape.cueId;
const index = z.number().int().min(0).max(7);
const actionId = z.uuid();
export const liveClientSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }).strict(),
  z.object({ type: z.literal('action'), envelope: lessonActionSchema }).strict(),
  z.object({ type: z.literal('cancel'), streamId }).strict(),
  z.object({ type: z.literal('tts.start'), streamId, turn, cueId: cueId.unwrap(), index }).strict(),
  z.object({ type: z.literal('asr.start'), streamId, turn, cueId }).strict(),
  z.object({ type: z.literal('asr.finish'), streamId }).strict(),
]);
export const liveServerSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('pong') }).strict(),
  z.object({ type: z.literal('snapshot'), lesson: lessonSnapshotSchema, actionId: actionId.optional(),
    warning: z.string().max(256).optional() }).strict(),
  z.object({ type: z.literal('sentence'), actionId, turn, index, cue: cueSchema }).strict(),
  z.object({ type: z.literal('error'), message: z.string().max(512), streamId: streamId.optional(), actionId: actionId.optional() }).strict(),
  z.object({ type: z.literal('tts.end'), streamId }).strict(),
  z.object({ type: z.enum(['asr.partial', 'asr.final']), streamId, text: z.string().max(1200) }).strict(),
]);
export type LiveClientMessage = z.infer<typeof liveClientSchema>;
export type LiveServerMessage = z.infer<typeof liveServerSchema>;

// Each stream id is bound to one turn + cue by its start message. Bytes are
// three network-order uint32s followed by signed little-endian mono PCM16.
const headerBytes = 12;
export function packAudio(id: number, seq: number, rate: number, pcm: Uint8Array) {
  const data = new ArrayBuffer(headerBytes + pcm.byteLength);
  const view = new DataView(data);
  view.setUint32(0, id);
  view.setUint32(4, seq);
  view.setUint32(8, rate);
  new Uint8Array(data, headerBytes).set(pcm);
  return data;
}

export function unpackAudio(bytes: Uint8Array) {
  if (bytes.byteLength <= headerBytes || bytes.byteLength % 2) throw new Error('音频帧大小异常');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rate = view.getUint32(8);
  const id = view.getUint32(0);
  if (!id || rate < 8000 || rate > 48000) throw new Error('音频帧头异常');
  return { streamId: id, seq: view.getUint32(4), rate, pcm: bytes.subarray(headerBytes) };
}
