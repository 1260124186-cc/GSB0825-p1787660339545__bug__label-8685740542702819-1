import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import {
  computeDiff,
  hasChanges,
  groupHunks,
  buildMergedLines,
  planToText
} from './diff.js';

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

// --- Utils: Toast System ---
class Toast {
  static container = document.getElementById('toast-container');

  static show(message, type = 'info') {
    // 安全检查：确保容器存在
    if (!this.container) {
      console.warn('Toast container not found');
      return;
    }

    // XSS防护：使用textContent而不是innerHTML
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;

    const content = document.createElement('div');
    content.className = 'toast-content';
    content.textContent = message; // 使用textContent防止XSS
    toast.appendChild(content);

    this.container.appendChild(toast);

    // Auto remove after 3 seconds
    const fadeOutTimer = setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateX(100%)';
      const removeTimer = setTimeout(() => {
        if (this.container && this.container.contains(toast)) {
          this.container.removeChild(toast);
        }
      }, 300);
      // 清理定时器引用
      toast._removeTimer = removeTimer;
    }, 3000);

    // 保存定时器引用以便清理
    toast._fadeOutTimer = fadeOutTimer;
  }

  static success(msg) { this.show(msg, 'success'); }
  static error(msg) { this.show(msg, 'error'); }
}

// --- Sample Data ---
const originalCode = `function calculateTotal(items) {
  let total = 0;
  for (let i = 0; i < items.length; i++) {
    total += items[i].price;
  }
  return total;
}

// Old authentication flow
function login(user, password) {
  if (user === 'admin' && password === '1234') {
    return true;
  }
  return false;
}`;

const modifiedCode = `function calculateTotal(items) {
  // Uses reduce for better readability
  return items.reduce((sum, item) => sum + item.price, 0);
}

// Updated authentication with hash
async function login(user, password) {
  const hash = await crypto.subtle.digest('SHA-256', password);
  // Verify against database...
  // TODO: Implement actual DB check
  return verifyUser(user, hash);
}`;

// --- App Logic ---
export class DiffApp {
  constructor() {
    this.originalEditor = null;
    this.modifiedEditor = null;
    this.mergeResultEditor = null;
    this.mergeResultCardEditor = null; // 单独卡片页面的编辑器
    this.diffResult = []; // 存储差异结果
    this.hunkBlocks = []; // 差异块（hunk）列表，新增/删除行按块归组
    this.hunkStates = new Map(); // 每个差异块的选择：'modified' | 'original'
    this.mergedPlan = []; // 合并结果行计划，与合并编辑器物理行 1:1 对应
    this.initialized = false; // 防止重复初始化编辑器
    this._glyphMarginClickBound = false; // glyph margin 点击事件只绑定一次
    this._diffDecorations = []; // 当前差异装饰器
    this._recomputeTimer = null; // 源码变更后重新计算差异的防抖定时器
    this._refreshDecorTimer = null; // 手动编辑后刷新装饰的防抖定时器
    this._destroyed = false; // 实例是否已销毁；销毁为终态，异步初始化不得再创建编辑器
    this._initToken = 0; // 初始化代号：每次 init 递增、destroy 作废，用于取消过期的异步初始化
    this._initWaitTimer = null; // 初始化等待定时器（模拟资源加载），销毁时清除以取消等待
    this._abort = new AbortController(); // 页面事件统一用其 signal 绑定；destroy 时 abort 一次性全部解绑，切页/HMR 后旧监听不残留、不叠加
    this._resetTimer = null; // 「恢复」按钮的延迟任务
    this._mergeTimer = null; // 「确认合并」按钮的延迟任务
    this._hideLoadingTimer = null; // 加载遮罩移除延时
    this._menuBindTimer = null; // 行操作菜单「点击外部关闭」的绑定延时
    this.originalContainer = document.getElementById('original-editor-container');
    this.modifiedContainer = document.getElementById('modified-editor-container');
    this.mergeResultContainer = document.getElementById('merge-result-container');
    this.mergeResultCardContainer = document.getElementById('merge-result-card-container');
    this.resultPane = document.getElementById('result-pane');
    this.mergePaneTitle = document.getElementById('merge-pane-title');
    this.mergeResultCard = document.getElementById('merge-result-card');
    this.threeWayContainer = document.querySelector('.three-way-editor-container');
    this.editorCard = document.querySelector('.editor-card');
    this.wordWrapCheck = document.getElementById('word-wrap-check');
    this.wordWrapLabel = this.wordWrapCheck ? this.wordWrapCheck.closest('.checkbox-label') : null;
    this.mergeBtn = document.getElementById('merge-btn');
    this.loadingOverlay = document.querySelector('.loading-overlay');

    // 安全检查：确保容器存在
    if (!this.originalContainer || !this.modifiedContainer || !this.mergeResultContainer) {
      console.error('Editor containers not found');
      Toast.error('编辑器容器未找到');
      return;
    }

    this.init();
  }

