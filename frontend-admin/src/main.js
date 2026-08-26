import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import { computeDiff, splitLines, hasChanges, getDefaultLineChoices, buildMergedResult as pureBuildMergedResult } from './diff.js';

self.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === 'json') return new jsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker();
    if (label === 'typescript' || label === 'javascript') return new tsWorker();
    return new editorWorker();
  },
};

class Toast {
  static container = document.getElementById('toast-container');

  static show(message, type = 'info') {
    if (!this.container) {
      console.warn('Toast container not found');
      return;
    }

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;

    const content = document.createElement('div');
    content.className = 'toast-content';
    content.textContent = message;
    toast.appendChild(content);

    this.container.appendChild(toast);

    const fadeOutTimer = setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateX(100%)';
      const removeTimer = setTimeout(() => {
        if (this.container && this.container.contains(toast)) {
          this.container.removeChild(toast);
        }
      }, 300);
      toast._removeTimer = removeTimer;
    }, 3000);

    toast._fadeOutTimer = fadeOutTimer;
  }

  static success(msg) { this.show(msg, 'success'); }
  static error(msg) { this.show(msg, 'error'); }
  static info(msg) { this.show(msg, 'info'); }
}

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

const EDITOR_OPTIONS = {
  language: 'javascript',
  theme: 'vs',
  automaticLayout: true,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  fontFamily: 'Menlo, Monaco, "Courier New", monospace',
  fontSize: 14,
  lineHeight: 24,
  padding: { top: 16, bottom: 16 },
  wordWrap: 'off'
};

class DiffApp {
  constructor() {
    this.originalEditor = null;
    this.modifiedEditor = null;
    this.mergeResultEditor = null;
    this.mergeResultCardEditor = null;
    this.diffResult = [];
    this.lineChoices = {};
    this.resultLineMap = [];
    this._disposables = [];
    this._isApplyingContent = false;
    this._isInitialized = false;
    this._glyphMarginClickBound = false;
    this._updateDiffTimer = null;
    this._sourceChangeTimer = null;
    this._manualMode = false;
    this._resizeHandler = null;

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

    if (!this.originalContainer || !this.modifiedContainer || !this.mergeResultContainer) {
      console.error('Editor containers not found');
      Toast.error('编辑器容器未找到');
      return;
    }

    this.init();
  }

  _addDisposable(disposable) {
    if (disposable && typeof disposable.dispose === 'function') {
      this._disposables.push(disposable);
    }
  }

  _disposeAll() {
    this._disposables.forEach(d => {
      try { d.dispose(); } catch (e) { console.warn('Error disposing:', e); }
    });
    this._disposables = [];
    this._glyphMarginClickBound = false;
  }

  destroy() {
    if (this._resizeHandler) {
      window.removeEventListener('resize', this._resizeHandler);
      this._resizeHandler = null;
    }
    if (this._updateDiffTimer) {
      clearTimeout(this._updateDiffTimer);
      this._updateDiffTimer = null;
    }
    if (this._sourceChangeTimer) {
      clearTimeout(this._sourceChangeTimer);
      this._sourceChangeTimer = null;
    }

    this._disposeAll();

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
    this._isInitialized = false;
  }

  async init() {
    try {
      await new Promise(r => setTimeout(r, 800));
      this.initEditors();
      this.bindEvents();
      this.recomputeDiff({ silent: true });
      this.hideLoading();
      this._isInitialized = true;
      Toast.success('编辑器资源加载完成');
    } catch (e) {
      console.error(e);
      Toast.error('初始化失败，请检查控制台');
    }
  }

