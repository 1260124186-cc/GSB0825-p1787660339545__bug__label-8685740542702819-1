// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { monaco } from './monaco-stub.js';

// monaco 及其 worker 导入通过 vitest.config.js 的 resolve.alias 替换为测试桩。

// 三栏 + 合并卡片所需的最小 DOM 结构
function setupDom() {
  document.body.innerHTML = `
    <button id="reset-btn"></button>
    <button id="merge-btn"></button>
    <input type="checkbox" id="word-wrap-check" />
    <div class="editor-card">
      <div class="three-way-editor-container">
        <div id="original-editor-container"></div>
        <div class="result-pane" id="result-pane">
          <div class="merge-pane-title" id="merge-pane-title"></div>
          <button id="accept-current-btn"></button>
          <button id="accept-incoming-btn"></button>
          <button id="accept-both-btn"></button>
          <div id="merge-result-container"></div>
        </div>
        <div id="modified-editor-container"></div>
      </div>
      <div class="loading-overlay"></div>
    </div>
    <div class="merge-result-card" id="merge-result-card" style="display:none;">
      <button id="close-merge-result-card"></button>
      <div id="merge-result-card-container"></div>
    </div>
    <div id="toast-container"></div>
  `;
  // jsdom 未实现 window.scrollTo，桩掉以避免噪声
  window.scrollTo = () => {};
}

// 动态导入被测模块（在 mock 生效之后）
async function loadModule() {
  vi.resetModules();
  monaco.editor._reset();
  return import('../src/main.js');
}

// 创建并完成初始化一个 DiffApp（跳过 800ms 延时）
async function createInitializedApp(DiffApp) {
  vi.useFakeTimers();
  const app = new DiffApp();
  await vi.runOnlyPendingTimersAsync(); // 完成 init 的 await 延时
  await vi.runOnlyPendingTimersAsync(); // 完成 markDiffLines / _setMergeValue 的定时器
  vi.useRealTimers();
  return app;
}

// 通过真实 DOM 点击“确认合并”按钮，并推进其 800ms 延时与后续布局定时器
async function clickMergeButton() {
  vi.useFakeTimers();
  document.getElementById('merge-btn').click();
  await vi.runOnlyPendingTimersAsync(); // 合并的 800ms setTimeout
  await vi.runOnlyPendingTimersAsync(); // showMergeResultCard 的 layout/scroll 定时器
  vi.useRealTimers();
}

// 通过真实 DOM 点击“关闭结果卡片”按钮
async function clickCloseCardButton() {
  vi.useFakeTimers();
  document.getElementById('close-merge-result-card').click();
  await vi.runOnlyPendingTimersAsync(); // hideMergeResultCard 的 layout 定时器
  vi.useRealTimers();
}

// 读取结果卡片编辑器（真实展示给用户的合并结果）当前内容
function readResultCard(app) {
  return app.mergeResultCardEditor ? app.mergeResultCardEditor.getValue() : null;
}

// 点击某个候选行 glyph 弹出的菜单按钮（通过真实 DOM 交互）
function clickLineMenuAction(app, rowIndex, action) {
  app.mergeResultEditor._fireGlyphClick(rowIndex + 1);
  const menu = document.querySelector('.line-action-menu');
  if (!menu) return false;
  const btn = menu.querySelector(`[data-action="${action}"]`);
  if (!btn) return false;
  btn.click();
  return true;
}

let DiffApp;

beforeEach(async () => {
  setupDom();
  ({ DiffApp } = await loadModule());
});

describe('逐行选择后合并仍按选择生成结果', () => {
  it('移除某个新增行后合并，结果不包含该行', async () => {
    const app = await createInitializedApp(DiffApp);
    expect(app.isReady()).toBe(true);

    // 找到一个新增候选行并移除
    const addedRow = app.candidateRows.find((r) => r.type === 'added');
    expect(addedRow).toBeTruthy();
    app.applyLineAction(addedRow.index, 'remove');
    expect(app.candidateRows[addedRow.index].included).toBe(false);

    const mergedBefore = app.getMergedResult();
    expect(mergedBefore.split('\n')).not.toContain(addedRow.content);

    // 关键回归：合并时不应重算覆盖选择
    app.recomputeDiff({ silent: true });
    expect(app.candidateRows[addedRow.index].included).toBe(false);
    expect(app.getMergedResult()).toBe(mergedBefore);
  });

  it('保留某个被删除行（接受原始版本）后合并，结果包含该行', async () => {
    const app = await createInitializedApp(DiffApp);

    const deletedRow = app.candidateRows.find((r) => r.type === 'deleted');
    expect(deletedRow).toBeTruthy();
    app.applyLineAction(deletedRow.index, 'keep');
    expect(app.candidateRows[deletedRow.index].included).toBe(true);

    app.recomputeDiff({ silent: true }); // 合并前重算
    expect(app.candidateRows[deletedRow.index].included).toBe(true);
    expect(app.getMergedResult().split('\n')).toContain(deletedRow.content);
  });

  it('“接受当前”后合并：所有新增被移除、所有删除被保留', async () => {
    const app = await createInitializedApp(DiffApp);
    app.acceptCurrentChanges();

    app.recomputeDiff({ silent: true }); // 合并前重算不覆盖
    const kept = app.candidateRows;
    expect(kept.filter((r) => r.type === 'added').every((r) => !r.included)).toBe(true);
    expect(kept.filter((r) => r.type === 'deleted').every((r) => r.included)).toBe(true);

    // 结果应等于原始版本
    expect(app.getMergedResult()).toBe(app.originalEditor.getValue());
  });

  it('“接受传入”后合并：结果等于修改版本', async () => {
    const app = await createInitializedApp(DiffApp);
    app.acceptIncomingChanges();
    app.recomputeDiff({ silent: true });
    expect(app.getMergedResult()).toBe(app.modifiedEditor.getValue());
  });
});

