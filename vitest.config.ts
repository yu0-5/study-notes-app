import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    // 多个浏览器 DOM 同时初始化会拖慢懒加载组件，限制并行数以保留真实超时断言。
    maxWorkers: 3,
    include: ['src/**/*.test.{ts,tsx}', 'server/**/*.test.ts'],
    clearMocks: true,
    restoreMocks: true,
  },
});