  // 清理资源方法
  destroy() {
    // 标记实例已销毁并作废任何进行中的异步初始化：
    // 1) 等待中的 init 定时器直接清除，回调不再执行；
    // 2) 即使回调已进入微任务队列，init 中的代号/销毁校验也会中止后续创建。
    // 保证「初始化等待期间离开页面 / HMR 热更新」后旧实例不会再在同一容器上创建 Monaco。
    this._destroyed = true;
    this._initToken++;

    // 取消所有延迟任务：初始化等待、差异重算/装饰刷新防抖、恢复/合并按钮、遮罩与菜单延时，
    // 避免销毁后的回调继续 setValue / 创建编辑器 / 弹出提示
    [
      this._initWaitTimer,
      this._recomputeTimer,
      this._refreshDecorTimer,
      this._resetTimer,
      this._mergeTimer,
      this._hideLoadingTimer,
      this._menuBindTimer
    ].forEach((timer) => {
      if (timer) clearTimeout(timer);
    });
    this._initWaitTimer = null;
    this._recomputeTimer = null;
    this._refreshDecorTimer = null;
    this._resetTimer = null;
    this._mergeTimer = null;
    this._hideLoadingTimer = null;
    this._menuBindTimer = null;

    // 解绑所有页面事件（按钮点击、window resize、document 点击等）：
    // abort 会移除通过该 signal 注册的全部监听器，切页/HMR 后旧处理函数不再叠加触发
    try {
      this._abort.abort();
    } catch (e) {
      /* AbortController 不可用时忽略 */
    }

    // 关闭可能残留的行操作菜单
    const existingMenu = document.querySelector('.line-action-menu');
    if (existingMenu && existingMenu.parentNode) {
      existingMenu.parentNode.removeChild(existingMenu);
    }

    if (this.originalEditor) {
      this.originalEditor.dispose();
      this.originalEditor = null;
    }

    if (this.modifiedEditor) {
      this.modifiedEditor.dispose();
      this.modifiedEditor = null;
    }

    if (this.mergeResultEditor) {
      this.mergeResultEditor.dispose();
      this.mergeResultEditor = null;
    }

    if (this.mergeResultCardEditor) {
      this.mergeResultCardEditor.dispose();
      this.mergeResultCardEditor = null;
    }

    // 重置运行时状态。注意：销毁为终态（_destroyed 保持 true），
    // 不在同一实例上重新初始化；HMR / 返回页面时由新实例接管容器。
    this.initialized = false;
    this._glyphMarginClickBound = false;
    this._diffDecorations = [];
    this.mergedPlan = [];
    this.hunkBlocks = [];
    this.hunkStates = new Map();
  }

  async init() {
    // 每次初始化领取一个代号；destroy() 会使代号失效，
    // 保证「等待期间离开页面 / HMR 热更新」后旧初始化流程中止，不再创建编辑器。
    const token = ++this._initToken;
    try {
      // 模拟资源加载等待；定时器保存在实例上，destroy() 会清除它，使等待可取消
      await new Promise((resolve) => {
        this._initWaitTimer = setTimeout(resolve, 800);
      });
      this._initWaitTimer = null;

      // 等待期间实例已被销毁（页面离开 / 热更新）：直接中止，不得操作容器或创建编辑器
      if (this._destroyed || token !== this._initToken) return;

      this.initEditor();

      // 编辑器创建后若实例随即被销毁，也不再绑定事件 / 操作 DOM
      if (this._destroyed || token !== this._initToken) return;

      this.bindEvents();
      this.hideLoading();
      Toast.success('编辑器资源加载完成');
    } catch (e) {
      if (this._destroyed) return;
      console.error(e);
      Toast.error('初始化失败，请检查控制台');
    }
  }

