import * as monaco from 'monaco-editor';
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

// --- Diff Algorithm ---
function computeDiff(original, modified) {
  const originalLines = original.split('\n');
  const modifiedLines = modified.split('\n');
  const diff = [];

  // 简单的 LCS (Longest Common Subsequence) 算法
  const m = originalLines.length;
  const n = modifiedLines.length;
  const dp = Array(m + 1).fill(null).map(() => Array(n + 1).fill(0));

  // 计算 LCS
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (originalLines[i - 1] === modifiedLines[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }
  }

  // 回溯构建差异
  let i = m, j = n;
  const result = [];

  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && originalLines[i - 1] === modifiedLines[j - 1]) {
      result.unshift({
        type: 'unchanged',
        originalLine: i - 1,
        modifiedLine: j - 1,
        content: originalLines[i - 1]
      });
      i--;
      j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      result.unshift({
        type: 'added',
        originalLine: i > 0 ? i - 1 : null,
        modifiedLine: j - 1,
        content: modifiedLines[j - 1]
      });
      j--;
    } else if (i > 0) {
      result.unshift({
        type: 'deleted',
        originalLine: i - 1,
        modifiedLine: j > 0 ? j - 1 : null,
        content: originalLines[i - 1]
      });
      i--;
    }
  }

  return result;
}

// --- App Logic ---
class DiffApp {
  constructor() {
    this.originalEditor = null;
    this.modifiedEditor = null;
    this.mergeResultEditor = null;
    this.mergeResultCardEditor = null; // 单独卡片页面的编辑器
    this.diffResult = []; // 存储差异结果
    this.lineChoices = {}; // 存储每行的选择：'original' | 'modified' | 'both'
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
    this._resizeHandler = null; // 用于清理事件监听器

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
  }

  async init() {
    try {
      // Simulate network delay for loading effect
      await new Promise(r => setTimeout(r, 800));

      this.initEditor();
      this.bindEvents();
      this.hideLoading();
      Toast.success('编辑器资源加载完成');
    } catch (e) {
      console.error(e);
      Toast.error('初始化失败，请检查控制台');
    }
  }

