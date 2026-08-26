// 测试专用 monaco-editor stub：由 vite.config.js 中的 monaco-test-stub 插件在
// vitest 环境下把 `monaco-editor` 及其 `?worker` 子路径全部重定向到这里，
// 避免在 jsdom 中加载真实 Monaco。测试可通过 create.mock / editors 做断言。
import { vi } from 'vitest';

export const editors = [];

export const create = vi.fn((container, options = {}) => {
  const editor = {
    container,
    disposed: false,
    // 追踪编辑器内容：setValue 会像真实 Monaco 一样触发内容变更回调
    _value: options.value ?? '',
    _changeListeners: [],
    dispose: vi.fn(function dispose() {
      this.disposed = true;
    }),
    layout: vi.fn(),
    updateOptions: vi.fn(),
    focus: vi.fn(),
    setValue: vi.fn(function setValue(value) {
      this._value = value;
      this._changeListeners.forEach((cb) => cb());
    }),
    getValue: vi.fn(function getValue() {
      return this._value;
    }),
    getModel: vi.fn(() => ({
      getLineCount: vi.fn(() => 1),
      getLineLength: vi.fn(() => 0)
    })),
    deltaDecorations: vi.fn(() => []),
    onDidChangeModelContent: vi.fn((cb) => {
      editor._changeListeners.push(cb);
      return { dispose: vi.fn() };
    }),
    onMouseDown: vi.fn(() => ({ dispose: vi.fn() })),
    onDidScrollChange: vi.fn(() => ({ dispose: vi.fn() })),
    setScrollTop: vi.fn(),
    setScrollLeft: vi.fn(),
    getOption: vi.fn(() => 24),
    getScrolledVisiblePosition: vi.fn(() => null),
    getDomNode: vi.fn(() => null)
  };
  editors.push(editor);
  return editor;
});

export const editor = {
  create,
  MouseTargetType: { GUTTER_GLYPH_MARGIN: 7 },
  EditorOption: { lineHeight: 46 }
};

export class Range {
  constructor() {}
}

export const reset = () => {
  editors.length = 0;
  create.mockClear();
};