  initEditor() {
    // 防止重复初始化：已初始化或已销毁（离开页面 / HMR 热更新）的实例不得再创建编辑器
    if (this.initialized || this._destroyed) return;

    // Clean up loading overlay text
    if (this.loadingOverlay) this.loadingOverlay.style.display = 'none';

    // 创建原始代码编辑器
    this.originalEditor = monaco.editor.create(this.originalContainer, {
      value: originalCode,
      language: 'javascript',
      theme: 'vs',
      readOnly: false,
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontFamily: 'Menlo, Monaco, "Courier New", monospace',
      fontSize: 14,
      lineHeight: 24,
      padding: { top: 16, bottom: 16 },
      wordWrap: 'off'
    });

    // 创建变更代码编辑器
    this.modifiedEditor = monaco.editor.create(this.modifiedContainer, {
      value: modifiedCode,
      language: 'javascript',
      theme: 'vs',
      readOnly: false,
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontFamily: 'Menlo, Monaco, "Courier New", monospace',
      fontSize: 14,
      lineHeight: 24,
      padding: { top: 16, bottom: 16 },
      wordWrap: 'off'
    });

    this.mergeResultEditor = monaco.editor.create(this.mergeResultContainer, {
      value: '',
      language: 'javascript',
      theme: 'vs',
      readOnly: false,
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontFamily: 'Menlo, Monaco, "Courier New", monospace',
      fontSize: 14,
      lineHeight: 24,
      padding: { top: 16, bottom: 16 },
      wordWrap: 'off',
      glyphMargin: true, // 启用 glyph margin 用于显示操作按钮
      lineNumbers: 'on',
      renderLineHighlight: 'all'
    });

    this.initialized = true;

    // 显示合并结果栏（默认显示）
    if (this.resultPane) {
      this.resultPane.style.display = 'flex';
    }
    if (this.mergePaneTitle) {
      this.mergePaneTitle.style.display = 'flex';
    }

    // 源码编辑器内容变化时，防抖重新计算差异并重建合并计划
    const scheduleRecompute = () => {
      clearTimeout(this._recomputeTimer);
      this._recomputeTimer = setTimeout(() => {
        this.recomputeDiff({ silent: true });
      }, 400);
    };
    this.originalEditor.onDidChangeModelContent(scheduleRecompute);
    this.modifiedEditor.onDidChangeModelContent(scheduleRecompute);

    // 合并结果编辑器内容变化时刷新标记：
    // - 若内容仍与合并计划一致（程序化渲染），直接按计划渲染装饰；
    // - 若内容被手动修改，则按「原始 vs 当前结果」重新推导装饰，避免行号错位。
    this.mergeResultEditor.onDidChangeModelContent(() => {
      clearTimeout(this._refreshDecorTimer);
      this._refreshDecorTimer = setTimeout(() => {
        this.refreshMergeDecorations();
      }, 300);
    });

    // glyph margin 点击事件在编辑器创建后立即绑定（每个编辑器实例只绑一次）
    this.bindGlyphMarginClick();

    // 首次计算差异并渲染合并结果
    this.recomputeDiff({ silent: true });

    // 同步滚动
    this.syncEditorScroll();
  }

  // 绑定 glyph margin 点击（重复调用安全）
  bindGlyphMarginClick() {
    if (!this.mergeResultEditor || this._glyphMarginClickBound) return;
    this.mergeResultEditor.onMouseDown((e) => {
      if (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN && e.target.position) {
        this.handleLineAction(e.target.position.lineNumber);
      }
    });
    this._glyphMarginClickBound = true;
  }

  // 编辑器是否全部就绪
  isReady() {
    return !!(this.originalEditor && this.modifiedEditor && this.mergeResultEditor);
  }

  // 安全读取编辑器内容
  getEditorValue(editor) {
    try {
      return editor && typeof editor.getValue === 'function' ? (editor.getValue() ?? '') : '';
    } catch (e) {
      console.error('Failed to read editor value:', e);
      return '';
    }
  }

  // 重新计算差异并重建合并计划
  recomputeDiff(options = {}) {
    const { silent = false } = options;

    if (!this.isReady()) {
      if (!silent) Toast.show('编辑器尚未准备好，请稍候', 'info');
      return false;
    }

    const original = this.getEditorValue(this.originalEditor);
    const modified = this.getEditorValue(this.modifiedEditor);

    this.diffResult = computeDiff(original, modified);
    this.hunkBlocks = groupHunks(this.diffResult);
    this.hunkStates = new Map();
    this.renderMergePlan();

    if (!silent && !hasChanges(this.diffResult)) {
      Toast.show('两段代码完全相同，没有差异', 'info');
    }
    return true;
  }

