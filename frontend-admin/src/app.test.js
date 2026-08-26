// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { hasChanges, buildMergedLines } from './utils/diff.js';

// --- Monaco Mock ---
function makeFakeEditor(initialValue) {
  let value = initialValue ?? '';
  const contentListeners = [];
  const scrollListeners = [];
  const mouseListeners = [];
  const domNode = document.createElement('div');

  const editor = {
    onDidChangeModelContent: (cb) => { contentListeners.push(cb); },
    onDidScrollChange: (cb) => { scrollListeners.push(cb); },
    onMouseDown: (cb) => { mouseListeners.push(cb); },
    getValue: () => value,
    setValue: (v) => {
      const oldLines = value.split('\n');
      value = String(v);
      // 与真实 Monaco 一致：setValue 产生一个覆盖全文的内容变化事件
      const change = {
        range: {
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: oldLines.length,
          endColumn: oldLines[oldLines.length - 1].length + 1
        },
        text: String(v)
      };
      contentListeners.forEach(cb => cb({ changes: [change] }));
    },
    // 模拟用户在 lineNumber 行 column 列处输入 text（行内编辑 change）
    __type: (lineNumber, column, text) => {
      const lines = value.split('\n');
      const line = lines[lineNumber - 1] || '';
      lines[lineNumber - 1] = line.slice(0, column - 1) + text + line.slice(column - 1);
      value = lines.join('\n');
      const change = {
        range: { startLineNumber: lineNumber, startColumn: column, endLineNumber: lineNumber, endColumn: column },
        text
      };
      contentListeners.forEach(cb => cb({ changes: [change] }));
    },
    // 模拟用户删除整行（与 Monaco 一致：中间行 range 到下一行行首，末行 range 从上一行行尾起）
    __deleteLine: (lineNumber) => {
      const lines = value.split('\n');
      let change;
      if (lineNumber === lines.length && lines.length > 1) {
        change = {
          range: {
            startLineNumber: lineNumber - 1,
            startColumn: lines[lineNumber - 2].length + 1,
            endLineNumber: lineNumber,
            endColumn: lines[lineNumber - 1].length + 1
          },
          text: ''
        };
      } else {
        change = {
          range: { startLineNumber: lineNumber, startColumn: 1, endLineNumber: lineNumber + 1, endColumn: 1 },
          text: ''
        };
      }
      lines.splice(lineNumber - 1, 1);
      value = lines.join('\n');
      contentListeners.forEach(cb => cb({ changes: [change] }));
    },
    getModel: () => ({
      getLineCount: () => value.split('\n').length,
      getLineContent: (n) => value.split('\n')[n - 1],
      getLineLength: (n) => (value.split('\n')[n - 1] || '').length
    }),
    deltaDecorations: (old, decs) => {
      editor.__decorations = decs;
      return decs.map((_, i) => `dec-${i}`);
    },
    getScrolledVisiblePosition: () => ({ top: 10, left: 10 }),
    getDomNode: () => domNode,
    getOption: () => 24,
    layout: vi.fn(),
    focus: vi.fn(),
    updateOptions: vi.fn(),
    dispose: vi.fn(),
    setScrollTop: vi.fn(),
    setScrollLeft: vi.fn(),
    __decorations: null,
    __fireGlyphClick: (lineNumber) => {
      mouseListeners.forEach(cb => cb({ target: { type: 6, position: { lineNumber } } }));
    }
  };
  return editor;
}

vi.mock('monaco-editor', () => ({
  editor: {
    create: vi.fn((container, options) => makeFakeEditor(options.value)),
    MouseTargetType: { GUTTER_GLYPH_MARGIN: 6 },
    EditorOption: { lineHeight: 44 }
  },
  Range: class Range {
    constructor(startLineNumber, startColumn, endLineNumber, endColumn) {
      this.startLineNumber = startLineNumber;
      this.startColumn = startColumn;
      this.endLineNumber = endLineNumber;
      this.endColumn = endColumn;
    }
  }
}));

// mock 之后再加载被测模块
const { DiffApp } = await import('./app.js');
const monaco = (await import('monaco-editor'));

