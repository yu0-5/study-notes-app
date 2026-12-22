// 位置均使用工作区原文的 UTF-16 偏移，end 不包含在片段内。
export type KnowledgeHit = {
  id: string;
  documentId: string;
  title: string;
  heading: string;
  text: string;
  start: number;
  end: number;
  lineStart: number;
  lineEnd: number;
  page?: number;
  pageOffset?: number;
  score: number;
  terms: string[];
};

export type KnowledgeResult = {
  hits: KnowledgeHit[];
  documents: number;
  chunks: number;
  revision: number;
  answerMode: 'demo' | 'model' | 'off';
  denseAvailable: boolean;
  denseUsed: boolean;
  warning?: string;
};

export type KnowledgeAnswer = {
  points: { text: string; sourceId: string; quote: string }[];
  insufficient: boolean;
};
