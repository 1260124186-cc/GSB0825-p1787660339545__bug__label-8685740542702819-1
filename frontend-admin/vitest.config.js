import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const stub = fileURLToPath(new URL('./test/monaco-stub.js', import.meta.url));
const emptyWorker = fileURLToPath(new URL('./test/worker-stub.js', import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      // 交互测试用桩替换真实 monaco 及其 worker 导入
      { find: /^monaco-editor$/, replacement: stub },
      { find: /monaco-editor\/esm\/.*\?worker$/, replacement: emptyWorker },
    ],
  },
  test: {
    // 纯逻辑用 node，交互测试通过文件顶部 @vitest-environment jsdom 切换
    environment: 'node',
    include: ['test/**/*.test.js'],
  },
});