function setupDom() {
  document.body.innerHTML = `
    <div id="toast-container"></div>
    <label class="checkbox-label"><input type="checkbox" id="word-wrap-check" /></label>
    <button id="recompute-btn"></button>
    <button id="reset-btn"></button>
    <button id="merge-btn"></button>
    <button id="accept-current-btn"></button>
    <button id="accept-incoming-btn"></button>
    <button id="accept-both-btn"></button>
    <section class="editor-card">
      <div id="merge-pane-title"></div>
      <div class="three-way-editor-container">
        <div id="original-editor-container"></div>
        <div id="result-pane"><div id="merge-result-container"></div></div>
        <div id="modified-editor-container"></div>
      </div>
      <div class="loading-overlay"></div>
    </section>
    <section id="merge-result-card" style="display: none;">
      <button id="close-merge-result-card"></button>
      <div id="merge-result-card-container"></div>
    </section>
  `;
}

async function createApp() {
  const app = new DiffApp();
  // 推进初始化（800ms 模拟延迟）与首次差异标记（100ms）
  await vi.advanceTimersByTimeAsync(1000);
  return app;
}

function toastTexts() {
  const container = document.getElementById('toast-container');
  return Array.from(container.children).map(el => el.textContent);
}

// 找到某个删除行在合并编辑器中的行号
function deletedLineNumber(app, contentIncludes) {
  const display = buildMergedLines(app.diffResult);
  const index = display.findIndex(
    l => l.diff.type === 'deleted' && l.content.includes(contentIncludes)
  );
  return index >= 0 ? index + 1 : -1;
}

