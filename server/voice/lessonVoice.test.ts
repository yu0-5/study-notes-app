// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { createVolcengineVoice } from './lessonVoice.js';

it('合成尚未结束时即交付可播放样本，跨包拼合半个采样并在取消后丢弃尾帧', async () => {
  const encoder = new TextEncoder();
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const voice = createVolcengineVoice({ apiKey: 'test', speaker: 'test' }, async () =>
    new Response(new ReadableStream({ start(controller) { source = controller; } })));
  const push = (data: number[]) => source.enqueue(encoder.encode(
    'data: ' + JSON.stringify({ code: 0, data: Buffer.from(data).toString('base64') }) + '\n'));
  const emit = vi.fn();
  const controller = new AbortController();
  const done = voice.synthesizeStream!('分片讲解', controller.signal, emit);
  push([1, 0, 2]);
  await vi.waitFor(() => expect(emit).toHaveBeenCalledWith(Buffer.from([1, 0]), 24000));
  push([0, 3, 0]);
  await vi.waitFor(() => expect(emit).toHaveBeenLastCalledWith(Buffer.from([2, 0, 3, 0]), 24000));
  push([4, 0]);
  controller.abort();
  await expect(done).rejects.toThrow();
  expect(emit).toHaveBeenCalledTimes(2);
});

it('火山适配器从任意分片拼出 PCM，并校验语音识别服务的应用状态码', async () => {
  const encoder = new TextEncoder();
  const fake = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) {
        for (const text of ['{"code":0,"da', 'ta":"AQACAA=="}\r\n', '{"code":20000000,"data":null}\n']) {
          controller.enqueue(encoder.encode(text));
        }
        controller.close();
      },
    })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ result: { text: '为什么要计量金额？' } }),
      { headers: { 'x-api-status-code': '20000000' } }))
    .mockResolvedValueOnce(new Response('{}', { headers: { 'x-api-status-code': '20000003' } }));
  const voice = createVolcengineVoice({ apiKey: 'fixture-only', speaker: 'fixture-voice', asrProfile: 'volc.bigasr.auc_turbo' }, fake);
  const signal = new AbortController().signal;
  const wav = await voice.synthesize('确认、计量和传递', signal);
  expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
  expect(wav.readUInt32LE(24)).toBe(24000);
  expect([...wav.subarray(44)]).toEqual([1, 0, 2, 0]);
  expect(await voice.transcribe(wav, signal)).toBe('为什么要计量金额？');
  expect(await voice.transcribe(wav, signal)).toBe('');
  expect(fake.mock.calls[0][1]?.headers).toMatchObject({ 'X-Api-Resource-Id': 'seed-tts-2.0' });
  expect(fake.mock.calls[1][1]?.headers).toMatchObject({ 'X-Api-Sequence': '-1', 'X-Api-Resource-Id': 'volc.bigasr.auc_turbo' });
  expect(JSON.parse(String(fake.mock.calls[1][1]?.body)).audio.data).toBe(wav.toString('base64'));
});

it('开通权限错误区分合成和极速识别，不回显服务响应', async () => {
  const voice = createVolcengineVoice({ apiKey: 'fixture-only', speaker: 'fixture-voice', asrProfile: 'volc.bigasr.auc_turbo' },
    async () => new Response('private', { status: 403, headers: { 'x-api-status-code': '45000030' } }));
  const signal = new AbortController().signal;
  await expect(voice.synthesize('你好', signal)).rejects.toThrow('开通语音合成');
  await expect(voice.transcribe(Buffer.alloc(44), signal)).rejects.toThrow('未授权录音文件识别极速版');
});

it('供应商缺少结束帧或未配置时不报告语音成功', async () => {
  const signal = new AbortController().signal;
  const voice = createVolcengineVoice({ apiKey: 'fixture-only', speaker: 'fixture-voice' },
    async () => new Response('{"code":0,"data":"AQACAA=="}\n'));
  await expect(voice.synthesize('一段讲解', signal)).rejects.toThrow('输出不完整');
  expect(createVolcengineVoice({}).mode).toBe('unavailable');
});
