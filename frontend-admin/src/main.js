import * as monaco from 'monaco-editor';
import {
  computeDiff,
  hasChanges,
  buildCandidateRows,
  candidateText,
  buildMergedResult,
  applyRowAction,
} from './diff.js';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';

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
  // 惰性获取容器，避免 DOM 重建后静态缓存失效导致的 “container not found” 警告
  static get container() {
    return document.getElementById('toast-container');
  }

  static show(message, type = 'info') {
    const container = this.container;
    // 安全检查：确保容器存在
    if (!container) {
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

    container.appendChild(toast);

    // Auto remove after 3 seconds
    const fadeOutTimer = setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateX(100%)';
      const removeTimer = setTimeout(() => {
        if (toast.parentNode) {
          toast.parentNode.removeChild(toast);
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
  static info(msg) { this.show(msg, 'info'); }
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

// --- Diff Algorithm ---
// 差异计算与合并的纯逻辑已抽取到 ./diff.js，便于单元测试与复用。

// 合并编辑器公共配置
const MERGE_EDITOR_OPTIONS = {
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
};

// --- App Logic ---
class DiffApp {
  constructor() {
    this.originalEditor = null;
    this.modifiedEditor = null;
    this.mergeResultEditor = null;
    this.mergeResultCardEditor = null; // 单独卡片页面的编辑器

    // 候选行模型：unchanged / added / deleted 全部作为可见候选行，
    // 每行 index 与合并编辑器行号 1:1 对应，从根本上避免行号漂移。
    this.diffResult = [];
    this.candidateRows = [];
    // 上一次计算差异时的源内容签名，用于判断是否需要重建候选行（保留用户选择）
    this._lastDiffSignature = null;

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

    // 生命周期与事件绑定守卫，避免多次初始化 / 重复绑定
    this._initialized = false;
    this._initializing = false;
    this._eventsBound = false;
    this._glyphMarginClickBound = false;
    this._programmaticEdit = false;
    this._diffDecorations = [];
    this._resizeHandler = null;

    // 安全检查：确保容器存在
    if (!this.originalContainer || !this.modifiedContainer || !this.mergeResultContainer) {
      console.error('Editor containers not found');
      Toast.error('编辑器容器未找到');
      return;
    }

    this.init();
  }

  // 编辑器是否已就绪
  isReady() {
    return !!(this._initialized && this.originalEditor && this.modifiedEditor && this.mergeResultEditor);
  }

  // 关键操作前的就绪检查，未就绪时给出正常提示而不是崩溃
  _ensureReady() {
    if (!this.isReady()) {
      Toast.info('编辑器尚未准备好，请稍候…');
      return false;
    }
    return true;
  }

  // 清理资源方法
  destroy() {
    if (this._resizeHandler) {
      window.removeEventListener('resize', this._resizeHandler);
      this._resizeHandler = null;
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

    this._initialized = false;
    this._eventsBound = false;
    this._glyphMarginClickBound = false;
  }

  async init() {
    // 防止重复初始化（多次 new / 切换页面回来时）
    if (this._initialized || this._initializing) {
      return;
    }
    this._initializing = true;

    try {
      // Simulate network delay for loading effect
      await new Promise(r => setTimeout(r, 800));

      this.initEditor();
      this.bindEvents();
      this.hideLoading();
      this._initialized = true;
      Toast.success('编辑器资源加载完成');
    } catch (e) {
      console.error(e);
      Toast.error('初始化失败，请检查控制台');
    } finally {
      this._initializing = false;
    }
  }

  initEditor() {
    // 幂等：若编辑器已存在则不重复创建
    if (this.originalEditor && this.modifiedEditor && this.mergeResultEditor) {
      return;
    }

    // Clean up loading overlay text
    if (this.loadingOverlay) this.loadingOverlay.style.display = 'none';

    // 创建原始代码编辑器
    this.originalEditor = monaco.editor.create(this.originalContainer, {
      ...MERGE_EDITOR_OPTIONS,
      value: originalCode,
    });

    // 创建变更代码编辑器
    this.modifiedEditor = monaco.editor.create(this.modifiedContainer, {
      ...MERGE_EDITOR_OPTIONS,
      value: modifiedCode,
    });

    // 创建合并结果（候选审阅）编辑器
    this.mergeResultEditor = monaco.editor.create(this.mergeResultContainer, {
      ...MERGE_EDITOR_OPTIONS,
      value: '',
      glyphMargin: true, // 启用 glyph margin 用于显示操作按钮
      lineNumbers: 'on',
      renderLineHighlight: 'all',
    });

    // 显示合并结果栏（默认显示）
    if (this.resultPane) this.resultPane.style.display = 'flex';
    if (this.mergePaneTitle) this.mergePaneTitle.style.display = 'flex';

    // 计算差异并渲染候选视图
    this.recomputeDiff({ silent: true });

    // 监听合并编辑器内容变化，刷新差异标记（防抖）
    this.mergeResultEditor.onDidChangeModelContent(() => {
      if (this._programmaticEdit) return; // 忽略程序化 setValue 触发的变更
      clearTimeout(this._updateDiffTimer);
      this._updateDiffTimer = setTimeout(() => {
        this.markDiffLines();
      }, 300);
    });

    // 同步滚动
    this.syncEditorScroll();
  }

  // 以原始/修改编辑器当前内容重新计算差异，并渲染候选视图。
  //
  // 关键点：只有当「源内容（原始+修改）发生变化」或显式 force 时才重建候选行，
  // 否则保留用户已做的逐行选择（included 标记），避免合并时被重算覆盖。
  // 返回 true 表示进行了重建，false 表示沿用了已有选择。
  recomputeDiff({ silent = false, force = false } = {}) {
    if (!this.originalEditor || !this.modifiedEditor || !this.mergeResultEditor) {
      if (!silent) Toast.info('编辑器尚未准备好，请稍候…');
      return false;
    }

    const original = this.originalEditor.getValue();
    const modified = this.modifiedEditor.getValue();
    const signature = `${original}\u0000${modified}`;

    // 源内容未变且已计算过：保留用户逐行选择，仅刷新标记
    const unchangedSource = this._lastDiffSignature !== null && signature === this._lastDiffSignature;
    if (!force && unchangedSource && Array.isArray(this.candidateRows)) {
      this.markDiffLines();
      if (!silent) {
        Toast.info(hasChanges(this.diffResult) ? '已保留当前逐行选择' : '两段代码没有差异');
      }
      return false;
    }

    this.diffResult = computeDiff(original, modified);
    this.candidateRows = buildCandidateRows(this.diffResult);
    this._lastDiffSignature = signature;

    // 候选视图展示所有行（含被删除行），行号与候选行下标 1:1 对应
    this._setMergeValue(candidateText(this.candidateRows));

    // 渲染差异标记
    this.markDiffLines();

    if (!silent) {
      if (!hasChanges(this.diffResult)) {
        Toast.info('两段代码没有差异');
      } else {
        Toast.success('差异计算完成');
      }
    }
    return true;
  }

  // 程序化设置合并编辑器内容（避免触发内容变更回调导致的重复刷新）
  _setMergeValue(text) {
    if (!this.mergeResultEditor) return;
    this._programmaticEdit = true;
    try {
      this.mergeResultEditor.setValue(text);
    } finally {
      // 下一 tick 再解除标记，确保 onDidChangeModelContent 已被跳过
      setTimeout(() => { this._programmaticEdit = false; }, 0);
    }
  }

  // 标记差异行并添加操作按钮（基于候选行模型，行号稳定，不会漂移）
  markDiffLines() {
    if (!this.mergeResultEditor || !Array.isArray(this.candidateRows)) return;

    const model = this.mergeResultEditor.getModel();
    if (!model) return;

    const lineCount = model.getLineCount();
    const decorations = [];

    this.candidateRows.forEach((row) => {
      const lineNumber = row.index + 1;
      if (lineNumber > lineCount) return; // 越界保护，避免崩溃

      if (row.type === 'added') {
        decorations.push({
          range: new monaco.Range(lineNumber, 1, lineNumber, 1),
          options: {
            isWholeLine: true,
            className: row.included ? 'diff-line-added' : 'diff-line-ignored',
            glyphMarginClassName: 'diff-glyph-added',
            glyphMarginHoverMessage: { value: '新增的行 - 点击左侧按钮选择保留或移除' },
            minimap: { color: { id: 'minimap.diffLineAdded' }, position: 1 },
            overviewRuler: { color: { id: 'editorOverviewRuler.addedForeground' }, position: 1 },
          },
        });
      } else if (row.type === 'deleted') {
        decorations.push({
          range: new monaco.Range(lineNumber, 1, lineNumber, 1),
          options: {
            isWholeLine: true,
            className: row.included ? 'diff-line-added' : 'diff-line-deleted',
            glyphMarginClassName: 'diff-glyph-deleted',
            glyphMarginHoverMessage: { value: '删除的行 - 点击左侧按钮选择保留或删除' },
            minimap: { color: { id: 'minimap.diffLineDeleted' }, position: 1 },
            overviewRuler: { color: { id: 'editorOverviewRuler.deletedForeground' }, position: 1 },
          },
        });
      }
    });

    // 应用装饰
    this._diffDecorations = this.mergeResultEditor.deltaDecorations(this._diffDecorations || [], decorations);

    // 添加 glyph margin 点击事件（只绑定一次）
    if (!this._glyphMarginClickBound) {
      this.mergeResultEditor.onMouseDown((e) => {
        if (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) {
          const lineNumber = e.target.position.lineNumber;
          this.handleLineAction(lineNumber);
        }
      });
      this._glyphMarginClickBound = true;
    }
  }

  // 处理行级别的操作：行号 -> 候选行
  handleLineAction(lineNumber) {
    if (!this.mergeResultEditor || !Array.isArray(this.candidateRows)) return;

    const row = this.candidateRows[lineNumber - 1];
    if (!row) return;
    // 未变更行没有可选操作
    if (row.type === 'unchanged') return;

    this.showLineActionMenu(lineNumber, row);
  }

  // 显示行操作菜单
  showLineActionMenu(lineNumber, row) {
    // 移除已存在的菜单
    const existingMenu = document.querySelector('.line-action-menu');
    if (existingMenu && existingMenu.parentNode) {
      existingMenu.parentNode.removeChild(existingMenu);
    }

    const menu = document.createElement('div');
    menu.className = 'line-action-menu';

    // 根据行类型给出不同操作
    let buttons;
    if (row.type === 'added') {
      buttons = [
        { action: 'keep', label: '保留该新增', cls: 'accept-modified' },
        { action: 'remove', label: '移除该新增', cls: 'remove-line' },
      ];
    } else {
      // deleted
      buttons = [
        { action: 'keep', label: '保留原始行', cls: 'accept-original' },
        { action: 'remove', label: '确认删除', cls: 'remove-line' },
      ];
    }

    buttons.forEach(({ action, label, cls }) => {
      const btn = document.createElement('button');
      btn.className = `line-action-btn ${cls}`;
      btn.dataset.action = action;
      btn.textContent = label;
      menu.appendChild(btn);
    });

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
        this.applyLineAction(row.index, action);
        if (menu.parentNode) menu.parentNode.removeChild(menu);
      });
    });

    // 点击外部关闭菜单
    const closeMenu = (e) => {
      if (!menu.contains(e.target)) {
        if (menu.parentNode) menu.parentNode.removeChild(menu);
        document.removeEventListener('click', closeMenu);
      }
    };
    setTimeout(() => {
      document.addEventListener('click', closeMenu);
    }, 100);
  }

  // 应用行操作：更新候选行的 included 标记并刷新装饰。
  // 候选视图文本保持不变（行号稳定），仅样式与最终合并结果受影响。
  applyLineAction(rowIndex, action) {
    if (!this.mergeResultEditor || !Array.isArray(this.candidateRows)) return;

    const before = this.candidateRows[rowIndex];
    if (!before) return;

    this.candidateRows = applyRowAction(this.candidateRows, rowIndex, action);
    this.markDiffLines();

    const after = this.candidateRows[rowIndex];
    const kept = after.included;
    if (before.type === 'added') {
      Toast.success(kept ? '已保留该新增行' : '已移除该新增行');
    } else {
      Toast.success(kept ? '已保留原始行' : '已确认删除该行');
    }
  }

  // 当前的最终合并结果（仅包含被选中的行）
  getMergedResult() {
    return buildMergedResult(this.candidateRows);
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
    // 防止重复绑定（多次初始化时）
    if (this._eventsBound) return;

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
      });
    }

    // 3. Header Navigation Items
    const navItems = document.querySelectorAll('.nav-item');
    navItems.forEach(item => {
      item.addEventListener('click', (e) => {
        e.preventDefault();
        if (!item.classList.contains('active')) {
          Toast.show('功能正在开发中', 'info');
        }
      });
    });

    // 7. User Actions
    const userActions = document.querySelector('.user-actions');
    if (userActions) {
      userActions.addEventListener('click', () => {
        Toast.show('功能正在开发中', 'info');
      });
    }

    // 8. Reset Button
    const resetBtn = document.getElementById('reset-btn');
    if (!resetBtn) {
      console.warn('Reset button not found');
    } else {
      resetBtn.addEventListener('click', () => {
        if (!this._ensureReady()) return;

        // Add loading effect
        resetBtn.disabled = true;
        resetBtn.classList.add('loading');
        const originalHTML = resetBtn.innerHTML;
        resetBtn.textContent = '';
        const spinner = document.createElement('span');
        spinner.className = 'spinner';
        spinner.style.cssText = 'width:16px;height:16px;border-width:2px;border-top-color:white;display:inline-block;margin-right:4px;';
        resetBtn.appendChild(spinner);
        resetBtn.appendChild(document.createTextNode(' 恢复中...'));

        const resetTimer = setTimeout(() => {
          try {
            // 重置代码到初始状态
            this.originalEditor.setValue(originalCode);
            this.modifiedEditor.setValue(modifiedCode);
            // 重新计算差异并渲染候选视图（重置时强制重建，恢复默认选择）
            this.recomputeDiff({ silent: true, force: true });
            // 关闭单独的合并结果卡片页面
            this.hideMergeResultCard();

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

        resetBtn._resetTimer = resetTimer;
      });
    }

    // 9. Merge Button：计算差异并合并代码，展示最终合并结果卡片
    const mergeBtn = document.getElementById('merge-btn');
    if (!mergeBtn) {
      console.warn('Merge button not found');
    } else {
      mergeBtn.addEventListener('click', () => {
        if (!this._ensureReady()) return;

        // Add loading state
        mergeBtn.disabled = true;
        mergeBtn.classList.add('loading');
        const originalHTML = mergeBtn.innerHTML;
        mergeBtn.textContent = '';
        const spinner = document.createElement('span');
        spinner.className = 'spinner';
        spinner.style.cssText = 'width:16px;height:16px;border-width:2px;border-top-color:white;display:inline-block;margin-right:4px;';
        mergeBtn.appendChild(spinner);
        mergeBtn.appendChild(document.createTextNode(' 合并中...'));

        const mergeTimer = setTimeout(() => {
          try {
            // 在合并前，用当前源内容重新计算，保证结果与源码一致
            this.recomputeDiff({ silent: true });

            if (!hasChanges(this.diffResult)) {
              Toast.info('两段代码没有差异，无需合并');
            } else {
              Toast.success('合并成功');
            }

            // 最终合并结果（仅包含被选中的行）
            const mergedCode = this.getMergedResult();
            console.log('Merged Content:', mergedCode);
            this.showMergeResultCard(mergedCode);

            mergeBtn.disabled = false;
            mergeBtn.classList.remove('loading');
            mergeBtn.innerHTML = originalHTML;
          } catch (error) {
            console.error('Error merging code:', error);
            Toast.error('合并失败');
            mergeBtn.disabled = false;
            mergeBtn.classList.remove('loading');
            mergeBtn.innerHTML = originalHTML;
          }
        }, 800);

        mergeBtn._mergeTimer = mergeTimer;
      });
    }

    // 10. Window Resize (handled by automaticLayout: true, but good practice to ensure)
    let resizeTimer = null;
    const handleResize = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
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
    window.addEventListener('resize', handleResize);
    this._resizeHandler = handleResize;

    // 12. 合并操作按钮
    const acceptCurrentBtn = document.getElementById('accept-current-btn');
    const acceptIncomingBtn = document.getElementById('accept-incoming-btn');
    const acceptBothBtn = document.getElementById('accept-both-btn');

    if (acceptCurrentBtn) {
      acceptCurrentBtn.addEventListener('click', () => this.acceptCurrentChanges());
    }
    if (acceptIncomingBtn) {
      acceptIncomingBtn.addEventListener('click', () => this.acceptIncomingChanges());
    }
    if (acceptBothBtn) {
      acceptBothBtn.addEventListener('click', () => this.acceptBothChanges());
    }

    // 13. 关闭合并结果卡片按钮（绑定到当前 app 实例，避免依赖 DOMContentLoaded 时序）
    const closeCardBtn = document.getElementById('close-merge-result-card');
    if (closeCardBtn) {
      closeCardBtn.addEventListener('click', () => this.hideMergeResultCard());
    }

    this._eventsBound = true;
  }

  // 接受当前更改（采用原始代码）：移除所有新增行、保留所有删除行
  acceptCurrentChanges() {
    if (!this._ensureReady()) return;
    this.candidateRows = this.candidateRows.map((row) => {
      if (row.type === 'added') return { ...row, included: false };
      if (row.type === 'deleted') return { ...row, included: true };
      return { ...row };
    });
    this.markDiffLines();
    Toast.success('已接受当前更改（原始版本）');
  }

  // 接受传入更改（采用修改代码）：保留所有新增行、删除所有删除行
  acceptIncomingChanges() {
    if (!this._ensureReady()) return;
    this.candidateRows = this.candidateRows.map((row) => {
      if (row.type === 'added') return { ...row, included: true };
      if (row.type === 'deleted') return { ...row, included: false };
      return { ...row };
    });
    this.markDiffLines();
    Toast.success('已接受传入更改（修改版本）');
  }

  // 接受两者：新增与删除行全部保留
  acceptBothChanges() {
    if (!this._ensureReady()) return;
    this.candidateRows = this.candidateRows.map((row) => ({ ...row, included: true }));
    this.markDiffLines();
    this.mergeResultEditor.focus();
    Toast.success('已接受两者（保留新增与删除行）');
  }

  hideLoading() {
    if (this.loadingOverlay) {
      this.loadingOverlay.style.opacity = '0';
      setTimeout(() => {
        if (this.loadingOverlay && this.loadingOverlay.parentNode) {
          this.loadingOverlay.remove();
        }
      }, 500);
    }
  }

  // 显示单独的合并结果卡片页面（隐藏 editor-card）
  showMergeResultCard(mergedCode) {
    if (!this.mergeResultCard || !this.mergeResultCardContainer) {
      console.warn('Merge result card elements not found');
      return;
    }

    // 隐藏三栏布局（editor-card）
    if (this.editorCard) this.editorCard.style.display = 'none';

    // 隐藏自动换行功能和确认合并按钮
    if (this.wordWrapLabel) this.wordWrapLabel.style.display = 'none';
    if (this.mergeBtn) this.mergeBtn.style.display = 'none';

    // 创建或更新合并结果卡片编辑器
    if (!this.mergeResultCardEditor) {
      this.mergeResultCardEditor = monaco.editor.create(this.mergeResultCardContainer, {
        ...MERGE_EDITOR_OPTIONS,
        value: mergedCode,
      });
    } else {
      this.mergeResultCardEditor.setValue(mergedCode);
    }

    // 显示合并结果卡片
    this.mergeResultCard.style.display = 'block';

    setTimeout(() => {
      if (this.mergeResultCardEditor) this.mergeResultCardEditor.layout();
      // 滚动到页面顶部（因为结果卡片在顶部）
      if (typeof window.scrollTo === 'function') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }, 100);
  }

  // 隐藏单独的合并结果卡片页面
  hideMergeResultCard() {
    if (this.mergeResultCard && this.mergeResultCard.style.display !== 'none') {
      this.mergeResultCard.style.display = 'none';

      // 显示三栏布局（editor-card）
      if (this.editorCard) this.editorCard.style.display = 'block';

      // 显示自动换行功能和确认合并按钮
      if (this.wordWrapLabel) this.wordWrapLabel.style.display = '';
      if (this.mergeBtn) this.mergeBtn.style.display = '';

      // 重新布局编辑器
      setTimeout(() => {
        if (this.originalEditor) this.originalEditor.layout();
        if (this.modifiedEditor) this.modifiedEditor.layout();
        if (this.mergeResultEditor) this.mergeResultEditor.layout();
      }, 100);
    }
  }
}

// --- Bootstrap ---
let app = null;

// 仅在浏览器环境（存在 DOM）时自动启动，避免在测试环境中报错
function startAppIfReady() {
  if (typeof document === 'undefined') return null;
  if (app) return app; // 防止重复初始化
  app = new DiffApp();
  return app;
}

startAppIfReady();

export { DiffApp, Toast, originalCode, modifiedCode, startAppIfReady };