  // 根据差异块与用户选择构建合并计划，并同步到合并结果编辑器
  renderMergePlan() {
    if (!this.mergeResultEditor) return;

    this.mergedPlan = buildMergedLines(this.hunkBlocks, this.hunkStates);
    const text = planToText(this.mergedPlan);

    const model = this.mergeResultEditor.getModel();
    if (model && this.mergeResultEditor.getValue() !== text) {
      this.mergeResultEditor.setValue(text);
    }
    this.renderDecorations();
  }

  // 依据合并计划 1:1 渲染行装饰（计划第 i 项对应编辑器第 i+1 行，行号不会错位）
  renderDecorations() {
    if (!this.mergeResultEditor) return;
    const model = this.mergeResultEditor.getModel();
    if (!model) return;

    const decorations = [];
    const lineCount = model.getLineCount();

    this.mergedPlan.forEach((line, index) => {
      if (line.kind === 'unchanged') return;
      const lineNumber = index + 1;
      if (lineNumber > lineCount) return; // 内容为空或行数不足时安全跳过

      const isAdded = line.kind === 'added';
      decorations.push({
        range: new monaco.Range(lineNumber, 1, lineNumber, model.getLineLength(lineNumber) + 1),
        options: {
          isWholeLine: true,
          className: isAdded ? 'diff-line-added' : 'diff-line-deleted',
          glyphMarginClassName: isAdded ? 'diff-glyph-added' : 'diff-glyph-deleted',
          glyphMarginHoverMessage: {
            value: isAdded
              ? '新增/修改的行 - 点击左侧按钮选择使用原始或修改版本'
              : '待删除的行 - 点击左侧按钮选择保留或删除'
          },
          minimap: {
            color: { id: isAdded ? 'minimap.diffLineAdded' : 'minimap.diffLineDeleted' },
            position: 1
          },
          overviewRuler: {
            color: { id: isAdded ? 'editorOverviewRuler.addedForeground' : 'editorOverviewRuler.deletedForeground' },
            position: 1
          }
        }
      });
    });

    this._diffDecorations = this.mergeResultEditor.deltaDecorations(this._diffDecorations || [], decorations);
  }

  // 合并结果内容变化后的装饰刷新（兼容手动编辑）
  refreshMergeDecorations() {
    if (!this.isReady()) return;
    try {
      const planText = planToText(this.mergedPlan);
      if (this.mergeResultEditor.getValue() === planText) {
        // 内容仍与计划一致，直接按计划渲染
        this.renderDecorations();
        return;
      }

      // 手动编辑过：以「原始代码 vs 当前合并结果」重新推导。
      // 结果中只可能包含新增行（绿色），被删除的行不在结果中，无法挂装饰。
      const original = this.getEditorValue(this.originalEditor);
      const result = this.getEditorValue(this.mergeResultEditor);
      const diff = computeDiff(original, result);
      const blocks = groupHunks(diff);
      const plan = [];

      for (const block of blocks) {
        if (block.type === 'context') {
          plan.push({ content: block.entry.content, kind: 'unchanged', hunkId: null });
        } else {
          for (const entry of block.adds) {
            plan.push({ content: entry.content, kind: 'added', hunkId: block.id });
          }
        }
      }

      this.diffResult = diff;
      this.hunkBlocks = blocks;
      this.hunkStates = new Map();
      this.mergedPlan = plan;
      this.renderDecorations();
    } catch (e) {
      console.error('Failed to refresh merge decorations:', e);
    }
  }

  // 处理行级别的操作（glyph margin 点击）
  handleLineAction(lineNumber) {
    if (!this.mergeResultEditor) return;

    // 合并计划与编辑器物理行 1:1 对应，直接按行号取计划项
    const entry = this.mergedPlan[lineNumber - 1];
    if (!entry || entry.kind === 'unchanged' || entry.hunkId === null) return;

    const hunk = this.hunkBlocks.find((b) => b.type === 'hunk' && b.id === entry.hunkId);
    if (!hunk) return;

    // 显示操作菜单
    this.showLineActionMenu(lineNumber, entry, hunk);
  }

