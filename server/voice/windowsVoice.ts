import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { LessonVoice } from './lessonVoice.js';

const script = fileURLToPath(new URL('./windowsSpeech.ps1', import.meta.url));

// Pass only a fixed script and operation to PowerShell. The payload travels over stdin.
function speech(operation: 'synthesize' | 'transcribe' | 'probe', input: Buffer, signal: AbortSignal): Promise<string> {
  const executable = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    const child = execFile(executable, ['-NoProfile', '-NonInteractive', '-File', script, operation], {
      windowsHide: true, timeout: 20000, maxBuffer: 12 * 1024 * 1024, signal, encoding: 'utf8',
    }, (error, stdout) => {
      if (error) reject(new Error('Windows 中文语音服务不可用，请检查语音包或切换文字。'));
      else resolve(stdout.trim());
    });
    child.stdin?.on('error', () => { /* execFile reports an early exit. */ });
    child.stdin?.end(input.toString('base64'));
  });
}

export const windowsVoice: LessonVoice = {
  mode: 'windows',
  async synthesize(text, signal) {
    const audio = Buffer.from(await speech('synthesize', Buffer.from(text), signal), 'base64');
    if (audio.length <= 44 || audio.toString('ascii', 0, 4) !== 'RIFF') throw new Error('本机语音合成失败');
    return audio;
  },
  async transcribe(wav, signal) {
    const result = await speech('transcribe', wav, signal);
    return Buffer.from(result, 'base64').toString('utf8').trim().slice(0, 1200);
  },
};

export async function windowsSpeechAvailable() {
  if (process.platform !== 'win32') return false;
  try { return await speech('probe', Buffer.alloc(0), AbortSignal.timeout(6000)) === 'ready'; }
  catch { return false; }
}
