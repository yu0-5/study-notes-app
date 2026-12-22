import { viteStaticCopy } from 'vite-plugin-static-copy'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
const apiTarget = 'http://127.0.0.1:' + Number(process.env.STUDY_API_PORT ?? 3001)
export default defineConfig({
  plugins: [
    react(),
    viteStaticCopy({
      targets: ['cmaps', 'standard_fonts', 'wasm', 'iccs'].map(dir => ({
        src: 'node_modules/pdfjs-dist/' + dir,
        dest: 'pdf-assets',
        rename: { stripBase: 2 },
      })),
    }),
  ],
  //浏览器请求 Vite 地址下的 /api 路径时，由 Vite 转发给后端
  server: {
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.study-data/**'] },
    watch: { ignored: ['**/.study-data/**'] },
    proxy: {
      '/api/lessons/': {
        target: apiTarget,
        ws: true,
      },
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
});