  // 显示行操作菜单
  showLineActionMenu(lineNumber, entry, hunk) {
    if (!this.mergeResultEditor) return;

    // 移除已存在的菜单
    const existingMenu = document.querySelector('.line-action-menu');
    if (existingMenu && existingMenu.parentNode) {
      existingMenu.parentNode.removeChild(existingMenu);
    }

    // 创建操作菜单
    const menu = document.createElement('div');
    menu.className = 'line-action-menu';
    menu.innerHTML = `
      <button class="line-action-btn accept-original" data-action="original">使用原始版本</button>
      <button class="line-action-btn accept-modified" data-action="modified">使用修改版本</button>
      ${entry.kind === 'deleted' ? '<button class="line-action-btn remove-line" data-action="remove">删除此行</button>' : ''}
    `;

    // 获取行位置
    const position = this.mergeResultEditor.getScrolledVisiblePosition({ lineNumber, column: 1 });
    if (!position) return;

    const editorDom = this.mergeResultEditor.getDomNode();
    if (!editorDom) return;
    const editorRect = editorDom.getBoundingClientRect();
    const lineHeight = this.mergeResultEditor.getOption(monaco.editor.EditorOption.lineHeight);

    menu.style.position = 'fixed';
    menu.style.top = `${editorRect.top + position.top + lineHeight}px`;
    menu.style.left = `${editorRect.left + position.left}px`;
    menu.style.zIndex = '10000';

    document.body.appendChild(menu);

    // 绑定点击事件
    menu.querySelectorAll('.line-action-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const action = btn.dataset.action;
        this.applyLineAction(hunk, action);
        if (menu.parentNode) {
          menu.parentNode.removeChild(menu);
        }
      });
    });

    // 点击外部关闭菜单
    const closeMenu = (e) => {
      if (!menu.contains(e.target)) {
        if (menu.parentNode) {
          menu.parentNode.removeChild(menu);
        }
        document.removeEventListener('click', closeMenu);
      }
    };
    if (this._menuBindTimer) clearTimeout(this._menuBindTimer);
    this._menuBindTimer = setTimeout(() => {
      this._menuBindTimer = null;
      document.addEventListener('click', closeMenu, { signal: this._abort.signal });
    }, 100);
  }

  // 应用行操作：切换整个差异块的选择，然后按计划重建合并结果
  applyLineAction(hunk, action) {
    if (!this.mergeResultEditor || !hunk) return;

    if (!this.hunkStates) this.hunkStates = new Map();

    if (action === 'original') {
      // 使用原始版本：修改块切换为原始行（纯新增块的原始行为空，即移除新增行）
      this.hunkStates.set(hunk.id, 'original');
    } else {
      // 使用修改版本 / 删除此行：切换为修改行（纯删除块的修改行为空，即接受删除）
      this.hunkStates.set(hunk.id, 'modified');
    }

    this.renderMergePlan();

    const message = action === 'original'
      ? '已使用原始版本'
      : action === 'remove'
        ? '已删除此行'
        : '已使用修改版本';
    Toast.success(message);
  }

  // 同步两个编辑器的滚动
  syncEditorScroll() {
    if (!this.originalEditor || !this.modifiedEditor) return;

    this.originalEditor.onDidScrollChange((e) => {
      if (this.modifiedEditor) {
        this.modifiedEditor.setScrollTop(e.scrollTop);
        this.modifiedEditor.setScrollLeft(e.scrollLeft);
      }
      if (this.mergeResultEditor) {
        this.mergeResultEditor.setScrollTop(e.scrollTop);
        this.mergeResultEditor.setScrollLeft(e.scrollLeft);
      }
    });

    this.modifiedEditor.onDidScrollChange((e) => {
      if (this.originalEditor) {
        this.originalEditor.setScrollTop(e.scrollTop);
        this.originalEditor.setScrollLeft(e.scrollLeft);
      }
      if (this.mergeResultEditor) {
        this.mergeResultEditor.setScrollTop(e.scrollTop);
        this.mergeResultEditor.setScrollLeft(e.scrollLeft);
      }
    });
  }

  bindEvents() {
    // 已销毁实例不再绑定事件
    if (this._destroyed) return;
    // 安全检查：确保编辑器已初始化
    if (!this.originalEditor || !this.modifiedEditor) {
      console.error('Editors not initialized');
      return;
    }

    // 1. Inline Diff Toggle (三栏布局下暂时禁用)
    const inlineCheck = document.getElementById('inline-diff-check');
    if (!inlineCheck) {
      console.warn('Inline diff checkbox not found');
    }

    // 2. Word Wrap Toggle
    const wrapCheck = document.getElementById('word-wrap-check');
    if (!wrapCheck) {
      console.warn('Word wrap checkbox not found');
    } else {
    wrapCheck.addEventListener('change', (e) => {
      const state = e.target.checked ? 'on' : 'off';
        try {
          this.originalEditor.updateOptions({ wordWrap: state });
          this.modifiedEditor.updateOptions({ wordWrap: state });
          if (this.mergeResultEditor) {
            this.mergeResultEditor.updateOptions({ wordWrap: state });
          }
          Toast.show(e.target.checked ? '已启用自动换行' : '已禁用自动换行', 'info');
        } catch (error) {
          console.error('Error updating word wrap:', error);
          Toast.error('更新自动换行设置失败');
        }
      }, { signal: this._abort.signal });
    }

    // 3. Header Navigation Items
    const navItems = document.querySelectorAll('.nav-item');
    navItems.forEach(item => {
      item.addEventListener('click', (e) => {
        e.preventDefault();
        if (!item.classList.contains('active')) {
          Toast.show('功能正在开发中', 'info');
        }
      }, { signal: this._abort.signal });
    });


    // 7. User Actions
    const userActions = document.querySelector('.user-actions');
    if (userActions) {
      userActions.addEventListener('click', () => {
        Toast.show('功能正在开发中', 'info');
      }, { signal: this._abort.signal });
    }

    // 8. Reset Button
    const resetBtn = document.getElementById('reset-btn');
    if (!resetBtn) {
      console.warn('Reset button not found');
    } else {
    resetBtn.addEventListener('click', () => {
        if (!this.isReady()) {
          Toast.show('编辑器尚未准备好，请稍候', 'info');
          return;
        }

      // Add loading effect
        resetBtn.disabled = true;
      resetBtn.classList.add('loading');
        const originalHTML = resetBtn.innerHTML;
        // 使用textContent和createElement而不是innerHTML
        resetBtn.textContent = '';
        const spinner = document.createElement('span');
        spinner.className = 'spinner';
        spinner.style.cssText = 'width:16px;height:16px;border-width:2px;border-top-color:white;display:inline-block;margin-right:4px;';
        resetBtn.appendChild(spinner);
        resetBtn.appendChild(document.createTextNode(' 恢复中...'));

        if (this._resetTimer) clearTimeout(this._resetTimer);
        this._resetTimer = setTimeout(() => {
          this._resetTimer = null;
          try {
            // 重置代码到初始状态（内容监听会防抖重算，这里显式重算保证立即生效）
            this.originalEditor.setValue(originalCode);
            this.modifiedEditor.setValue(modifiedCode);
            // 重新计算差异并重建合并计划
            this.recomputeDiff({ silent: true });

            // 关闭单独的合并结果卡片页面
            this.hideMergeResultCard();

        // Restore button
            resetBtn.disabled = false;
            resetBtn.classList.remove('loading');
            resetBtn.innerHTML = originalHTML;
            Toast.success('代码已重置');
          } catch (error) {
            console.error('Error resetting code:', error);
            Toast.error('重置代码失败');
            resetBtn.disabled = false;
        resetBtn.classList.remove('loading');
        resetBtn.innerHTML = originalHTML;
          }
      }, 500);
    }, { signal: this._abort.signal });
    }

    // 9. Merge Button (Simulation)
    const mergeBtn = document.getElementById('merge-btn');
    if (!mergeBtn) {
      console.warn('Merge button not found');
    } else {
    mergeBtn.addEventListener('click', () => {
        if (!this.isReady()) {
          Toast.show('编辑器尚未准备好，请稍候', 'info');
          return;
        }

        // Add loading state
        mergeBtn.disabled = true;
        mergeBtn.classList.add('loading');
        const originalHTML = mergeBtn.innerHTML;
        // 使用textContent和createElement而不是innerHTML
        mergeBtn.textContent = '';
        const spinner = document.createElement('span');
        spinner.className = 'spinner';
        spinner.style.cssText = 'width:16px;height:16px;border-width:2px;border-top-color:white;display:inline-block;margin-right:4px;';
        mergeBtn.appendChild(spinner);
        mergeBtn.appendChild(document.createTextNode(' 合并中...'));

        if (this._mergeTimer) clearTimeout(this._mergeTimer);
        this._mergeTimer = setTimeout(() => {
          this._mergeTimer = null;
          try {
            // 获取合并结果编辑器中的代码。
            // 注意：空字符串是合法的合并结果（用户手动清空），不得用 || 兜底为变更代码
            const mergedCode = this.getEditorValue(this.mergeResultEditor);
            console.log('Merged Content:', mergedCode);

            // 显示单独的合并结果卡片页面
            this.showMergeResultCard(mergedCode);

            // Restore button
            mergeBtn.disabled = false;
            mergeBtn.classList.remove('loading');
            mergeBtn.innerHTML = originalHTML;
            if (!hasChanges(this.diffResult)) {
              Toast.show('两段代码没有差异，已展示当前内容', 'info');
            } else {
              Toast.success('合并成功');
            }
          } catch (error) {
            console.error('Error merging code:', error);
            Toast.error('合并失败');
            mergeBtn.disabled = false;
            mergeBtn.classList.remove('loading');
            mergeBtn.innerHTML = originalHTML;
          }
        }, 800);
      }, { signal: this._abort.signal });
    }

    // 10. Window Resize (handled by automaticLayout: true, but good practice to ensure)
    let resizeTimer = null;
    const handleResize = () => {
      if (resizeTimer) {
        clearTimeout(resizeTimer);
      }
      // 防抖处理，避免频繁调用
      resizeTimer = setTimeout(() => {
        try {
          if (this.originalEditor) this.originalEditor.layout();
          if (this.modifiedEditor) this.modifiedEditor.layout();
          if (this.mergeResultEditor) this.mergeResultEditor.layout();
        } catch (error) {
          console.error('Error resizing editor:', error);
        }
      }, 150);
    };

    window.addEventListener('resize', handleResize, { signal: this._abort.signal });

    // 12. 合并操作按钮
    const acceptCurrentBtn = document.getElementById('accept-current-btn');
    const acceptIncomingBtn = document.getElementById('accept-incoming-btn');
    const acceptBothBtn = document.getElementById('accept-both-btn');

    if (acceptCurrentBtn) {
      acceptCurrentBtn.addEventListener('click', () => {
        this.acceptCurrentChanges();
      }, { signal: this._abort.signal });
    }

    if (acceptIncomingBtn) {
      acceptIncomingBtn.addEventListener('click', () => {
        this.acceptIncomingChanges();
      }, { signal: this._abort.signal });
    }

    if (acceptBothBtn) {
      acceptBothBtn.addEventListener('click', () => {
        this.acceptBothChanges();
      }, { signal: this._abort.signal });
    }

    // 13. 关闭合并结果卡片按钮。
    // 绑定收编到实例事件中：destroy/HMR 时随 signal 自动解绑，
    // 避免旧模块的监听器残留在按钮上叠加触发已销毁实例
    const closeCardBtn = document.getElementById('close-merge-result-card');
    if (closeCardBtn) {
      closeCardBtn.addEventListener('click', () => {
        this.hideMergeResultCard();
      }, { signal: this._abort.signal });
    }
  }

  // 基于当前两侧代码重建差异块，并将所有差异块设置为同一选择
  resolveAllHunks(state, successMessage) {
    if (!this.isReady()) {
      Toast.show('编辑器尚未准备好，请稍候', 'info');
      return;
    }

    const original = this.getEditorValue(this.originalEditor);
    const modified = this.getEditorValue(this.modifiedEditor);
    this.diffResult = computeDiff(original, modified);
    this.hunkBlocks = groupHunks(this.diffResult);

    this.hunkStates = new Map();
    for (const block of this.hunkBlocks) {
      if (block.type === 'hunk') {
        this.hunkStates.set(block.id, state);
      }
    }

    this.renderMergePlan();
    Toast.success(successMessage);
  }

  // 接受当前更改（所有差异块使用原始版本，结果与原始代码一致）
  acceptCurrentChanges() {
    this.resolveAllHunks('original', '已接受当前更改');
  }

  // 接受传入更改（所有差异块使用修改版本，结果与修改后代码一致）
  acceptIncomingChanges() {
    this.resolveAllHunks('modified', '已接受传入更改');
  }

  // 接受两者（保留两个版本，用注释分隔，供手动调整）
  acceptBothChanges() {
    if (!this.isReady()) {
      Toast.show('编辑器尚未准备好，请稍候', 'info');
      return;
    }

    const currentCode = this.getEditorValue(this.originalEditor);
    const incomingCode = this.getEditorValue(this.modifiedEditor);

    const mergedCode = `// ========== 当前版本 (Current) ==========\n${currentCode}\n\n// ========== 传入版本 (Incoming) ==========\n${incomingCode}\n\n// ========== 请手动选择需要的代码 ==========`;
    this.mergeResultEditor.setValue(mergedCode);
    // 内容变化监听会自动按「原始 vs 当前结果」刷新差异标记

    // 聚焦到编辑器
    this.mergeResultEditor.focus();
    Toast.success('已接受两者，请手动调整合并结果');
  }

  hideLoading() {
    if (this.loadingOverlay) {
      this.loadingOverlay.style.opacity = '0';
      if (this._hideLoadingTimer) clearTimeout(this._hideLoadingTimer);
      this._hideLoadingTimer = setTimeout(() => {
        this._hideLoadingTimer = null;
        if (this.loadingOverlay) this.loadingOverlay.remove();
      }, 500);
    }
  }

  showMergeResult(mergedCode) {
    if (!this.mergeResultContainer || !this.resultPane || !this.mergePaneTitle) {
      console.warn('Merge result elements not found');
      return;
    }

    // 编辑器统一在 initEditor 中创建，这里只更新内容，避免重复初始化
    if (!this.mergeResultEditor) {
      console.warn('Merge result editor not initialized yet');
      return;
    }
    this.mergeResultEditor.setValue(mergedCode ?? '');

    // 显示中间栏（合并结果）
    this.resultPane.style.display = 'flex';
    this.mergePaneTitle.style.display = 'flex';

    // 重新布局编辑器
    setTimeout(() => {
      if (this.originalEditor) this.originalEditor.layout();
      if (this.modifiedEditor) this.modifiedEditor.layout();
      if (this.mergeResultEditor) this.mergeResultEditor.layout();
    }, 100);
  }

  hideMergeResult() {
    if (this.resultPane && this.resultPane.style.display !== 'none') {
      // 隐藏中间栏
      this.resultPane.style.display = 'none';
      if (this.mergePaneTitle) {
        this.mergePaneTitle.style.display = 'none';
      }

      // 重新布局编辑器
      setTimeout(() => {
        if (this.originalEditor) this.originalEditor.layout();
        if (this.modifiedEditor) this.modifiedEditor.layout();
      }, 100);
    }
  }

  // 显示单独的合并结果卡片页面（隐藏 editor-card）
  showMergeResultCard(mergedCode) {
    // 已销毁实例（切页/HMR 后延迟回调触发）不得再创建卡片编辑器
    if (this._destroyed) return;
    if (!this.mergeResultCard || !this.mergeResultCardContainer) {
      console.warn('Merge result card elements not found');
      return;
    }

    // 隐藏三栏布局（editor-card）
    if (this.editorCard) {
      this.editorCard.style.display = 'none';
    }

    // 隐藏自动换行功能和确认合并按钮
    if (this.wordWrapLabel) {
      this.wordWrapLabel.style.display = 'none';
    }
    if (this.mergeBtn) {
      this.mergeBtn.style.display = 'none';
    }

    // 创建或更新合并结果卡片编辑器
    if (!this.mergeResultCardEditor) {
      this.mergeResultCardEditor = monaco.editor.create(this.mergeResultCardContainer, {
        value: mergedCode,
        language: 'javascript',
        theme: 'vs',
        readOnly: false,
        automaticLayout: true,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        fontFamily: 'Menlo, Monaco, "Courier New", monospace',
        fontSize: 14,
        lineHeight: 24,
        padding: { top: 16, bottom: 16 },
        wordWrap: 'off'
      });
    } else {
      this.mergeResultCardEditor.setValue(mergedCode);
    }

    // 显示合并结果卡片
    this.mergeResultCard.style.display = 'block';

    // 滚动到页面顶部（因为结果卡片在顶部）
    setTimeout(() => {
      if (this.mergeResultCardEditor) {
        this.mergeResultCardEditor.layout();
      }
      // 滚动到页面顶部
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 100);
  }

  // 隐藏单独的合并结果卡片页面
  hideMergeResultCard() {
    if (this.mergeResultCard && this.mergeResultCard.style.display !== 'none') {
      // 隐藏合并结果卡片
      this.mergeResultCard.style.display = 'none';

      // 显示三栏布局（editor-card）
      if (this.editorCard) {
        this.editorCard.style.display = 'block';
      }

      // 显示自动换行功能和确认合并按钮
      if (this.wordWrapLabel) {
        this.wordWrapLabel.style.display = '';
      }
      if (this.mergeBtn) {
        this.mergeBtn.style.display = '';
      }

      // 重新布局编辑器
      setTimeout(() => {
        if (this.originalEditor) this.originalEditor.layout();
        if (this.modifiedEditor) this.modifiedEditor.layout();
        if (this.mergeResultEditor) this.mergeResultEditor.layout();
      }, 100);
    }
  }
}

// Start App（导出供测试与 HMR 清理引用）
export const app = new DiffApp();

// Vite HMR：模块热替换时先销毁旧实例，取消延迟任务并解绑全部页面事件，
// 避免旧监听器叠加触发、在同一容器上重复创建编辑器
if (import.meta && import.meta.hot) {
  import.meta.hot.dispose(() => {
    if (app && typeof app.destroy === 'function') {
      app.destroy();
    }
  });
}
