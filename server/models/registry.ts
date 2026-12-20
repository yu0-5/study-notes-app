import { callAgentModel, type AgentModel } from '../agent/modelAdapter.js';
import { demoAgentModel } from '../agent/demoModel.js';
import { deepSeekLessonModel, demoLessonModel, type LessonModel } from '../lessons/model.js';
import { createVolcengineVoice, demoLessonVoice, type LessonVoice } from '../voice/lessonVoice.js';
import { windowsSpeechAvailable, windowsVoice } from '../voice/windowsVoice.js';
import { createArkVision } from './arkVision.js';
import type { VisionProvider } from './vision.js';

export type StudyModels = {
  agent: AgentModel;
  lesson: LessonModel;
  voice: LessonVoice;
  vision?: VisionProvider;
};

// 只在服务启动时选择提供商，路由与课堂依赖各自的能力接口。
export async function createStudyModels(env: NodeJS.ProcessEnv): Promise<StudyModels> {
  if (env.DEMO_MODE === '1') return { agent: demoAgentModel, lesson: demoLessonModel, voice: demoLessonVoice };
  const local = env.VOICE_PROVIDER === 'windows' || (!env.VOICE_API_KEY?.trim() && env.VOICE_WINDOWS_FALLBACK !== '0');
  const voice = local
    ? await windowsSpeechAvailable() ? windowsVoice : createVolcengineVoice({})
    : createVolcengineVoice({
      apiKey: env.VOICE_API_KEY, asrProfile: env.VOICE_ASR_PROFILE,
      ttsProfile: env.VOICE_TTS_PROFILE, speaker: env.VOICE_TTS_SPEAKER,
    });
  const key = env.VISION_API_KEY?.trim();
  return {
    agent: callAgentModel, lesson: deepSeekLessonModel, voice,
    vision: key ? createArkVision({ apiKey: key, model: env.VISION_MODEL, baseUrl: env.VISION_BASE_URL }) : undefined,
  };
}