  initEditor() {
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

    // 计算差异
    this.diffResult = computeDiff(originalCode, modifiedCode);

    // 默认合并栏展示更改后的代码（直接使用修改后的代码）
    const initialMergedCode = modifiedCode;

    this.mergeResultEditor = monaco.editor.create(this.mergeResultContainer, {
      value: initialMergedCode,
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

    // 显示合并结果栏（默认显示）
    if (this.resultPane) {
      this.resultPane.style.display = 'flex';
    }
    if (this.mergePaneTitle) {
      this.mergePaneTitle.style.display = 'flex';
    }

    // 标记差异行并添加操作按钮
    setTimeout(() => {
      this.markDiffLines();
    }, 100);

    // 监听编辑器内容变化，更新差异标记
    this.mergeResultEditor.onDidChangeModelContent(() => {
      // 延迟更新，避免频繁触发
      clearTimeout(this._updateDiffTimer);
      this._updateDiffTimer = setTimeout(() => {
        this.markDiffLines();
      }, 300);
    });

    // 同步滚动
    this.syncEditorScroll();
  }

  // 简单的合并方法（用于兼容）
  simpleMerge(original, modified) {
    const diff = computeDiff(original, modified);
    return this.buildMergedCode(diff);
  }

  // 构建合并后的代码
  buildMergedCode(diffResult) {
    const lines = [];
    let resultLineIndex = 0;

    diffResult.forEach((diff, index) => {
      if (diff.type === 'unchanged') {
        lines.push(diff.content);
        this.lineChoices[resultLineIndex] = 'both';
        resultLineIndex++;
      } else if (diff.type === 'added') {
        lines.push(diff.content);
        this.lineChoices[resultLineIndex] = 'modified';
        resultLineIndex++;
      } else if (diff.type === 'deleted') {
        // 删除的行默认不包含，但用户可以选择保留
        // 这里先不包含，用户可以通过行操作添加
      }
    });

    return lines.join('\n');
  }

  // 标记差异行并添加操作按钮
  markDiffLines() {
    if (!this.mergeResultEditor || !this.diffResult) return;

    const decorations = [];
    const model = this.mergeResultEditor.getModel();
    if (!model) return;

    let resultLineIndex = 0;

    this.diffResult.forEach((diff, index) => {
      if (diff.type === 'unchanged') {
        resultLineIndex++;
      } else if (diff.type === 'added') {
        // 新增的行：绿色背景
        if (resultLineIndex < model.getLineCount()) {
          decorations.push({
            range: new monaco.Range(resultLineIndex + 1, 1, resultLineIndex + 1, model.getLineLength(resultLineIndex + 1) + 1),
            options: {
              isWholeLine: true,
              className: 'diff-line-added',
              glyphMarginClassName: 'diff-glyph-added',
              glyphMarginHoverMessage: { value: '新增的行 - 点击左侧按钮选择使用原始或修改版本' },
              minimap: {
                color: { id: 'minimap.diffLineAdded' },
                position: 1
              },
              overviewRuler: {
                color: { id: 'editorOverviewRuler.addedForeground' },
                position: 1
              }
            }
          });
        }
        resultLineIndex++;
      } else if (diff.type === 'deleted') {
        // 删除的行：检查是否在合并结果中
        const mergedLines = this.mergeResultEditor.getValue().split('\n');
        if (resultLineIndex < mergedLines.length && mergedLines[resultLineIndex] === diff.content) {
          // 如果这行被保留了，标记为删除但保留
          decorations.push({
            range: new monaco.Range(resultLineIndex + 1, 1, resultLineIndex + 1, model.getLineLength(resultLineIndex + 1) + 1),
            options: {
              isWholeLine: true,
              className: 'diff-line-deleted',
              glyphMarginClassName: 'diff-glyph-deleted',
              glyphMarginHoverMessage: { value: '删除的行 - 点击左侧按钮选择保留或删除' },
              minimap: {
                color: { id: 'minimap.diffLineDeleted' },
                position: 1
              },
              overviewRuler: {
                color: { id: 'editorOverviewRuler.deletedForeground' },
                position: 1
              }
            }
          });
          resultLineIndex++;
        }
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

  // 处理行级别的操作
  handleLineAction(lineNumber) {
    if (!this.mergeResultEditor || !this.diffResult) return;

    const model = this.mergeResultEditor.getModel();
    if (!model) return;

    const lineContent = model.getLineContent(lineNumber);
    const mergedLines = this.mergeResultEditor.getValue().split('\n');

    // 找到这一行对应的差异
    let currentLineIndex = 0;
    let targetDiff = null;

    for (const diff of this.diffResult) {
      if (diff.type === 'unchanged') {
        currentLineIndex++;
        if (currentLineIndex === lineNumber) {
          // 未变更的行，不需要操作
          return;
        }
      } else if (diff.type === 'added') {
        currentLineIndex++;
        if (currentLineIndex === lineNumber) {
          targetDiff = diff;
          break;
        }
      } else if (diff.type === 'deleted') {
        // 检查这行是否在合并结果中
        if (currentLineIndex < mergedLines.length && mergedLines[currentLineIndex] === diff.content) {
          currentLineIndex++;
          if (currentLineIndex === lineNumber) {
            targetDiff = diff;
            break;
          }
        }
      }
    }

    if (!targetDiff) return;

    // 显示操作菜单
    this.showLineActionMenu(lineNumber, targetDiff);
  }

  // 显示行操作菜单
  showLineActionMenu(lineNumber, diff) {
    // 移除已存在的菜单
    const existingMenu = document.querySelector('.line-action-menu');
    if (existingMenu) {
      document.body.removeChild(existingMenu);
    }

    // 创建操作菜单
    const menu = document.createElement('div');
    menu.className = 'line-action-menu';
    menu.innerHTML = `
      <button class="line-action-btn accept-original" data-action="original">使用原始版本</button>
      <button class="line-action-btn accept-modified" data-action="modified">使用修改版本</button>
      ${diff.type === 'deleted' ? '<button class="line-action-btn remove-line" data-action="remove">删除此行</button>' : ''}
    `;

    // 获取行位置
    const position = this.mergeResultEditor.getScrolledVisiblePosition({ lineNumber, column: 1 });
    if (!position) return;

    const editorDom = this.mergeResultEditor.getDomNode();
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
        this.applyLineAction(lineNumber, diff, action);
        document.body.removeChild(menu);
      });
    });

    // 点击外部关闭菜单
    const closeMenu = (e) => {
      if (!menu.contains(e.target)) {
        if (document.body.contains(menu)) {
          document.body.removeChild(menu);
        }
        document.removeEventListener('click', closeMenu);
      }
    };
    setTimeout(() => {
      document.addEventListener('click', closeMenu);
    }, 100);
  }

  // 应用行操作
  applyLineAction(lineNumber, diff, action) {
    if (!this.mergeResultEditor) return;

    const model = this.mergeResultEditor.getModel();
    if (!model) return;

    const mergedLines = this.mergeResultEditor.getValue().split('\n');

    if (action === 'original') {
      // 使用原始版本
      if (diff.type === 'added') {
        // 如果是新增的行，需要找到对应的原始行
        const originalLines = this.originalEditor.getValue().split('\n');
        // 查找原始代码中对应的行
        let origLineIndex = 0;
        for (const d of this.diffResult) {
          if (d === diff) break;
          if (d.type === 'unchanged' || d.type === 'deleted') origLineIndex++;
        }
        if (origLineIndex < originalLines.length) {
          mergedLines[lineNumber - 1] = originalLines[origLineIndex];
          this.lineChoices[lineNumber - 1] = 'original';
        }
      } else if (diff.type === 'deleted') {
        // 删除的行，保留原始版本
        mergedLines[lineNumber - 1] = diff.content;
        this.lineChoices[lineNumber - 1] = 'original';
      }
    } else if (action === 'modified') {
      // 使用修改版本
      if (diff.type === 'added' && diff.modifiedLine !== null) {
        const modifiedLines = this.modifiedEditor.getValue().split('\n');
        if (diff.modifiedLine < modifiedLines.length) {
          mergedLines[lineNumber - 1] = modifiedLines[diff.modifiedLine];
          this.lineChoices[lineNumber - 1] = 'modified';
        }
      }
    } else if (action === 'remove') {
      // 删除此行
      mergedLines.splice(lineNumber - 1, 1);
      delete this.lineChoices[lineNumber - 1];
    }

    // 更新编辑器内容
    const newContent = mergedLines.join('\n');
    this.mergeResultEditor.setValue(newContent);

    // 重新标记差异
    setTimeout(() => {
      this.markDiffLines();
    }, 100);

    Toast.success(`已${action === 'original' ? '使用原始版本' : action === 'modified' ? '使用修改版本' : '删除此行'}`);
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
        if (!this.originalEditor || !this.modifiedEditor) {
          Toast.error('编辑器未初始化');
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

        const resetTimer = setTimeout(() => {
          try {
            // 重置代码到初始状态
            this.originalEditor.setValue(originalCode);
            this.modifiedEditor.setValue(modifiedCode);
            // 重新计算差异
            this.diffResult = computeDiff(originalCode, modifiedCode);
            this.lineChoices = {};
            // 默认合并栏展示更改后的代码
            const initialMergedCode = modifiedCode;
            if (this.mergeResultEditor) {
              this.mergeResultEditor.setValue(initialMergedCode);
              // 重新标记差异行
      setTimeout(() => {
                this.markDiffLines();
              }, 100);
            }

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

        // 保存定时器引用
        resetBtn._resetTimer = resetTimer;
    });
    }

    // 9. Merge Button (Simulation)
    const mergeBtn = document.getElementById('merge-btn');
    if (!mergeBtn) {
      console.warn('Merge button not found');
    } else {
    mergeBtn.addEventListener('click', () => {
        if (!this.originalEditor || !this.modifiedEditor) {
          Toast.error('编辑器未初始化');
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

        // Simulate merge operation
        const mergeTimer = setTimeout(() => {
          try {
            // 获取合并结果编辑器中的代码
            const mergedCode = this.mergeResultEditor ? this.mergeResultEditor.getValue() : this.modifiedEditor.getValue();
            console.log('Merged Content:', mergedCode);

            // 显示单独的合并结果卡片页面
            this.showMergeResultCard(mergedCode);

            // Restore button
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

        // 保存定时器引用
        mergeBtn._mergeTimer = mergeTimer;
      });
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

    window.addEventListener('resize', handleResize);

    // 保存清理函数以便后续使用
    this._resizeHandler = handleResize;

    // 11. 关闭合并结果按钮（已移除，合并结果集成到三栏布局中）

    // 12. 合并操作按钮
    const acceptCurrentBtn = document.getElementById('accept-current-btn');
    const acceptIncomingBtn = document.getElementById('accept-incoming-btn');
    const acceptBothBtn = document.getElementById('accept-both-btn');

    if (acceptCurrentBtn) {
      acceptCurrentBtn.addEventListener('click', () => {
        this.acceptCurrentChanges();
      });
    }

    if (acceptIncomingBtn) {
      acceptIncomingBtn.addEventListener('click', () => {
        this.acceptIncomingChanges();
      });
    }

    if (acceptBothBtn) {
      acceptBothBtn.addEventListener('click', () => {
        this.acceptBothChanges();
      });
    }
  }

  // 接受当前更改（使用原始代码）
  acceptCurrentChanges() {
    if (!this.originalEditor || !this.mergeResultEditor) return;

    const currentCode = this.originalEditor.getValue();
    this.mergeResultEditor.setValue(currentCode);
    Toast.success('已接受当前更改');
  }

  // 接受传入更改（使用修改后的代码）
  acceptIncomingChanges() {
    if (!this.modifiedEditor || !this.mergeResultEditor) return;

    const incomingCode = this.modifiedEditor.getValue();
    this.mergeResultEditor.setValue(incomingCode);
    Toast.success('已接受传入更改');
  }

  // 接受两者（智能合并两个版本）
  acceptBothChanges() {
    if (!this.originalEditor || !this.modifiedEditor || !this.mergeResultEditor) return;

    const currentCode = this.originalEditor.getValue();
    const incomingCode = this.modifiedEditor.getValue();

    // 智能合并策略：尝试识别差异并合并
    const currentLines = currentCode.split('\n');
    const incomingLines = incomingCode.split('\n');

    // 简单的合并：保留两个版本，用注释分隔
    // 在实际应用中，这里可以使用更复杂的 diff 算法
    const mergedCode = `// ========== 当前版本 (Current) ==========\n${currentCode}\n\n// ========== 传入版本 (Incoming) ==========\n${incomingCode}\n\n// ========== 请手动选择需要的代码 ==========`;
    this.mergeResultEditor.setValue(mergedCode);

    // 聚焦到编辑器
    this.mergeResultEditor.focus();
    Toast.success('已接受两者，请手动调整合并结果');
  }

  hideLoading() {
    if (this.loadingOverlay) {
      this.loadingOverlay.style.opacity = '0';
      setTimeout(() => {
        this.loadingOverlay.remove();
      }, 500);
    }
  }

  showMergeResult(mergedCode) {
    if (!this.mergeResultContainer || !this.resultPane || !this.mergePaneTitle) {
      console.warn('Merge result elements not found');
      return;
    }

    // 创建或更新合并结果编辑器 - 可编辑模式
    if (!this.mergeResultEditor) {
      this.mergeResultEditor = monaco.editor.create(this.mergeResultContainer, {
        value: mergedCode,
        language: 'javascript',
        theme: 'vs',
        readOnly: false, // 可编辑，类似 VS Code
        automaticLayout: true,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        fontFamily: 'Menlo, Monaco, "Courier New", monospace',
        fontSize: 14,
        lineHeight: 24,
        padding: { top: 16, bottom: 16 },
        wordWrap: 'off'
      });

      // 同步合并结果编辑器的滚动
      this.mergeResultEditor.onDidScrollChange((e) => {
        if (this.originalEditor) {
          this.originalEditor.setScrollTop(e.scrollTop);
          this.originalEditor.setScrollLeft(e.scrollLeft);
        }
        if (this.modifiedEditor) {
          this.modifiedEditor.setScrollTop(e.scrollTop);
          this.modifiedEditor.setScrollLeft(e.scrollLeft);
        }
      });
    } else {
      this.mergeResultEditor.setValue(mergedCode);
    }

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
