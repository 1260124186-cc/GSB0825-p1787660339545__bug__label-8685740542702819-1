// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
// monaco-editor 在测试环境由 vite.config.js 的 monaco-test-stub 插件重定向到此 stub
import { create as createEditorMock, editors, reset as resetMonacoStub } from './test/monaco-stub.js';

// 页面夹具：覆盖构造与事件绑定所需的全部元素
const FIXTURE = `
  <input type="checkbox" id="word-wrap-check" />
  <label class="checkbox-label"></label>
  <button id="reset-btn"></button>
  <button id="merge-btn"></button>
  <button id="accept-current-btn"></button>
  <button id="accept-incoming-btn"></button>
  <button id="accept-both-btn"></button>
  <button id="close-merge-result-card"></button>
  <div id="toast-container"></div>
  <div id="original-editor-container"></div>
  <div id="modified-editor-container"></div>
  <div id="merge-result-container"></div>
  <div id="merge-result-card-container"></div>
  <div id="result-pane"></div>
  <div id="merge-pane-title"></div>
  <div id="merge-result-card" style="display: none;"></div>
  <div class="three-way-editor-container"></div>
  <div class="editor-card"></div>
  <div class="loading-overlay"><div class="spinner"></div></div>
`;

// main.js 在模块加载时会自动 `new DiffApp()`；
// 此时 jsdom body 为空，构造器安全检查会直接返回（不启动初始化定时器）。
const { DiffApp } = await import('./main.js');

