import { blockType, regionSchema } from './blocks.js';
import { z } from 'zod';

export const imageByteLimit = 4 * 1024 * 1024;
export const pageTextLimit = 24_000;
const line = z.string().min(1).max(pageTextLimit).refine(s => !!s.trim() && !/[\0\f]/.test(s));
export const transcriptionSchema = z.object({
  blocks: z.array(z.object({
    type: blockType,
    region: regionSchema.optional().catch(undefined), target: z.number().int().nonnegative().optional(),
    text: line,
  }).strict()).max(300),
  uncertain: z.array(line.max(300)).max(30),
}).strict().refine(value => value.blocks.reduce((n, b) => n + b.text.length + 10, 0) <= pageTextLimit);

export type Transcription = z.infer<typeof transcriptionSchema>;

export function reviewText(result: Transcription) {
  return result.blocks.map(({ type, text }) => {
    if (type === 'heading') return '## ' + text;
    if (type === 'diagram') return '【图示】' + text;
    if (type === 'formula') return '$$\n' + text + '\n$$';
    if (type === 'annotation') return '【批注】' + text;
    return text;
  }).join('\n\n');
}
