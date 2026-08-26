// test/monaco-stub.js
// 轻量 Monaco 桩：仅实现 DiffApp 用到的 API，便于在 jsdom 下做交互回归测试。
// 不渲染真实编辑器，只维护文本模型与必要的事件/装饰接口。

class FakeModel {
  constructor(value) {
    this.setValue(value);
  }
  setValue(value) {
    this._value = value == null ? '' : String(value);
    this._lines = this._value.split('\n');
  }
  getValue() {
    return this._value;
  }
  getLineCount() {
    // 与 monaco 一致：空串也算 1 行
    return this._lines.length;
  }
  getLineContent(n) {
    return this._lines[n - 1] ?? '';
  }
  getLineLength(n) {
    return (this._lines[n - 1] ?? '').length;
  }
}

class FakeEditor {
  constructor(container, options = {}) {
    this.container = container;
    this.options = { ...options };
    this._model = new FakeModel(options.value ?? '');
    this._decorations = [];
    this._decoSeq = 0;
    this._listeners = {
      contentChange: [],
      scroll: [],
      mouseDown: [],
    };
    this._disposed = false;
  }
  getModel() {
    return this._disposed ? null : this._model;
  }
  getValue() {
    return this._model.getValue();
  }
  setValue(v) {
    this._model.setValue(v);
    // 模拟内容变更事件
    this._listeners.contentChange.forEach((cb) => cb({}));
  }
  onDidChangeModelContent(cb) {
    this._listeners.contentChange.push(cb);
    return { dispose() {} };
  }
  onDidScrollChange(cb) {
    this._listeners.scroll.push(cb);
    return { dispose() {} };
  }
  onMouseDown(cb) {
    this._listeners.mouseDown.push(cb);
    return { dispose() {} };
  }
  deltaDecorations(oldIds, newDecos) {
    // 返回新的装饰 id 列表，并记录当前装饰用于断言
    const ids = newDecos.map(() => `d${this._decoSeq++}`);
    this._decorations = newDecos.map((d, i) => ({ id: ids[i], ...d }));
    return ids;
  }
  getScrolledVisiblePosition() {
    return { top: 0, left: 0 };
  }
  getDomNode() {
    return this.container || { getBoundingClientRect: () => ({ top: 0, left: 0 }) };
  }
  getOption() {
    return 24; // lineHeight 等，返回一个数值即可
  }
  updateOptions(o) {
    this.options = { ...this.options, ...o };
  }
  setScrollTop() {}
  setScrollLeft() {}
  layout() {}
  focus() {}
  dispose() {
    this._disposed = true;
  }
  // 测试辅助：触发 glyph margin 点击
  _fireGlyphClick(lineNumber) {
    this._listeners.mouseDown.forEach((cb) =>
      cb({ target: { type: MouseTargetType.GUTTER_GLYPH_MARGIN, position: { lineNumber } } })
    );
  }
}

class Range {
  constructor(sl, sc, el, ec) {
    this.startLineNumber = sl;
    this.startColumn = sc;
    this.endLineNumber = el;
    this.endColumn = ec;
  }
}

const MouseTargetType = { GUTTER_GLYPH_MARGIN: 2 };
const EditorOption = { lineHeight: 66 };

// 记录所有创建过的编辑器，方便测试统计“是否重复初始化”
const created = [];

const editorApi = {
  create(container, options) {
    const ed = new FakeEditor(container, options);
    created.push(ed);
    return ed;
  },
  MouseTargetType,
  EditorOption,
  _created: created,
  _reset() {
    created.length = 0;
  },
};

const monaco = {
  editor: editorApi,
  Range,
};

// main.js 使用 `import * as monaco from 'monaco-editor'`，因此需要把
// editor / Range 作为“命名导出”暴露，命名空间对象上才能取到 monaco.editor。
export default monaco;
export { monaco, editorApi as editor, Range, FakeEditor, FakeModel, MouseTargetType, EditorOption };