  initEditors() {
    if (this.loadingOverlay) this.loadingOverlay.style.display = 'none';

    this.originalEditor = monaco.editor.create(this.originalContainer, {
      ...EDITOR_OPTIONS,
      value: originalCode,
      readOnly: false
    });

    this.modifiedEditor = monaco.editor.create(this.modifiedContainer, {
      ...EDITOR_OPTIONS,
      value: modifiedCode,
      readOnly: false
    });

    this.mergeResultEditor = monaco.editor.create(this.mergeResultContainer, {
      ...EDITOR_OPTIONS,
      value: '',
      readOnly: false,
      glyphMargin: true,
      lineNumbers: 'on',
      renderLineHighlight: 'all'
    });

    if (this.resultPane) this.resultPane.style.display = 'flex';
    if (this.mergePaneTitle) this.mergePaneTitle.style.display = 'flex';

    this._addDisposable(
      this.mergeResultEditor.onDidChangeModelContent(() => {
        if (this._isApplyingContent) return;
        if (this._manualMode) return;
        if (this._updateDiffTimer) clearTimeout(this._updateDiffTimer);
        this._updateDiffTimer = setTimeout(() => {
          this.markDiffLines();
        }, 300);
      })
    );

    const scheduleSourceRecalc = () => {
      if (this._isApplyingContent) return;
      if (this._sourceChangeTimer) clearTimeout(this._sourceChangeTimer);
      this._sourceChangeTimer = setTimeout(() => {
        this._manualMode = false;
        this.recomputeDiff({ silent: true });
      }, 300);
    };

    this._addDisposable(
      this.originalEditor.onDidChangeModelContent(scheduleSourceRecalc)
    );
    this._addDisposable(
      this.modifiedEditor.onDidChangeModelContent(scheduleSourceRecalc)
    );

    this._bindGlyphMarginClick();
    this.syncEditorScroll();
  }

  _bindGlyphMarginClick() {
    if (this._glyphMarginClickBound || !this.mergeResultEditor) return;
    this._addDisposable(
      this.mergeResultEditor.onMouseDown((e) => {
        if (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) {
          const lineNumber = e.target.position ? e.target.position.lineNumber : null;
          if (lineNumber) this.handleLineAction(lineNumber);
        }
      })
    );
    this._glyphMarginClickBound = true;
  }

  recomputeDiff(options = {}) {
    const { silent = false } = options;

    if (!this.originalEditor || !this.modifiedEditor || !this.mergeResultEditor) {
      if (!silent) Toast.info('编辑器尚未准备好，请稍候');
      return;
    }

    const original = this.originalEditor.getValue();
    const modified = this.modifiedEditor.getValue();

    this.diffResult = computeDiff(original, modified);
    this.lineChoices = getDefaultLineChoices(this.diffResult);
    this._manualMode = false;

    const { content } = this.buildMergedResult();
    this._setEditorContent(this.mergeResultEditor, content);

    if (!hasChanges(this.diffResult)) {
      if (!silent) Toast.info('两段代码没有差异');
    }

    this.markDiffLines();
  }

  buildMergedResult() {
    return pureBuildMergedResult(this.diffResult, this.lineChoices);
  }

  _setEditorContent(editor, content) {
    this._isApplyingContent = true;
    try {
      editor.setValue(content);
    } finally {
      this._isApplyingContent = false;
    }
  }

  markDiffLines() {
    if (!this.mergeResultEditor) return;

    const model = this.mergeResultEditor.getModel();
    if (!model) return;

    if (this._manualMode || !this.diffResult || this.diffResult.length === 0) {
      this.resultLineMap = [];
      this._diffDecorations = this.mergeResultEditor.deltaDecorations(
        this._diffDecorations || [], []
      );
      return;
    }

    const { lineMap } = this.buildMergedResult();
    this.resultLineMap = lineMap;

    const decorations = [];
    const lineCount = model.getLineCount();

    lineMap.forEach((entry, idx) => {
      const lineNumber = idx + 1;
      if (lineNumber > lineCount) return;

      if (entry.type === 'added' && entry.choice !== 'original') {
        decorations.push({
          range: new monaco.Range(
            lineNumber, 1,
            lineNumber, model.getLineLength(lineNumber) + 1
          ),
          options: {
            isWholeLine: true,
            className: 'diff-line-added',
            glyphMarginClassName: 'diff-glyph-added',
            glyphMarginHoverMessage: { value: '新增的行 - 点击左侧按钮选择保留或移除' },
            minimap: { color: { id: 'minimap.diffLineAdded' }, position: 1 },
            overviewRuler: { color: { id: 'editorOverviewRuler.addedForeground' }, position: 1 }
          }
        });
      } else if (entry.type === 'deleted' && entry.choice === 'deleted') {
        decorations.push({
          range: new monaco.Range(
            lineNumber, 1,
            lineNumber, model.getLineLength(lineNumber) + 1
          ),
          options: {
            isWholeLine: true,
            className: 'diff-line-deleted',
            glyphMarginClassName: 'diff-glyph-deleted',
            glyphMarginHoverMessage: { value: '删除的行 - 点击左侧按钮选择保留或移除' },
            minimap: { color: { id: 'minimap.diffLineDeleted' }, position: 1 },
            overviewRuler: { color: { id: 'editorOverviewRuler.deletedForeground' }, position: 1 }
          }
        });
      }
    });

    this._diffDecorations = this.mergeResultEditor.deltaDecorations(
      this._diffDecorations || [], decorations
    );
  }

