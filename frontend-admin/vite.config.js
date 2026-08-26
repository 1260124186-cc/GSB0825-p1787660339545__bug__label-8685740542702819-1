import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// 仅在 vitest 运行时生效：把 monaco-editor 及其 worker 子路径全部重定向到
// 测试 stub（src/test/monaco-stub.js），避免在 jsdom 中加载真实 Monaco。
const monacoTestStubPlugin = {
  name: 'monaco-test-stub',
  enforce: 'pre',
  resolveId(source) {
    if (!process.env.VITEST) return null;
    if (source === 'monaco-editor' || source.startsWith('monaco-editor/')) {
      return fileURLToPath(new URL('./src/test/monaco-stub.js', import.meta.url));
    }
    return null;
  }
};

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
  plugins: [monacoTestStubPlugin]
});
