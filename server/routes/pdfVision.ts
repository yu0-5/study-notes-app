import express, { type ErrorRequestHandler } from 'express';
import { imageByteLimit, transcriptionSchema } from '../../shared/vision.js';
import { VisionError, type VisionProvider } from '../models/vision.js';

export function createPdfVisionRouter(provider?: VisionProvider, timeoutMs = 90_000) {
  const router = express.Router();
  let busy = false;
  router.post('/api/pdf/recognize', express.raw({ type: 'image/jpeg', limit: imageByteLimit, inflate: false }), async (req, res) => {
    const image = req.body;
    res.set('Cache-Control', 'no-store');
    if (!Buffer.isBuffer(image) || image.length < 5 || image[0] !== 255 || image[1] !== 216 || image[2] !== 255 ||
      image.at(-2) !== 255 || image.at(-1) !== 217) {
      res.status(400).json({ message: '请发送单页 JPEG 图片' }); return;
    }
    if (!provider) { res.status(503).json({ message: '视觉识别未启用。请配置 VISION_API_KEY 并以正常模式重启后端，或手动录入。' }); return; }
    if (busy) { res.status(409).json({ message: '已有页面正在识别，请稍后重试' }); return; }
    busy = true;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
    const close = () => controller.abort();
    res.once('close', close);
    try {
      const result = await provider.transcribe(image, signal);
      signal.throwIfAborted();
      res.json(transcriptionSchema.parse(result));
    } catch (e) {
      if (controller.signal.aborted) return;
      if (signal.aborted) res.status(504).json({ message: '识别超时，请重试' });
      else if (e instanceof VisionError) res.status(e.status).json({ message: e.message });
      else res.status(502).json({ message: '无法完成图片识别，请稍后重试或手动录入' });
    } finally {
      res.off('close', close);
      busy = false;
    }
  });
  const invalidBody: ErrorRequestHandler = (error, _req, res, next) => {
    if (error.type === 'entity.too.large') res.status(413).json({ message: '单页图片超过 4 MiB' });
    else next(error);
  };
  router.use(invalidBody);
  return router;
}
