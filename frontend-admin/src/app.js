import * as monaco from 'monaco-editor';
import { computeDiff, hasChanges, buildMergedLines } from './utils/diff.js';

// --- Utils: Toast System ---
export class Toast {
  // 惰性获取容器，避免模块加载时 DOM 尚未就绪
  static get container() {
    return document.getElementById('toast-container');
  }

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
    this.lineChoices = {}; // 存储每行的选择：'original' | 'modified' | 'both'
    // 合并栏逐行状态（与编辑器行一一对应，是装饰/行操作/最终合并的唯一依据）：
    // 'added' 新增 | 'pending' 待移除删除行 | 'kept' 已保留删除行 | 'unchanged' 未变更 | 'user' 用户手动编辑行
    this._lineStates = [];
    this._lineContents = []; // 合并栏行内容快照（用于解析内容变化事件的行槽归属）
    this._programmaticEdit = false; // 程序化 setValue 期间为 true，跳过变化事件的增量维护
    this._resultFinalized = false; // 合并栏已被用户决策接管（接受当前/传入/手动编辑），确认合并直接取当前内容
    this._initPromise = null; // 初始化锁：并发调用 init() 共享同一流程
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
    if (this._updateDiffTimer) {
      clearTimeout(this._updateDiffTimer);
      this._updateDiffTimer = null;
    }

    if (this._recomputeTimer) {
      clearTimeout(this._recomputeTimer);
      this._recomputeTimer = null;
    }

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
    // 幂等保护：初始化开始时就锁定，等待期间的并发调用共享同一流程，不会重复创建编辑器
    if (this._initPromise) return this._initPromise;