describe('多次计算差异保持幂等且不覆盖选择', () => {
  it('源内容不变时多次 recomputeDiff 保留用户选择', async () => {
    const app = await createInitializedApp(DiffApp);
    const addedRow = app.candidateRows.find((r) => r.type === 'added');
    app.applyLineAction(addedRow.index, 'remove');

    const result1 = app.getMergedResult();
    app.recomputeDiff({ silent: true });
    app.recomputeDiff({ silent: true });
    const result2 = app.getMergedResult();

    expect(result2).toBe(result1);
    expect(app.candidateRows[addedRow.index].included).toBe(false);
  });

  it('force 重算会恢复默认选择', async () => {
    const app = await createInitializedApp(DiffApp);
    const addedRow = app.candidateRows.find((r) => r.type === 'added');
    app.applyLineAction(addedRow.index, 'remove');
    expect(app.candidateRows[addedRow.index].included).toBe(false);

    app.recomputeDiff({ silent: true, force: true });
    // 默认：新增行 included 恢复为 true
    expect(app.candidateRows[addedRow.index].included).toBe(true);
  });

  it('源内容变化后 recomputeDiff 重建候选行', async () => {
    const app = await createInitializedApp(DiffApp);
    app.modifiedEditor.setValue('completely\ndifferent\ncontent');
    const rebuilt = app.recomputeDiff({ silent: true });
    expect(rebuilt).toBe(true);
    expect(app.getMergedResult()).toBe('completely\ndifferent\ncontent');
  });
});

describe('页面返回 / 关闭卡片后再合并', () => {
  it('合并 -> 关闭卡片 -> 再合并，选择依然生效', async () => {
    const app = await createInitializedApp(DiffApp);
    const addedRow = app.candidateRows.find((r) => r.type === 'added');
    app.applyLineAction(addedRow.index, 'remove');
    const expected = app.getMergedResult();

    // 首次合并展示卡片
    vi.useFakeTimers();
    app.showMergeResultCard(app.getMergedResult());
    await vi.runOnlyPendingTimersAsync();
    expect(app.mergeResultCard.style.display).toBe('block');

    // 关闭卡片（页面返回三栏）
    app.hideMergeResultCard();
    await vi.runOnlyPendingTimersAsync();
    vi.useRealTimers();
    expect(app.editorCard.style.display).toBe('block');

    // 再次合并：选择仍然生效
    app.recomputeDiff({ silent: true });
    expect(app.getMergedResult()).toBe(expected);
    expect(app.candidateRows[addedRow.index].included).toBe(false);
  });
});

describe('生命周期防护：不重复初始化编辑器', () => {
  it('重复 init 不重复创建编辑器（实例保持不变）', async () => {
    const app = await createInitializedApp(DiffApp);
    expect(app.isReady()).toBe(true);
    const orig = app.originalEditor;
    const mod = app.modifiedEditor;
    const merge = app.mergeResultEditor;

    // 再次 init（模拟切换页面回来），不应重复创建，实例应保持同一引用
    await app.init();
    expect(app.originalEditor).toBe(orig);
    expect(app.modifiedEditor).toBe(mod);
    expect(app.mergeResultEditor).toBe(merge);

    // initEditor 本身也应幂等
    app.initEditor();
    expect(app.originalEditor).toBe(orig);
  });

  it('编辑器未就绪时关键操作给出提示而不崩溃', async () => {
    // 直接构造但不等待初始化完成
    const app = Object.create(DiffApp.prototype);
    app.originalEditor = null;
    app.modifiedEditor = null;
    app.mergeResultEditor = null;
    app._initialized = false;
    expect(app.isReady()).toBe(false);
    expect(() => app._ensureReady()).not.toThrow();
    expect(app._ensureReady()).toBe(false);
    // recompute 在未就绪时安全返回 false
    expect(app.recomputeDiff({ silent: true })).toBe(false);
  });
});

