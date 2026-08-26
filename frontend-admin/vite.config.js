import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  root: '.',
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
  },
  server: {
    port: 3000,
    host: '0.0.0.0'
  },
  test: {
    alias: {
      // monaco-editor 无 node 可解析入口，测试中统一替换为占位 stub（配合 vi.mock 使用）
      'monaco-editor': fileURLToPath(new URL('./src/test/mocks/monaco-editor-stub.js', import.meta.url))
    }
  }
});