describe('DiffApp 初始化竞态：初始化等待期间离开页面 / HMR 热更新', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = FIXTURE;
    resetMonacoStub();
    // jsdom 未实现平滑滚动，stub 掉避免噪音
    window.scrollTo = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('初始化等待期间（800ms 内）不创建编辑器，等待结束后创建 3 个且容器各不相同', async () => {
    const app = new DiffApp();

    // 仍在模拟加载等待中
    expect(createEditorMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(createEditorMock).not.toHaveBeenCalled();

    // 等待结束，三个编辑器分别创建在三个不同容器上
    await vi.advanceTimersByTimeAsync(1200);
    expect(createEditorMock).toHaveBeenCalledTimes(3);
    const containerIds = createEditorMock.mock.calls.map(([el]) => el.id).sort();
    expect(containerIds).toEqual([
      'merge-result-container',
      'modified-editor-container',
      'original-editor-container'
    ]);

    app.destroy();
  });

  it('初始化尚未完成就离开（destroy）：旧实例无论再等多久都不会创建编辑器', async () => {
    const oldApp = new DiffApp();
    await vi.advanceTimersByTimeAsync(300); // 处于 800ms 等待期内
    expect(createEditorMock).not.toHaveBeenCalled();

    oldApp.destroy(); // 离开页面 / HMR dispose

    // 旧实例的等待定时器已被取消；即使时间继续流逝也不得继续初始化
    await vi.advanceTimersByTimeAsync(3000);
    expect(createEditorMock).not.toHaveBeenCalled();
    expect(oldApp.initialized).toBe(false);
  });

  it('离开后再返回（新实例接管）：新实例正常创建 3 个编辑器，旧实例不产生重复创建', async () => {
    // 旧实例初始化到一半时离开
    const oldApp = new DiffApp();
    await vi.advanceTimersByTimeAsync(400);
    oldApp.destroy();
    await vi.advanceTimersByTimeAsync(2000);
    expect(createEditorMock).not.toHaveBeenCalled();

    // 返回页面 / HMR 后新模块执行，新实例在同一组容器上初始化
    const newApp = new DiffApp();
    await vi.advanceTimersByTimeAsync(1200);

    // 恰好 3 个编辑器（全部来自新实例），旧实例没有在同一容器上重复创建
    expect(createEditorMock).toHaveBeenCalledTimes(3);
    const containerIds = createEditorMock.mock.calls.map(([el]) => el.id).sort();
    expect(containerIds).toEqual([
      'merge-result-container',
      'modified-editor-container',
      'original-editor-container'
    ]);

    newApp.destroy();
  });

  it('正常初始化后销毁会释放全部编辑器；重复销毁安全，且销毁后不再创建编辑器', async () => {
    const app = new DiffApp();
    await vi.advanceTimersByTimeAsync(1400);
    expect(createEditorMock).toHaveBeenCalledTimes(3);

    app.destroy();
    expect(editors).toHaveLength(3);
    expect(editors.every((e) => e.disposed)).toBe(true);

    // 重复销毁不抛错（HMR / 多次离开页面）
    expect(() => app.destroy()).not.toThrow();

    // 销毁后的实例即使有待触发的回调，也不会再创建编辑器
    await vi.advanceTimersByTimeAsync(2000);
    expect(createEditorMock).toHaveBeenCalledTimes(3);
  });

  it('销毁后再调用 initEditor / bindEvents 不会创建编辑器或绑定事件', async () => {
    const app = new DiffApp();
    app.destroy(); // 初始化尚未完成即离开

    // 守卫：已销毁实例直接返回
    app.initEditor();
    app.bindEvents();
    expect(createEditorMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2000);
    expect(createEditorMock).not.toHaveBeenCalled();
  });

  it('初始化完成后切页返回：旧实例点击监听已解绑，点击合并只触发新实例、不叠加创建', async () => {
    // 旧实例完成初始化后离开
    const oldApp = new DiffApp();
    await vi.advanceTimersByTimeAsync(1400);
    expect(createEditorMock).toHaveBeenCalledTimes(3);
    oldApp.destroy();

    // 返回页面 / HMR 后新实例在同一批 DOM 元素上初始化
    const newApp = new DiffApp();
    await vi.advanceTimersByTimeAsync(1400);
    expect(createEditorMock).toHaveBeenCalledTimes(6);

    // 用户点击「确认合并」：旧实例监听器应已随 abort 移除，只有新实例响应
    document.getElementById('merge-btn').click();
    await vi.advanceTimersByTimeAsync(1200);

    // 总共 7 个编辑器（旧 3 + 新 3 + 新实例的卡片编辑器 1）；
    // 旧实例没有创建卡片编辑器，证明旧点击处理未叠加触发
    expect(createEditorMock).toHaveBeenCalledTimes(7);
    expect(oldApp.mergeResultCardEditor).toBeNull();
    expect(newApp.mergeResultCardEditor).not.toBeNull();

    // 关闭卡片按钮由新实例绑定，点击可正常关闭卡片
    expect(document.getElementById('merge-result-card').style.display).toBe('block');
    document.getElementById('close-merge-result-card').click();
    expect(document.getElementById('merge-result-card').style.display).toBe('none');

    newApp.destroy();
  });

  it('重复点击合并/恢复/接受按钮不产生重复编辑器、不报错', async () => {
    const app = new DiffApp();
    await vi.advanceTimersByTimeAsync(1400);
    expect(createEditorMock).toHaveBeenCalledTimes(3);

    // 连点「确认合并」：按钮进入 loading 禁用态，延迟任务只应有一个；
    // 即使重复触发，卡片编辑器也只创建一次（后续走 setValue 分支）
    const mergeBtn = document.getElementById('merge-btn');
    mergeBtn.click();
    mergeBtn.click();
    mergeBtn.click();
    await vi.advanceTimersByTimeAsync(1200);
    const cardCalls = createEditorMock.mock.calls.filter(
      ([el]) => el.id === 'merge-result-card-container'
    );
    expect(cardCalls).toHaveLength(1);

    // 连点「恢复」：重置延迟任务不叠加，且不会新建编辑器
    const resetBtn = document.getElementById('reset-btn');
    resetBtn.click();
    resetBtn.click();
    await vi.advanceTimersByTimeAsync(800);
    expect(
      createEditorMock.mock.calls.filter(([el]) => el.id === 'merge-result-card-container')
    ).toHaveLength(1);

    // 连续点击三个接受按钮不抛错、不重建编辑器
    expect(() => {
      document.getElementById('accept-current-btn').click();
      document.getElementById('accept-incoming-btn').click();
      document.getElementById('accept-both-btn').click();
    }).not.toThrow();
    await vi.advanceTimersByTimeAsync(600);
    expect(createEditorMock).toHaveBeenCalledTimes(4);

    app.destroy();
  });

  it('手动清空合并结果不会被改回；确认合并接受空结果（卡片内容为空而非变更代码）', async () => {
    const app = new DiffApp();
    await vi.advanceTimersByTimeAsync(1400);

    const mergeEditor = app.mergeResultEditor;
    // 初始化后合并结果为非空的合并计划文本
    expect(mergeEditor.getValue()).not.toBe('');

    // 用户手动清空合并结果（setValue 触发内容变更回调）
    mergeEditor.setValue('');
    expect(mergeEditor.getValue()).toBe('');

    // 等待防抖刷新装饰：手动编辑路径只重算装饰，不得把内容写回合并计划
    await vi.advanceTimersByTimeAsync(500);
    expect(mergeEditor.getValue()).toBe('');
    expect(mergeEditor.setValue.mock.calls.at(-1)[0]).toBe('');

    // 确认合并：空字符串是合法结果，卡片编辑器内容必须为空，不得兜底为变更代码
    document.getElementById('merge-btn').click();
    await vi.advanceTimersByTimeAsync(1200);

    const cardCall = createEditorMock.mock.calls.find(
      ([el]) => el.id === 'merge-result-card-container'
    );
    expect(cardCall).toBeTruthy();
    expect(cardCall[1].value).toBe('');

    app.destroy();
  });
});