describe('glyph margin 点击触发行操作', () => {
  it('点击新增行的 glyph 打开菜单并可移除', async () => {
    const app = await createInitializedApp(DiffApp);
    const addedRow = app.candidateRows.find((r) => r.type === 'added');

    // 模拟点击该行的 glyph margin
    app.mergeResultEditor._fireGlyphClick(addedRow.index + 1);
    const menu = document.querySelector('.line-action-menu');
    expect(menu).toBeTruthy();

    // 点击“移除该新增”按钮
    const removeBtn = menu.querySelector('[data-action="remove"]');
    expect(removeBtn).toBeTruthy();
    removeBtn.click();
    expect(app.candidateRows[addedRow.index].included).toBe(false);
  });
});

describe('真实按钮点击的端到端回归（用户真实操作路径）', () => {
  it('逐行选择（菜单点击移除新增）后点“确认合并”，结果卡片不含该行', async () => {
    const app = await createInitializedApp(DiffApp);
    const addedRow = app.candidateRows.find((r) => r.type === 'added');
    expect(addedRow).toBeTruthy();

    // 通过 glyph 菜单真实点击“移除该新增”
    expect(clickLineMenuAction(app, addedRow.index, 'remove')).toBe(true);

    // 真实点击“确认合并”
    await clickMergeButton();

    // 断言：结果卡片可见，且展示内容不含被移除的新增行
    expect(app.mergeResultCard.style.display).toBe('block');
    const cardText = readResultCard(app);
    expect(cardText).not.toBeNull();
    expect(cardText.split('\n')).not.toContain(addedRow.content);
    // 结果卡片内容应与选择推导出的合并结果完全一致
    expect(cardText).toBe(app.getMergedResult());
  });

  it('点“接受当前”后点“确认合并”，结果卡片内容等于原始版本', async () => {
    const app = await createInitializedApp(DiffApp);

    // 真实点击“接受当前”
    document.getElementById('accept-current-btn').click();

    await clickMergeButton();

    expect(app.mergeResultCard.style.display).toBe('block');
    expect(readResultCard(app)).toBe(app.originalEditor.getValue());
  });

  it('点“接受传入”后点“确认合并”，结果卡片内容等于修改版本', async () => {
    const app = await createInitializedApp(DiffApp);

    document.getElementById('accept-incoming-btn').click();
    await clickMergeButton();

    expect(readResultCard(app)).toBe(app.modifiedEditor.getValue());
  });

  it('合并 → 点“关闭”按钮关卡片 → 再次“确认合并”，结果始终符合选择', async () => {
    const app = await createInitializedApp(DiffApp);

    // 选择：移除某个新增行
    const addedRow = app.candidateRows.find((r) => r.type === 'added');
    expect(clickLineMenuAction(app, addedRow.index, 'remove')).toBe(true);
    const expected = app.getMergedResult();

    // 第一次合并
    await clickMergeButton();
    expect(app.mergeResultCard.style.display).toBe('block');
    expect(readResultCard(app)).toBe(expected);

    // 真实点击“关闭”按钮
    await clickCloseCardButton();
    expect(app.mergeResultCard.style.display).toBe('none');
    expect(app.editorCard.style.display).toBe('block');

    // 第二次合并：结果仍符合之前的选择
    await clickMergeButton();
    expect(app.mergeResultCard.style.display).toBe('block');
    expect(app.candidateRows[addedRow.index].included).toBe(false);
    expect(readResultCard(app)).toBe(expected);
  });

  it('多次“确认合并”结果稳定：卡片内容每次都等于当前选择', async () => {
    const app = await createInitializedApp(DiffApp);

    // 选择：保留某个被删除行
    const deletedRow = app.candidateRows.find((r) => r.type === 'deleted');
    expect(clickLineMenuAction(app, deletedRow.index, 'keep')).toBe(true);
    const expected = app.getMergedResult();
    expect(expected.split('\n')).toContain(deletedRow.content);

    // 连续三次点击合并
    await clickMergeButton();
    const first = readResultCard(app);
    await clickMergeButton();
    const second = readResultCard(app);
    await clickMergeButton();
    const third = readResultCard(app);

    expect(first).toBe(expected);
    expect(second).toBe(expected);
    expect(third).toBe(expected);
  });

  it('在结果卡片打开状态下再次点“确认合并”，卡片内容随之更新', async () => {
    const app = await createInitializedApp(DiffApp);

    // 先合并一次（默认选择）
    await clickMergeButton();
    const before = readResultCard(app);

    // 卡片打开时“确认合并”按钮被隐藏，但仍可通过再次调用点击验证幂等
    // 这里模拟用户先关闭再改选择再合并的路径
    await clickCloseCardButton();
    const deletedRow = app.candidateRows.find((r) => r.type === 'deleted');
    expect(clickLineMenuAction(app, deletedRow.index, 'keep')).toBe(true);
    await clickMergeButton();
    const after = readResultCard(app);

    expect(after).not.toBe(before);
    expect(after.split('\n')).toContain(deletedRow.content);
    expect(after).toBe(app.getMergedResult());
  });
});
