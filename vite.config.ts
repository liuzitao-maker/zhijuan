import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  root: 'client',
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    // 编辑器原子写会短暂产生 .xxx.tmpdir / *.tmp，被 chokidar 监视时可能触发 EBUSY 让 dev server 崩溃；
    // 直接忽略这类临时文件，避免前端服务被误杀。
    watch: {
      ignored: ['**/*.tmp', '**/*.tmpdir/**', '**/.*.tmp*'],
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
})
