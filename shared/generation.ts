// 输入预算按 Unicode 码点统计；选区位置仍使用 UTF-16 下标。
export const GENERATION_SOURCE_LIMITS = {
  whole: 50_000,
  selection: 20_000,
} as const;

export const LEARNING_REQUEST_LIMIT = 4000;