    this._initPromise = (async () => {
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
        // 失败后允许重试
        this._initPromise = null;
      }
    })();

    return this._initPromise;
  }

  initEditor() {
    // Clean up loading overlay text
    if (this.loadingOverlay) this.loadingOverlay.style.display = 'none';

    // 重置编辑器相关状态，防止重复初始化时状态残留
    this._glyphMarginClickBound = false;
    this._diffDecorations = [];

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
    this.lineChoices = {};
    this._diffDirty = false;
    this._resultFinalized = false;

    // 合并栏逐行状态：基于差异结果构建（删除行默认可见，标记为待移除）
    const mergedLines = buildMergedLines(this.diffResult);
    this._lineStates = mergedLines.map(line => this._toLineState(line));
    this._lineContents = mergedLines.map(line => line.content);
    const initialMergedCode = this._lineContents.join('\n');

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

    // 监听编辑器内容变化：手动编辑时增量维护逐行状态，并刷新差异标记
    this.mergeResultEditor.onDidChangeModelContent((e) => {
      this._onMergeContentChanged(e);
    });

    // 监听原始/修改编辑器内容变化，自动重算差异并重建合并状态
    this.bindDiffRecompute();

    // 同步滚动
    this.syncEditorScroll();
  }

  // 监听原始/修改编辑器的内容变化，防抖后重算差异
  bindDiffRecompute() {
    if (!this.originalEditor || !this.modifiedEditor) return;

    const scheduleRecompute = () => {
      this._diffDirty = true;
      clearTimeout(this._recomputeTimer);
      this._recomputeTimer = setTimeout(() => {
        this.recomputeDiff({ silent: true });
      }, 500);
    };

    this.originalEditor.onDidChangeModelContent(scheduleRecompute);
    this.modifiedEditor.onDidChangeModelContent(scheduleRecompute);
  }

  // 重新计算差异并重建合并状态（明确的计算动作，也供内容变化时自动调用）
  recomputeDiff({ silent = false } = {}) {
    if (!this.originalEditor || !this.modifiedEditor || !this.mergeResultEditor) {
      if (!silent) {
        Toast.error('编辑器尚未准备好，请稍后重试');
      }
      return false;
    }

    clearTimeout(this._recomputeTimer);

    const originalValue = this.originalEditor.getValue();
    const modifiedValue = this.modifiedEditor.getValue();

    // 重算差异并重置合并状态（之前的逐行选择一并清除）
    this.diffResult = computeDiff(originalValue, modifiedValue);
    this.lineChoices = {};
    this._diffDirty = false;
    this._resultFinalized = false;

    // 重建合并栏：删除行默认可见（标记为待移除），可逐行保留或移除
    const mergedLines = buildMergedLines(this.diffResult);
    this._lineStates = mergedLines.map(line => this._toLineState(line));
    this._replaceMergeContent(mergedLines.map(line => line.content).join('\n'));

    if (!silent) {
      if (hasChanges(this.diffResult)) {
        Toast.success('差异已重新计算');
      } else {
        Toast.show('两份代码内容相同，没有差异', 'info');
      }
    }
    return true;
  }

  // 将 buildMergedLines 的输出转换为逐行状态条目
  _toLineState(line) {
    const diff = line.diff;
    if (diff && diff.type === 'added') return { state: 'added', diff };
    if (diff && diff.type === 'deleted') return { state: line.pendingRemoval ? 'pending' : 'kept', diff };
    return { state: 'unchanged', diff: diff || null };
  }

  // 程序化替换合并栏内容：期间跳过变化事件的增量维护，并同步行内容快照与装饰
  _replaceMergeContent(code) {
    if (!this.mergeResultEditor) return;

    this._programmaticEdit = true;
    try {
      this.mergeResultEditor.setValue(code);
    } finally {
      this._programmaticEdit = false;
    }
    this._lineContents = code.split('\n');
    // 状态数组与内容行数保持等长（空差异时编辑器仍有 1 个空行）
    while (this._lineStates.length < this._lineContents.length) {
      this._lineStates.push({ state: 'unchanged', diff: null });
    }
    this._lineStates.length = this._lineContents.length;
    this.markDiffLines();
  }

  // 合并栏内容变化：手动编辑时按 changes 增量维护逐行状态（不按旧差异行号对齐）
  _onMergeContentChanged(e) {
    if (!this._programmaticEdit) {
      const changes = (e && Array.isArray(e.changes)) ? e.changes : [];
      // 从后往前应用，避免行号偏移
      const sorted = [...changes].sort((a, b) => b.range.startLineNumber - a.range.startLineNumber);
      for (const change of sorted) {
        this._applyChangeToLineStates(change);
      }
      if (changes.length) {
        // 用户手动编辑过合并栏：确认合并时以当前内容为准
        this._resultFinalized = true;
      }
      this._lineContents = this.mergeResultEditor.getValue().split('\n');
    }

    // 延迟刷新装饰，避免频繁触发
    clearTimeout(this._updateDiffTimer);
    this._updateDiffTimer = setTimeout(() => {
      this.markDiffLines();
    }, 300);
  }

  // 依据单个 content change 维护 _lineStates 行槽：
  // 被用户编辑影响的行槽一律转为 'user'（用户内容始终保留，不参与待移除过滤），
  // 未受影响的行槽保持原状态，从而手动插删行后过滤仍然正确。
  _applyChangeToLineStates(change) {
    const states = this._lineStates;
    if (!Array.isArray(states) || !change || !change.range) return;

    const { startLineNumber: sL, startColumn: sC, endLineNumber: eL, endColumn: eC } = change.range;
    const segs = change.text ? change.text.split('\n') : [];
    const userEntry = () => ({ state: 'user', diff: null });

    if (sL === eL) {
      // 行内编辑：该行槽始终存在（可能分裂出更多行），全部转为 user
      const newCount = Math.max(1, segs.length);
      states.splice(sL - 1, 1, ...Array.from({ length: newCount }, userEntry));
      return;
    }

    // 跨行编辑：start 行前缀幸存（sC>1）、end 行后缀幸存（eC 未覆盖到行尾，eC===1 表示 range 止于行首）
    const startSurvives = sC > 1;
    const endLine = (this._lineContents || [])[eL - 1] || '';
    const endSurvives = eC === 1 || eC <= endLine.length;

    if (segs.length === 0) {
      // 纯删除：start 幸存槽只剩前缀（内容已变，转 user）；
      // end 幸存槽若 range 止于行首（eC===1）则内容原封不动，保留原状态（待移除过滤不错位）
      const slots = [];
      if (startSurvives) slots.push(userEntry());
      if (endSurvives) {
        slots.push(eC === 1 ? (states[eL - 1] || userEntry()) : userEntry());
      }
      states.splice(sL - 1, eL - sL + 1, ...slots);
      return;
    }

    // 插入文本：首尾段拼入幸存槽，受影响槽内容均变化，全部转为 user
    states.splice(sL - 1, eL - sL + 1, ...Array.from({ length: segs.length }, userEntry));
  }

  // 从合并编辑器提取最终合并代码：
  // 基于合并栏当前内容与逐行状态过滤——仅剔除"待移除"的删除行，
  // 不按旧差异行号对齐，手动插删行后也不会删错或丢失用户内容
  extractFinalCode() {
    if (!this.mergeResultEditor) return '';

    const editorLines = this.mergeResultEditor.getValue().split('\n');
    const states = this._lineStates || [];

    return editorLines
      .filter((_, index) => !states[index] || states[index].state !== 'pending')
      .join('\n');
  }

  // 标记差异行并添加操作按钮
  markDiffLines() {
    if (!this.mergeResultEditor) return;

    const model = this.mergeResultEditor.getModel();
    if (!model) return;

    const decorations = [];
    // 基于逐行状态（与编辑器行一一对应）确定装饰，
    // 不按旧差异行号对齐，手动插删行后装饰依然正确
    const states = this._lineStates || [];
    const lineCount = model.getLineCount();

    states.forEach((entry, index) => {
      if (!entry) return;

      const lineNumber = index + 1;
      // 行号越界保护
      if (lineNumber < 1 || lineNumber > lineCount) return;

      let className;
      let glyphClassName;
      let hoverMessage;
      let isDeletedStyle = false;

      if (entry.state === 'added') {
        // 新增的行：绿色背景
        className = 'diff-line-added';
        glyphClassName = 'diff-glyph-added';
        hoverMessage = '新增的行 - 点击左侧按钮选择使用原始或修改版本';
      } else if (entry.state === 'pending') {
        // 删除的行（待移除，不进入合并结果）：红色背景，仍可见可操作
        className = 'diff-line-deleted';
        glyphClassName = 'diff-glyph-deleted';
        hoverMessage = '删除的行（待移除，不进入合并结果）- 点击左侧按钮选择保留或移除';
        isDeletedStyle = true;
      } else if (entry.state === 'kept') {
        // 删除的行（已保留）：蓝色背景
        className = 'diff-line-kept';
        glyphClassName = 'diff-glyph-kept';
        hoverMessage = '删除的行（已保留，将进入合并结果）- 点击左侧按钮可移除';
        isDeletedStyle = true;
      } else {
        // 未变更行与用户手动编辑行：无差异装饰
        return;
      }

      decorations.push({
        range: new monaco.Range(lineNumber, 1, lineNumber, model.getLineLength(lineNumber) + 1),
        options: {
          isWholeLine: true,
          className,
          glyphMarginClassName: glyphClassName,
          glyphMarginHoverMessage: { value: hoverMessage },
          minimap: {
            color: { id: isDeletedStyle ? 'minimap.diffLineDeleted' : 'minimap.diffLineAdded' },
            position: 1
          },
          overviewRuler: {
            color: { id: isDeletedStyle ? 'editorOverviewRuler.deletedForeground' : 'editorOverviewRuler.addedForeground' },
            position: 1
          }
        }
      });
    });

    // 应用装饰
    this._diffDecorations = this.mergeResultEditor.deltaDecorations(this._diffDecorations || [], decorations);

    // 添加 glyph margin 点击事件（只绑定一次）
    if (!this._glyphMarginClickBound) {
      this.mergeResultEditor.onMouseDown((e) => {
        if (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) {
          const lineNumber = e.target.position && e.target.position.lineNumber;
          if (lineNumber) {
            this.handleLineAction(lineNumber);
          }
        }
      });
      this._glyphMarginClickBound = true;
    }
  }

  // 处理行级别的操作
  handleLineAction(lineNumber) {
    if (!this.mergeResultEditor) return;

    const model = this.mergeResultEditor.getModel();
    if (!model) return;

    // 行号越界保护
    if (lineNumber < 1 || lineNumber > model.getLineCount()) return;

    // 通过逐行状态定位该行（与 markDiffLines 使用同一套对齐，不受手动编辑影响）
    const entry = (this._lineStates || [])[lineNumber - 1];
    if (!entry || (entry.state !== 'added' && entry.state !== 'pending' && entry.state !== 'kept')) {
      // 未变更行与用户手动编辑行不需要操作
      return;
    }

    // 显示操作菜单
    this.showLineActionMenu(lineNumber, entry);
  }

  // 显示行操作菜单
  showLineActionMenu(lineNumber, entry) {
    // 移除已存在的菜单
    const existingMenu = document.querySelector('.line-action-menu');
    if (existingMenu) {
      document.body.removeChild(existingMenu);
    }

    // 创建操作菜单：删除行可逐行保留或移除；新增行可选择原始（移除）或修改（保留）版本
    const menu = document.createElement('div');
    menu.className = 'line-action-menu';
    if (entry.state === 'pending' || entry.state === 'kept') {
      menu.innerHTML = `
        <button class="line-action-btn accept-modified" data-action="keep">保留此行</button>
        <button class="line-action-btn remove-line" data-action="remove">移除此行</button>
      `;
    } else {
      menu.innerHTML = `
        <button class="line-action-btn accept-original" data-action="original">使用原始版本（移除）</button>
        <button class="line-action-btn accept-modified" data-action="modified">使用修改版本（保留）</button>
      `;
    }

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
        this.applyLineAction(lineNumber, entry, action);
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

  // 应用行操作：直接维护逐行状态与编辑器内容，保持二者一一对应
  applyLineAction(lineNumber, entry, action) {
    if (!this.mergeResultEditor || !entry) return;

    const lines = this.mergeResultEditor.getValue().split('\n');

    // 行号越界保护
    if (lineNumber < 1 || lineNumber > lines.length) return;

    let toastMsg = '';

    if (entry.state === 'added') {
      if (action === 'original' || action === 'remove') {
        // 原始版本中不存在该新增行：从合并栏移除该行槽
        lines.splice(lineNumber - 1, 1);
        this._lineStates.splice(lineNumber - 1, 1);
        if (entry.diff) entry.diff.excluded = true;
        this._setEditorLines(lines);
        toastMsg = action === 'original' ? '已使用原始版本（移除新增行）' : '已删除此行';
      } else if (action === 'modified') {
        // 恢复为修改版本的内容（用户可能编辑过该行）
        if (entry.diff && this.modifiedEditor && entry.diff.modifiedLine !== null) {
          const modifiedLines = this.modifiedEditor.getValue().split('\n');
          if (entry.diff.modifiedLine < modifiedLines.length) {
            lines[lineNumber - 1] = modifiedLines[entry.diff.modifiedLine];
            this._setEditorLines(lines);
          }
        }
        if (entry.diff) entry.diff.excluded = false;
        toastMsg = '已使用修改版本（保留新增行）';
      } else {
        return;
      }
    } else if (entry.state === 'pending' || entry.state === 'kept') {
      if (action === 'keep') {
        // 保留该删除行：进入最终合并结果（仅切换状态，不改动用户可见内容）
        entry.state = 'kept';
        if (entry.diff) {
          entry.diff.retained = true;
          entry.diff.removed = false;
        }
        toastMsg = '已保留此行';
      } else if (action === 'remove') {
        // 从视图中移除该删除行槽
        lines.splice(lineNumber - 1, 1);
        this._lineStates.splice(lineNumber - 1, 1);
        if (entry.diff) {
          entry.diff.retained = false;
          entry.diff.removed = true;
        }
        this._setEditorLines(lines);
        toastMsg = '已移除此行';
      } else {
        return;
      }
    } else {
      return;
    }

    // 重新标记差异
    setTimeout(() => {
      this.markDiffLines();
    }, 100);

    Toast.success(toastMsg);
  }

  // 程序化更新合并栏行内容（行操作后调用），同步行内容快照
  _setEditorLines(lines) {
    this._programmaticEdit = true;
    try {
      this.mergeResultEditor.setValue(lines.join('\n'));
    } finally {
      this._programmaticEdit = false;
    }
    this._lineContents = lines.slice();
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

    // 7.5 Recompute Diff Button（明确的计算动作）
    const recomputeBtn = document.getElementById('recompute-btn');
    if (!recomputeBtn) {
      console.warn('Recompute button not found');
    } else {
      recomputeBtn.addEventListener('click', () => {
        this.recomputeDiff();
      });
    }

    // 8. Reset Button
    const resetBtn = document.getElementById('reset-btn');
    if (!resetBtn) {
      console.warn('Reset button not found');
    } else {
    resetBtn.addEventListener('click', () => {
        if (!this.originalEditor || !this.modifiedEditor || !this.mergeResultEditor) {
          Toast.error('编辑器尚未准备好，请稍后重试');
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
            // 重置代码到初始状态（setValue 会触发自动重算，这里同步重算一次确保状态立即一致）
            this.originalEditor.setValue(originalCode);
            this.modifiedEditor.setValue(modifiedCode);
            // 重新计算差异并重建合并状态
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
        if (!this.originalEditor || !this.modifiedEditor || !this.mergeResultEditor) {
          Toast.error('编辑器尚未准备好，请稍后重试');
          return;
        }

        // 明确的计算动作：若两侧内容在自动重算防抖窗口内有变动，先同步重算
        if (this._diffDirty) {
          this.recomputeDiff({ silent: true });
        }

        // 没有差异且合并栏未被用户接管（接受当前/传入/手动编辑）时给出正常提示，不进入合并流程
        if (!this._resultFinalized && !hasChanges(this.diffResult)) {
          Toast.show('两份代码内容相同，没有需要合并的差异', 'info');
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
            // 提取最终合并代码（过滤待移除的删除行，保留用户手动编辑）
            const mergedCode = this.extractFinalCode();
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
    if (!this.originalEditor || !this.mergeResultEditor) {
      Toast.error('编辑器尚未准备好，请稍后重试');
      return;
    }

    const currentCode = this.originalEditor.getValue();
    this._finalizeMergeContent(currentCode);
    Toast.success('已接受当前更改');
  }

  // 接受传入更改（使用修改后的代码）
  acceptIncomingChanges() {
    if (!this.modifiedEditor || !this.mergeResultEditor) {
      Toast.error('编辑器尚未准备好，请稍后重试');
      return;
    }

    const incomingCode = this.modifiedEditor.getValue();
    this._finalizeMergeContent(incomingCode);
    Toast.success('已接受传入更改');
  }

  // 接受两者（智能合并两个版本）
  acceptBothChanges() {
    if (!this.originalEditor || !this.modifiedEditor || !this.mergeResultEditor) {
      Toast.error('编辑器尚未准备好，请稍后重试');
      return;
    }

    const currentCode = this.originalEditor.getValue();
    const incomingCode = this.modifiedEditor.getValue();

    // 简单的合并：保留两个版本，用注释分隔
    const mergedCode = `// ========== 当前版本 (Current) ==========\n${currentCode}\n\n// ========== 传入版本 (Incoming) ==========\n${incomingCode}\n\n// ========== 请手动选择需要的代码 ==========`;
    this._finalizeMergeContent(mergedCode);

    // 聚焦到编辑器
    this.mergeResultEditor.focus();
    Toast.success('已接受两者，请手动调整合并结果');
  }

  // 用户以整份内容接管合并栏（接受当前/传入/两者）：
  // 同步重建逐行状态——所有行视为用户内容（不再有待移除过滤），
  // 确认合并时直接以合并栏当前内容为最终结果
  _finalizeMergeContent(code) {
    this._lineStates = code.split('\n').map(() => ({ state: 'user', diff: null }));
    this._resultFinalized = true;
    this._replaceMergeContent(code);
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