  handleLineAction(lineNumber) {
    if (this._manualMode) return;
    if (!this.mergeResultEditor || !this.diffResult || this.diffResult.length === 0) return;

    const model = this.mergeResultEditor.getModel();
    if (!model) return;

    const entry = this.resultLineMap[lineNumber - 1];
    if (!entry) return;
    if (entry.type === 'unchanged') return;

    const diff = this.diffResult[entry.diffIndex];
    if (!diff) return;

    this.showLineActionMenu(lineNumber, diff, entry);
  }

  showLineActionMenu(lineNumber, diff, entry) {
    const existingMenu = document.querySelector('.line-action-menu');
    if (existingMenu && existingMenu.parentNode) {
      existingMenu.parentNode.removeChild(existingMenu);
    }

    const menu = document.createElement('div');
    menu.className = 'line-action-menu';

    const buttons = [];
    if (entry.type === 'added') {
      buttons.push('<button class="line-action-btn accept-modified" data-action="modified">保留此行</button>');
      buttons.push('<button class="line-action-btn remove-line" data-action="remove">删除此行</button>');
    } else if (entry.type === 'deleted') {
      buttons.push('<button class="line-action-btn accept-original" data-action="original">保留此行</button>');
      buttons.push('<button class="line-action-btn remove-line" data-action="remove">删除此行</button>');
    }

    menu.innerHTML = buttons.join('');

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

    menu.querySelectorAll('.line-action-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const action = btn.dataset.action;
        this.applyLineAction(entry.diffIndex, action);
        if (menu.parentNode) menu.parentNode.removeChild(menu);
        document.removeEventListener('click', closeMenu);
      });
    });

    const closeMenu = (e) => {
      if (!menu.contains(e.target)) {
        if (menu.parentNode) menu.parentNode.removeChild(menu);
        document.removeEventListener('click', closeMenu);
      }
    };
    setTimeout(() => {
      document.addEventListener('click', closeMenu);
    }, 0);
  }

  applyLineAction(diffIndex, action) {
    if (!this.mergeResultEditor) return;

    const diff = this.diffResult[diffIndex];
    if (!diff) return;

    if (diff.type === 'added') {
      if (action === 'modified') {
        this.lineChoices[diffIndex] = 'modified';
      } else if (action === 'remove') {
        this.lineChoices[diffIndex] = 'original';
      }
    } else if (diff.type === 'deleted') {
      if (action === 'original') {
        this.lineChoices[diffIndex] = 'original';
      } else if (action === 'remove') {
        this.lineChoices[diffIndex] = 'removed';
      }
    }

    const { content } = this.buildMergedResult();
    this._setEditorContent(this.mergeResultEditor, content);
    this.markDiffLines();

    const labels = {
      modified: '已保留修改版本',
      original: '已保留原始版本',
      remove: '已删除此行'
    };
    Toast.success(labels[action] || '操作完成');
  }

  syncEditorScroll() {
    if (!this.originalEditor || !this.modifiedEditor || !this.mergeResultEditor) return;

    let isSyncing = false;

    const syncTo = (source, targets) => {
      if (isSyncing) return;
      isSyncing = true;
      const top = source.getScrollTop();
      const left = source.getScrollLeft();
      targets.forEach(target => {
        if (target && target !== source) {
          target.setScrollTop(top);
          target.setScrollLeft(left);
        }
      });
      isSyncing = false;
    };

    this._addDisposable(
      this.originalEditor.onDidScrollChange(() => {
        syncTo(this.originalEditor, [this.modifiedEditor, this.mergeResultEditor]);
      })
    );
    this._addDisposable(
      this.modifiedEditor.onDidScrollChange(() => {
        syncTo(this.modifiedEditor, [this.originalEditor, this.mergeResultEditor]);
      })
    );
    this._addDisposable(
      this.mergeResultEditor.onDidScrollChange(() => {
        syncTo(this.mergeResultEditor, [this.originalEditor, this.modifiedEditor]);
      })
    );
  }

  bindEvents() {
    if (!this.originalEditor || !this.modifiedEditor) {
      console.error('Editors not initialized');
      return;
    }

    const wrapCheck = document.getElementById('word-wrap-check');
    if (wrapCheck) {
      wrapCheck.addEventListener('change', (e) => {
        const state = e.target.checked ? 'on' : 'off';
        try {
          this.originalEditor.updateOptions({ wordWrap: state });
          this.modifiedEditor.updateOptions({ wordWrap: state });
          if (this.mergeResultEditor) this.mergeResultEditor.updateOptions({ wordWrap: state });
          if (this.mergeResultCardEditor) this.mergeResultCardEditor.updateOptions({ wordWrap: state });
          Toast.show(e.target.checked ? '已启用自动换行' : '已禁用自动换行', 'info');
        } catch (error) {
          console.error('Error updating word wrap:', error);
          Toast.error('更新自动换行设置失败');
        }
      });
    }

    const navItems = document.querySelectorAll('.nav-item');
    navItems.forEach(item => {
      item.addEventListener('click', (e) => {
        e.preventDefault();
        if (!item.classList.contains('active')) {
          Toast.show('功能正在开发中', 'info');
        }
      });
    });

    const userActions = document.querySelector('.user-actions');
    if (userActions) {
      userActions.addEventListener('click', () => {
        Toast.show('功能正在开发中', 'info');
      });
    }

    const resetBtn = document.getElementById('reset-btn');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        if (!this.originalEditor || !this.modifiedEditor) {
          Toast.error('编辑器未初始化');
          return;
        }

        resetBtn.disabled = true;
        resetBtn.classList.add('loading');
        const originalHTML = resetBtn.innerHTML;
        resetBtn.textContent = '';
        const spinner = document.createElement('span');
        spinner.className = 'spinner';
        spinner.style.cssText = 'width:16px;height:16px;border-width:2px;border-top-color:white;display:inline-block;margin-right:4px;';
        resetBtn.appendChild(spinner);
        resetBtn.appendChild(document.createTextNode(' 恢复中...'));

        setTimeout(() => {
          try {
            this._setEditorContent(this.originalEditor, originalCode);
            this._setEditorContent(this.modifiedEditor, modifiedCode);
            this.recomputeDiff({ silent: false });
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
      });
    }

    const mergeBtn = document.getElementById('merge-btn');
    if (mergeBtn) {
      mergeBtn.addEventListener('click', () => {
        if (!this._isInitialized || !this.mergeResultEditor) {
          Toast.error('编辑器尚未准备好，请稍候');
          return;
        }

        mergeBtn.disabled = true;
        mergeBtn.classList.add('loading');
        const originalHTML = mergeBtn.innerHTML;
        mergeBtn.textContent = '';
        const spinner = document.createElement('span');
        spinner.className = 'spinner';
        spinner.style.cssText = 'width:16px;height:16px;border-width:2px;border-top-color:white;display:inline-block;margin-right:4px;';
        mergeBtn.appendChild(spinner);
        mergeBtn.appendChild(document.createTextNode(' 合并中...'));

        setTimeout(() => {
          try {
            const mergedCode = this.mergeResultEditor.getValue();
            console.log('Merged Content:', mergedCode);
            this.showMergeResultCard(mergedCode);

            mergeBtn.disabled = false;
            mergeBtn.classList.remove('loading');
            mergeBtn.innerHTML = originalHTML;
            Toast.success('合并成功');
          } catch (error) {
            console.error('Error merging code:', error);
            Toast.error('合并失败');
            mergeBtn.disabled = false;
            mergeBtn.classList.remove('loading');
            mergeBtn.innerHTML = originalHTML;
          }
        }, 800);
      });
    }

    let resizeTimer = null;
    const handleResize = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        try {
          if (this.originalEditor) this.originalEditor.layout();
          if (this.modifiedEditor) this.modifiedEditor.layout();
          if (this.mergeResultEditor) this.mergeResultEditor.layout();
          if (this.mergeResultCardEditor) this.mergeResultCardEditor.layout();
        } catch (error) {
          console.error('Error resizing editor:', error);
        }
      }, 150);
    };
    window.addEventListener('resize', handleResize);
    this._resizeHandler = handleResize;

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
  }

  acceptCurrentChanges() {
    if (!this.originalEditor || !this.mergeResultEditor) {
      Toast.info('编辑器尚未准备好');
      return;
    }
    this.diffResult.forEach((diff, index) => {
      if (diff.type === 'added') {
        this.lineChoices[index] = 'original';
      } else if (diff.type === 'deleted') {
        this.lineChoices[index] = 'original';
      }
    });
    const { content } = this.buildMergedResult();
    this._setEditorContent(this.mergeResultEditor, content);
    this.markDiffLines();
    Toast.success('已接受当前更改');
  }

  acceptIncomingChanges() {
    if (!this.modifiedEditor || !this.mergeResultEditor) {
      Toast.info('编辑器尚未准备好');
      return;
    }
    this.diffResult.forEach((diff, index) => {
      if (diff.type === 'added') {
        this.lineChoices[index] = 'modified';
      } else if (diff.type === 'deleted') {
        this.lineChoices[index] = 'removed';
      }
    });
    const { content } = this.buildMergedResult();
    this._setEditorContent(this.mergeResultEditor, content);
    this.markDiffLines();
    Toast.success('已接受传入更改');
  }

  acceptBothChanges() {
    if (!this.originalEditor || !this.modifiedEditor || !this.mergeResultEditor) {
      Toast.info('编辑器尚未准备好');
      return;
    }
    const currentCode = this.originalEditor.getValue();
    const incomingCode = this.modifiedEditor.getValue();
    const mergedCode = `// ========== 当前版本 (Current) ==========\n${currentCode}\n\n// ========== 传入版本 (Incoming) ==========\n${incomingCode}\n\n// ========== 请手动选择需要的代码 ==========`;
    this._manualMode = true;
    this.resultLineMap = [];
    this._setEditorContent(this.mergeResultEditor, mergedCode);
    this._diffDecorations = this.mergeResultEditor.deltaDecorations(
      this._diffDecorations || [], []
    );
    this.mergeResultEditor.focus();
    Toast.success('已接受两者，请手动调整合并结果');
  }

  hideLoading() {
    if (this.loadingOverlay) {
      this.loadingOverlay.style.opacity = '0';
      setTimeout(() => {
        if (this.loadingOverlay && this.loadingOverlay.parentNode) {
          this.loadingOverlay.parentNode.removeChild(this.loadingOverlay);
        }
      }, 500);
    }
  }

  showMergeResultCard(mergedCode) {
    if (!this.mergeResultCard || !this.mergeResultCardContainer) {
      console.warn('Merge result card elements not found');
      return;
    }

    if (this.editorCard) this.editorCard.style.display = 'none';
    if (this.wordWrapLabel) this.wordWrapLabel.style.display = 'none';
    if (this.mergeBtn) this.mergeBtn.style.display = 'none';

    if (!this.mergeResultCardEditor) {
      this.mergeResultCardEditor = monaco.editor.create(this.mergeResultCardContainer, {
        ...EDITOR_OPTIONS,
        value: mergedCode,
        readOnly: false
      });
    } else {
      this._setEditorContent(this.mergeResultCardEditor, mergedCode);
    }

    this.mergeResultCard.style.display = 'flex';

    setTimeout(() => {
      if (this.mergeResultCardEditor) this.mergeResultCardEditor.layout();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 100);
  }

  hideMergeResultCard() {
    if (this.mergeResultCard && this.mergeResultCard.style.display !== 'none') {
      this.mergeResultCard.style.display = 'none';
      if (this.editorCard) this.editorCard.style.display = 'flex';
      if (this.wordWrapLabel) this.wordWrapLabel.style.display = '';
      if (this.mergeBtn) this.mergeBtn.style.display = '';

      setTimeout(() => {
        if (this.originalEditor) this.originalEditor.layout();
        if (this.modifiedEditor) this.modifiedEditor.layout();
        if (this.mergeResultEditor) this.mergeResultEditor.layout();
      }, 100);
    }
  }
}

const app = new DiffApp();
if (typeof window !== 'undefined') window.__app = app;

document.addEventListener('DOMContentLoaded', () => {
  const closeBtn = document.getElementById('close-merge-result-card');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      app.hideMergeResultCard();
    });
  }
});

export { computeDiff, splitLines, hasChanges, DiffApp };
