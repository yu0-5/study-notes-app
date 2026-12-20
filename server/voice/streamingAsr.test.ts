// @vitest-environment node
import { gzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { decodeRecognition } from './streamingAsr.js';
import { createVolcengineVoice } from './lessonVoice.js';

it('默认用流式识别，旧极速版配置仍可显式选择', () => {
  const config = { apiKey: 'fixture', speaker: 'test' };
  expect(createVolcengineVoice(config).stream).toBeTypeOf('function');
  expect(createVolcengineVoice({ ...config, asrProfile: 'volc.bigasr.auc_turbo' }).stream).toBeUndefined();
});

it('按标志位区分流式中间结果和最终结果，兼容带序号和 gzip 的帧', () => {
  const body = Buffer.from(JSON.stringify({ result: { text: '一个问题' } }));
  const header = Buffer.from([0x11, 0x90, 0x10, 0, 0, 0, 0, body.length]);
  const partial = Buffer.concat([header, body]);
  expect(decodeRecognition(partial)).toEqual({ final: false, text: '一个问题' });
  const compressed = gzipSync(body);
  const last = Buffer.from([0x11, 0x93, 0x11, 0, 255, 255, 255, 254, 0, 0, 0, compressed.length]);
  expect(decodeRecognition(Buffer.concat([last, compressed]))).toEqual({ final: true, text: '一个问题' });
  expect(() => decodeRecognition(partial.subarray(0, -1))).toThrow();
  expect(() => decodeRecognition(last)).toThrow();
  expect(() => decodeRecognition(Buffer.alloc(0))).toThrow();
});