describe('DiffApp 编辑器交互', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setupDom();
    monaco.editor.create.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('初始化后：创建 3 个编辑器，删除行在合并栏可见并标记为待移除', async () => {
    const app = await createApp();
    expect(monaco.editor.create).toHaveBeenCalledTimes(3);

    expect(hasChanges(app.diffResult)).toBe(true);
    // 删除行默认进入合并栏（可见）
    expect(app.mergeResultEditor.getValue()).toContain('let total = 0;');
    expect(app.mergeResultEditor.getValue()).toContain('// Old authentication flow');
    // 新增行也在
    expect(app.mergeResultEditor.getValue()).toContain('// Uses reduce for better readability');

    // 装饰包含新增（绿）与待移除删除（红）两种
    const classNames = (app.mergeResultEditor.__decorations || []).map(d => d.options.className);
    expect(classNames).toContain('diff-line-added');
    expect(classNames).toContain('diff-line-deleted');
  });

  it('编辑修改编辑器内容后自动重算差异并重建合并状态', async () => {
    const app = await createApp();

    // 把修改编辑器内容改为与原始一致
    app.modifiedEditor.setValue(app.originalEditor.getValue());
    await vi.advanceTimersByTimeAsync(600);

    expect(hasChanges(app.diffResult)).toBe(false);
    expect(app.mergeResultEditor.getValue()).toBe(app.originalEditor.getValue());
    // 无差异时不应有任何差异装饰
    expect(app.mergeResultEditor.__decorations || []).toHaveLength(0);
  });

  it('编辑原始编辑器内容后同样触发自动重算', async () => {
    const app = await createApp();

    app.originalEditor.setValue('const a = 1;');
    await vi.advanceTimersByTimeAsync(600);

    expect(hasChanges(app.diffResult)).toBe(true);
    // 合并栏包含修改编辑器的内容行
    expect(app.mergeResultEditor.getValue()).toContain('// Uses reduce for better readability');
  });

  it('计算差异按钮是明确的计算动作：立即重算并提示', async () => {
    const app = await createApp();

    app.modifiedEditor.setValue('const b = 2;');
    // 不等防抖，直接点击"计算差异"
    document.getElementById('recompute-btn').click();

    expect(hasChanges(app.diffResult)).toBe(true);
    // 新增行可见；删除行同样可见（标记为待移除）
    expect(app.mergeResultEditor.getValue()).toContain('const b = 2;');
    expect(app.mergeResultEditor.getValue()).toContain('let total = 0;');
    // 但最终合并结果只保留新增行（待移除的删除行被过滤）
    expect(app.extractFinalCode()).toBe('const b = 2;');
    expect(toastTexts().some(t => t.includes('差异已重新计算'))).toBe(true);
  });

  it('删除行可逐行保留：装饰变为已保留，并进入最终合并结果', async () => {
    const app = await createApp();

    const lineNumber = deletedLineNumber(app, '// Old authentication flow');
    expect(lineNumber).toBeGreaterThan(0);

    app.mergeResultEditor.__fireGlyphClick(lineNumber);
    const menu = document.querySelector('.line-action-menu');
    expect(menu).toBeTruthy();
    menu.querySelector('[data-action="keep"]').click();
    await vi.advanceTimersByTimeAsync(400);

    const diffEntry = app.diffResult.find(
      d => d.type === 'deleted' && d.content.includes('// Old authentication flow')
    );
    expect(diffEntry.retained).toBe(true);
    expect(diffEntry.removed).toBeFalsy();

    // 该行装饰变为"已保留"
    const kept = (app.mergeResultEditor.__decorations || []).find(
      d => d.options.className === 'diff-line-kept'
    );
    expect(kept).toBeTruthy();
    expect(kept.range.startLineNumber).toBe(lineNumber);

    // 最终合并结果包含被保留的删除行，不包含待移除的删除行
    const finalCode = app.extractFinalCode();
    expect(finalCode).toContain('// Old authentication flow');
    expect(finalCode).not.toContain('let total = 0;');
  });

  it('删除行可逐行移除：从合并栏消失', async () => {
    const app = await createApp();

    const lineNumber = deletedLineNumber(app, '// Old authentication flow');
    const before = app.mergeResultEditor.getValue().split('\n').length;

    app.mergeResultEditor.__fireGlyphClick(lineNumber);
    document.querySelector('.line-action-menu [data-action="remove"]').click();
    await vi.advanceTimersByTimeAsync(400);

    const diffEntry = app.diffResult.find(
      d => d.type === 'deleted' && d.content.includes('// Old authentication flow')
    );
    expect(diffEntry.removed).toBe(true);
    expect(app.mergeResultEditor.getValue()).not.toContain('// Old authentication flow');
    expect(app.mergeResultEditor.getValue().split('\n')).toHaveLength(before - 1);
  });

  it('新增行选择"使用原始版本"后从合并栏移除', async () => {
    const app = await createApp();

    const display = buildMergedLines(app.diffResult);
    const index = display.findIndex(
      l => l.diff.type === 'added' && l.content.includes('// Uses reduce')
    );
    const lineNumber = index + 1;
    expect(lineNumber).toBeGreaterThan(0);

    app.mergeResultEditor.__fireGlyphClick(lineNumber);
    document.querySelector('.line-action-menu [data-action="original"]').click();
    await vi.advanceTimersByTimeAsync(400);

    const diffEntry = app.diffResult.find(
      d => d.type === 'added' && d.content.includes('// Uses reduce')
    );
    expect(diffEntry.excluded).toBe(true);
    expect(app.mergeResultEditor.getValue()).not.toContain('// Uses reduce for better readability');
  });

  it('重复初始化不会重复创建编辑器', async () => {
    const app = await createApp();
    expect(monaco.editor.create).toHaveBeenCalledTimes(3);

    await app.init();
    await vi.advanceTimersByTimeAsync(1000);
    expect(monaco.editor.create).toHaveBeenCalledTimes(3);
  });

  it('确认合并：卡片展示最终代码（过滤待移除行），再次打开不重复建编辑器', async () => {
    const app = await createApp();

    document.getElementById('merge-btn').click();
    await vi.advanceTimersByTimeAsync(900);

    const card = document.getElementById('merge-result-card');
    expect(card.style.display).toBe('block');
    expect(monaco.editor.create).toHaveBeenCalledTimes(4);

    // 卡片内容：不含待移除删除行，包含新增行
    const cardCode = app.mergeResultCardEditor.getValue();
    expect(cardCode).not.toContain('let total = 0;');
    expect(cardCode).toContain('// Uses reduce for better readability');

    // 返回三栏页面
    app.hideMergeResultCard();
    expect(card.style.display).toBe('none');
    expect(document.querySelector('.editor-card').style.display).toBe('block');

    // 再次合并：复用同一个卡片编辑器
    document.getElementById('merge-btn').click();
    await vi.advanceTimersByTimeAsync(900);
    expect(card.style.display).toBe('block');
    expect(monaco.editor.create).toHaveBeenCalledTimes(4);
  });

  it('保留删除行后再次合并，该行进入合并结果卡片', async () => {
    const app = await createApp();

    const lineNumber = deletedLineNumber(app, '// Old authentication flow');
    app.mergeResultEditor.__fireGlyphClick(lineNumber);
    document.querySelector('.line-action-menu [data-action="keep"]').click();
    await vi.advanceTimersByTimeAsync(400);

    document.getElementById('merge-btn').click();
    await vi.advanceTimersByTimeAsync(900);

    expect(app.mergeResultCardEditor.getValue()).toContain('// Old authentication flow');
    expect(app.mergeResultCardEditor.getValue()).not.toContain('let total = 0;');
  });

  it('两段代码相同时点击合并：正常提示且不打开卡片', async () => {
    const app = await createApp();

    app.modifiedEditor.setValue(app.originalEditor.getValue());
    await vi.advanceTimersByTimeAsync(600);

    document.getElementById('merge-btn').click();
    await vi.advanceTimersByTimeAsync(900);

    expect(toastTexts().some(t => t.includes('没有需要合并的差异'))).toBe(true);
    expect(document.getElementById('merge-result-card').style.display).toBe('none');
  });

  it('编辑器尚未准备好时给出正常提示而不是报错', async () => {
    setupDom();
    const app = new DiffApp(); // 不推进定时器，编辑器尚未创建

    expect(app.recomputeDiff()).toBe(false);
    expect(toastTexts().some(t => t.includes('编辑器尚未准备好'))).toBe(true);

    // 推进初始化后应正常工作
    await vi.advanceTimersByTimeAsync(1000);
    expect(app.recomputeDiff()).toBe(true);
  });

  it('重置按钮：恢复示例代码并重建合并状态', async () => {
    const app = await createApp();

    // 先改掉内容
    app.modifiedEditor.setValue('const x = 1;');
    await vi.advanceTimersByTimeAsync(600);
    // 自动重算后：新增行可见，删除行同样可见（待移除）；最终结果为修改后的内容
    expect(app.mergeResultEditor.getValue()).toContain('const x = 1;');
    expect(app.mergeResultEditor.getValue()).toContain('let total = 0;');
    expect(app.extractFinalCode()).toBe('const x = 1;');

    document.getElementById('reset-btn').click();
    await vi.advanceTimersByTimeAsync(1200);

    expect(app.modifiedEditor.getValue()).toContain('// Uses reduce for better readability');
    expect(app.mergeResultEditor.getValue()).toContain('// Old authentication flow');
    expect(hasChanges(app.diffResult)).toBe(true);
    expect(toastTexts().some(t => t.includes('代码已重置'))).toBe(true);
  });

  it('接受当前版本：重建逐行状态，确认合并结果为原始代码全文', async () => {
    const app = await createApp();

    document.getElementById('accept-current-btn').click();
    await vi.advanceTimersByTimeAsync(400);

    const original = app.originalEditor.getValue();
    expect(app.mergeResultEditor.getValue()).toBe(original);
    // 所有行视为用户内容：无差异装饰、不过滤任何行
    expect(app.mergeResultEditor.__decorations || []).toHaveLength(0);
    expect(app.extractFinalCode()).toBe(original);

    // 确认合并放行，卡片内容为原始代码全文
    document.getElementById('merge-btn').click();
    await vi.advanceTimersByTimeAsync(900);
    expect(document.getElementById('merge-result-card').style.display).toBe('block');
    expect(app.mergeResultCardEditor.getValue()).toBe(original);
  });

  it('接受传入版本：重建逐行状态，确认合并结果为修改代码全文', async () => {
    const app = await createApp();

    document.getElementById('accept-incoming-btn').click();
    await vi.advanceTimersByTimeAsync(400);

    const modified = app.modifiedEditor.getValue();
    expect(app.mergeResultEditor.getValue()).toBe(modified);
    expect(app.extractFinalCode()).toBe(modified);

    document.getElementById('merge-btn').click();
    await vi.advanceTimersByTimeAsync(900);
    expect(document.getElementById('merge-result-card').style.display).toBe('block');
    expect(app.mergeResultCardEditor.getValue()).toBe(modified);
  });

  it('手动插入行：新行进入最终结果，待移除删除行仍被正确过滤', async () => {
    const app = await createApp();

    // 模拟用户在合并栏末尾回车并输入一行
    const lines = app.mergeResultEditor.getValue().split('\n');
    const lastLine = lines.length;
    app.mergeResultEditor.__type(lastLine, lines[lastLine - 1].length + 1, '\n// my manual line');
    await vi.advanceTimersByTimeAsync(400);

    // 合并栏：手动插入的行可见，待移除删除行也仍可见
    expect(app.mergeResultEditor.getValue()).toContain('// my manual line');
    expect(app.mergeResultEditor.getValue()).toContain('let total = 0;');

    // 最终结果：包含手动插入的行，仍过滤待移除删除行
    const finalCode = app.extractFinalCode();
    expect(finalCode).toContain('// my manual line');
    expect(finalCode).not.toContain('let total = 0;');
    expect(finalCode).not.toContain('// Old authentication flow');
    expect(finalCode).toContain('// Uses reduce for better readability');
  });

  it('手动删除未变更行：待移除删除行不错位，仍被正确过滤', async () => {
    const app = await createApp();

    // 删除前记录待移除装饰数量
    const pendingBefore = (app.mergeResultEditor.__decorations || [])
      .filter(d => d.options.className === 'diff-line-deleted').length;
    expect(pendingBefore).toBeGreaterThan(0);

    // 模拟用户手动删除第 1 行（未变更行 "function calculateTotal(items) {"）
    app.mergeResultEditor.__deleteLine(1);
    await vi.advanceTimersByTimeAsync(400);

    // 逐行状态随内容同步收缩：原第 2 行（待移除的 let total = 0;）现在是第 1 行，仍被过滤
    const finalCode = app.extractFinalCode();
    expect(finalCode).not.toContain('let total = 0;');
    expect(finalCode).not.toContain('// Old authentication flow');
    expect(finalCode).not.toContain('function calculateTotal(items) {');
    expect(finalCode).toContain('// Uses reduce for better readability');

    // 装饰同步漂移：待移除装饰数量不变，且第一个待移除装饰现在位于第 1 行
    const deletedDecs = (app.mergeResultEditor.__decorations || [])
      .filter(d => d.options.className === 'diff-line-deleted');
    expect(deletedDecs).toHaveLength(pendingBefore);
    expect(Math.min(...deletedDecs.map(d => d.range.startLineNumber))).toBe(1);
  });

  it('初始化等待期间并发调用 init 不会重复创建编辑器', async () => {
    const app = new DiffApp(); // 构造器已触发一次 init（等待中）

    // 等待期间多次并发调用
    const p1 = app.init();
    const p2 = app.init();
    const p3 = app.init();

    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all([p1, p2, p3]);

    expect(monaco.editor.create).toHaveBeenCalledTimes(3);
  });

  it('从合并结果卡片返回后：逐行状态保持，行操作与过滤仍正确', async () => {
    const app = await createApp();

    // 打开合并结果卡片再返回三栏页面
    document.getElementById('merge-btn').click();
    await vi.advanceTimersByTimeAsync(900);
    app.hideMergeResultCard();
    await vi.advanceTimersByTimeAsync(200);

    // 合并栏内容与过滤状态未受卡片往返影响
    expect(app.mergeResultEditor.getValue()).toContain('let total = 0;');
    expect(app.extractFinalCode()).not.toContain('let total = 0;');

    // 行操作仍可用：保留删除行后进入最终结果
    const lineNumber = deletedLineNumber(app, '// Old authentication flow');
    app.mergeResultEditor.__fireGlyphClick(lineNumber);
    document.querySelector('.line-action-menu [data-action="keep"]').click();
    await vi.advanceTimersByTimeAsync(400);

    expect(app.extractFinalCode()).toContain('// Old authentication flow');
    expect(app.extractFinalCode()).not.toContain('let total = 0;');
  });
});
