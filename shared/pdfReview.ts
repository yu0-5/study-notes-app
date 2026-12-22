import { z } from 'zod';
import { transcriptionSchema, pageTextLimit } from './vision.js';

export const pdfReviewSchema = z.record(z.string().regex(/^[1-9]\d{0,2}$/), z.object({
  text: z.string().max(pageTextLimit).refine(s => !/[\0\f]/.test(s)),
  blocks: z.array(transcriptionSchema.shape.blocks.element.extend({
    text: z.string().max(pageTextLimit).refine(s => !/[\0\f]/.test(s)),
  })).max(300).optional(),
  uncertain: z.array(z.string().max(300)).max(30),
}));
export type PdfReview = z.infer<typeof pdfReviewSchema>;
