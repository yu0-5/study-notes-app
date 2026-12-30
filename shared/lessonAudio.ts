import type { LessonCue } from './lesson.js';

export const microphoneRate = 16000;
export const maxRecordingSeconds = 12;
export const frameBytes = microphoneRate * 2 / 5; // 200 ms, mono 16-bit PCM
export const maxPcmBytes = microphoneRate * 2 * maxRecordingSeconds;

// 只在完整句末切分，保留小数、行内标点和结尾引号。每段合成次数有上限。
export function lessonSentences(cue: Pick<LessonCue, 'speechParts' | 'narration'>) {
  if (cue.speechParts) return cue.speechParts;
  const parts: string[] = [];
  let start = 0;
  for (const end of cue.narration.matchAll(/(?:[。！？!?]+|\.(?=\s|$))[”’」』）"]*\s*/gu)) {
    const next = end.index + end[0].length;
    if (parts.length === 7 || next === cue.narration.length) break;
    const sentence = cue.narration.slice(start, next);
    if (sentence.trim().length < 4) continue;
    parts.push(sentence);
    start = next;
  }
  parts.push(cue.narration.slice(start));
  return parts;
}

// 只转换读法明确的常见记号，保留屏幕讲稿和引用的原始字符。
const readings: Record<string, string> = {
  'α': '阿尔法', 'β': '贝塔', 'σ': '西格玛', 'θ': '西塔', 'μ': '缪',
  '≥': '大于等于', '≤': '小于等于', '≠': '不等于', '≈': '约等于', '−': '减去', '×': '乘以',
};
export function spokenNarration(text: string) {
  return text
    .replace(/\(([A-Za-z])ᵀ\s*([A-Za-z])\)⁻¹/gu, '$1的转置与$2乘积的逆矩阵')
    .replace(/([A-Za-z])ᵀ\s*([A-Za-z])/gu, '$1的转置乘以$2')
    .replace(/([A-Za-z])ᵀ/gu, '$1的转置')
    .replace(/([A-Za-z])([αβσθμ])/gu, '$1乘以$2')
    .replace(/([αβσθμ])\u0302/gu, '$1估计值')
    .replace(/([A-Za-zαβσθμ])²(?![⁰¹²³⁴⁵⁶⁷⁸⁹])/gu, '$1的平方')
    .replace(/[αβσθμ≥≤≠≈−×]/gu, symbol => readings[symbol]);
}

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
