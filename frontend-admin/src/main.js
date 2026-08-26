import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import { DiffApp } from './app.js';

// --- Monaco Worker Environment Setup ---
self.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === 'json') return new jsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker();
    if (label === 'typescript' || label === 'javascript') return new tsWorker();
    return new editorWorker();
  },
};

// Start App
const app = new DiffApp();

// 绑定关闭合并结果卡片按钮
document.addEventListener('DOMContentLoaded', () => {
  const closeBtn = document.getElementById('close-merge-result-card');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      app.hideMergeResultCard();
    });
  }
});
