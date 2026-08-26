import { describe, it, expect } from 'vitest';
import {
  splitLines,
  computeDiff,
  hasChanges,
  groupHunks,
  defaultHunkState,
  buildMergedLines,
  buildMergePlan,
  planToText
} from './diff.js';

// 辅助：把所有差异块统一设置为某个选择
function allHunkStates(blocks, state) {
  const states = new Map();
  for (const block of blocks) {
    if (block.type === 'hunk') states.set(block.id, state);
  }
  return states;
}

// 辅助：取差异中的类型序列
function types(diff) {
  return diff.map((d) => d.type);
}

// 辅助：取合并计划行的类型序列
function planKinds(lines) {
  return lines.map((l) => l.kind);
}

describe('splitLines - 空内容处理', () => {
  it('空字符串/null/undefined 返回 0 行（不产生幻影空行）', () => {
    expect(splitLines('')).toEqual([]);
    expect(splitLines(null)).toEqual([]);
    expect(splitLines(undefined)).toEqual([]);
  });

  it('正常内容按换行拆分', () => {
    expect(splitLines('a\nb')).toEqual(['a', 'b']);
    expect(splitLines('single')).toEqual(['single']);
  });
});

describe('computeDiff - 空内容', () => {
  it('两侧都为空时没有任何差异', () => {
    expect(computeDiff('', '')).toEqual([]);
    expect(hasChanges(computeDiff('', ''))).toBe(false);
  });

  it('null/undefined 输入不抛错', () => {
    expect(() => computeDiff(null, undefined)).not.toThrow();
    expect(() => computeDiff('a', null)).not.toThrow();
  });

  it('从空到有内容：全部为新增，行号正确', () => {
    const diff = computeDiff('', 'a\nb');
    expect(types(diff)).toEqual(['added', 'added']);
    expect(diff[0].content).toBe('a');
    expect(diff[0].modifiedLine).toBe(0);
    expect(diff[0].originalLine).toBeNull();
    expect(diff[1].content).toBe('b');
    expect(diff[1].modifiedLine).toBe(1);
  });

  it('从有内容到空：全部为删除，行号正确', () => {
    const diff = computeDiff('a\nb', '');
    expect(types(diff)).toEqual(['deleted', 'deleted']);
    expect(diff[0].content).toBe('a');
    expect(diff[0].originalLine).toBe(0);
    expect(diff[0].modifiedLine).toBeNull();
    expect(diff[1].content).toBe('b');
    expect(diff[1].originalLine).toBe(1);
  });
});

describe('computeDiff - 完全相同', () => {
  it('所有行均为 unchanged，无增删', () => {
    const text = 'line1\nline2\nline3';
    const diff = computeDiff(text, text);
    expect(types(diff)).toEqual(['unchanged', 'unchanged', 'unchanged']);
    expect(hasChanges(diff)).toBe(false);
  });

  it('单行相同也无差异', () => {
    expect(computeDiff('only', 'only')).toEqual([
      { type: 'unchanged', content: 'only', originalLine: 0, modifiedLine: 0 }
    ]);
  });
});

describe('computeDiff - 仅新增', () => {
  it('末尾新增行', () => {
    const diff = computeDiff('a', 'a\nb');
    expect(types(diff)).toEqual(['unchanged', 'added']);
    expect(diff[1].content).toBe('b');
    expect(diff[1].modifiedLine).toBe(1);
  });

  it('开头新增行（首行新增）', () => {
    const diff = computeDiff('b', 'a\nb');
    expect(types(diff)).toEqual(['added', 'unchanged']);
    expect(diff[0].content).toBe('a');
    expect(diff[0].modifiedLine).toBe(0);
    expect(diff[1].content).toBe('b');
  });

  it('中间新增行', () => {
    const diff = computeDiff('a\nc', 'a\nb\nc');
    expect(types(diff)).toEqual(['unchanged', 'added', 'unchanged']);
    expect(diff[1].content).toBe('b');
    expect(diff[1].modifiedLine).toBe(1);
  });

  it('仅新增的差异块没有删除行', () => {
    const blocks = groupHunks(computeDiff('a\nc', 'a\nb\nc'));
    const hunks = blocks.filter((b) => b.type === 'hunk');
    expect(hunks).toHaveLength(1);
    expect(hunks[0].adds).toHaveLength(1);
    expect(hunks[0].dels).toHaveLength(0);
  });
});

describe('computeDiff - 仅删除', () => {
  it('末尾删除行', () => {
    const diff = computeDiff('a\nb', 'a');
    expect(types(diff)).toEqual(['unchanged', 'deleted']);
    expect(diff[1].content).toBe('b');
    expect(diff[1].originalLine).toBe(1);
  });

  it('开头删除行（首行删除）', () => {
    const diff = computeDiff('a\nb', 'b');
    expect(types(diff)).toEqual(['deleted', 'unchanged']);
    expect(diff[0].content).toBe('a');
    expect(diff[0].originalLine).toBe(0);
  });

  it('中间删除行', () => {
    const diff = computeDiff('a\nb\nc', 'a\nc');
    expect(types(diff)).toEqual(['unchanged', 'deleted', 'unchanged']);
    expect(diff[1].content).toBe('b');
    expect(diff[1].originalLine).toBe(1);
  });

  it('仅删除的差异块没有新增行', () => {
    const blocks = groupHunks(computeDiff('a\nb\nc', 'a\nc'));
    const hunks = blocks.filter((b) => b.type === 'hunk');
    expect(hunks).toHaveLength(1);
    expect(hunks[0].dels).toHaveLength(1);
    expect(hunks[0].adds).toHaveLength(0);
  });
});

describe('computeDiff - 首行与末行修改', () => {
  it('首行被修改：同一差异块包含删除旧行与新增新行', () => {
    const diff = computeDiff('a\nb', 'x\nb');
    const blocks = groupHunks(diff);
    const hunks = blocks.filter((b) => b.type === 'hunk');
    expect(hunks).toHaveLength(1);
    expect(hunks[0].dels.map((d) => d.content)).toEqual(['a']);
    expect(hunks[0].adds.map((d) => d.content)).toEqual(['x']);
    expect(blocks.filter((b) => b.type === 'context')).toHaveLength(1);
  });

  it('末行被修改：同一差异块包含删除旧行与新增新行', () => {
    const diff = computeDiff('a\nb', 'a\ny');
    const blocks = groupHunks(diff);
    const hunks = blocks.filter((b) => b.type === 'hunk');
    expect(hunks).toHaveLength(1);
    expect(hunks[0].dels.map((d) => d.content)).toEqual(['b']);
    expect(hunks[0].adds.map((d) => d.content)).toEqual(['y']);
  });
});

describe('合并计划 buildMergedLines - 行号对齐与不丢行', () => {
  it('空内容：合并计划为空，文本为空串', () => {
    const { blocks, lines } = buildMergePlan('', '');
    expect(lines).toEqual([]);
    expect(planToText(lines)).toBe('');
    expect(blocks.filter((b) => b.type === 'hunk')).toHaveLength(0);
  });

  it('完全相同：所有行为 unchanged，文本与原文一致', () => {
    const text = 'a\nb\nc';
    const { lines } = buildMergePlan(text, text);
    expect(planKinds(lines)).toEqual(['unchanged', 'unchanged', 'unchanged']);
    expect(planToText(lines)).toBe(text);
  });

  it('计划行数始终等于文本行数（1:1 对齐，行号不会错位）', () => {
    const cases = [
      ['', 'a\nb'],
      ['a\nb', ''],
      ['a\nb', 'a\nb'],
      ['b', 'a\nb'],
      ['a\nb', 'b'],
      ['a\nb', 'x\nb'],
      ['a\nb', 'a\ny']
    ];
    for (const [o, m] of cases) {
      const { blocks, lines } = buildMergePlan(o, m);
      const text = planToText(lines);
      const expectedLines = text === '' ? 0 : text.split('\n').length;
      expect(lines).toHaveLength(expectedLines);
      // 每个差异块都要有 id 供行操作定位
      for (const line of lines) {
        if (line.kind !== 'unchanged') expect(line.hunkId).not.toBeNull();
      }
      expect(blocks).toBeDefined();
    }
  });

  it('仅新增：默认采用修改版本，新增行为绿色 added', () => {
    const { blocks, lines } = buildMergePlan('a', 'a\nb');
    expect(planKinds(lines)).toEqual(['unchanged', 'added']);
    expect(lines[1].content).toBe('b');
    expect(planToText(lines)).toBe('a\nb');

    // 切换为原始版本：纯新增块原始侧为空 -> 新增行被移除
    const originalLines = buildMergedLines(blocks, allHunkStates(blocks, 'original'));
    expect(planToText(originalLines)).toBe('a');
    expect(planKinds(originalLines)).toEqual(['unchanged']);
  });

  it('仅删除：默认保留原始行（红色 deleted 可选择），接受删除后与修改版本一致', () => {
    const { blocks, lines } = buildMergePlan('a\nb\nc', 'a\nc');

    // 默认：被删除的 b 仍展示为 deleted 行，用户可看到并选择
    expect(planKinds(lines)).toEqual(['unchanged', 'deleted', 'unchanged']);
    expect(lines[1].content).toBe('b');
    expect(lines[1].kind).toBe('deleted');

    // 切换为修改版本（接受删除）：b 被移除，结果与修改后代码完全一致
    const modifiedLines = buildMergedLines(blocks, allHunkStates(blocks, 'modified'));
    expect(planToText(modifiedLines)).toBe('a\nc');
    expect(planKinds(modifiedLines)).toEqual(['unchanged', 'unchanged']);
  });

  it('纯删除块默认状态为 original（保证删除行可见可选）', () => {
    const blocks = groupHunks(computeDiff('a\nb', 'a'));
    const hunk = blocks.find((b) => b.type === 'hunk');
    expect(defaultHunkState(hunk)).toBe('original');
  });

  it('纯新增/修改块默认状态为 modified', () => {
    const blocks = groupHunks(computeDiff('a', 'a\nb'));
    const hunk = blocks.find((b) => b.type === 'hunk');
    expect(defaultHunkState(hunk)).toBe('modified');
  });

  it('首行修改：默认展示新行（绿），切换原始版本后展示旧行（红）', () => {
    const { blocks, lines } = buildMergePlan('a\nb', 'x\nb');

    expect(planKinds(lines)).toEqual(['added', 'unchanged']);
    expect(lines[0].content).toBe('x');
    expect(lines[0].kind).toBe('added');

    const originalLines = buildMergedLines(blocks, allHunkStates(blocks, 'original'));
    expect(planKinds(originalLines)).toEqual(['deleted', 'unchanged']);
    expect(originalLines[0].content).toBe('a');
    expect(originalLines[0].kind).toBe('deleted');
    expect(planToText(originalLines)).toBe('a\nb');
  });

  it('末行修改：默认展示新行（绿），切换原始版本后展示旧行（红）', () => {
    const { blocks, lines } = buildMergePlan('a\nb', 'a\ny');

    expect(planKinds(lines)).toEqual(['unchanged', 'added']);
    expect(lines[1].content).toBe('y');

    const originalLines = buildMergedLines(blocks, allHunkStates(blocks, 'original'));
    expect(planKinds(originalLines)).toEqual(['unchanged', 'deleted']);
    expect(originalLines[1].content).toBe('b');
    expect(planToText(originalLines)).toBe('a\nb');
  });

  it('全部接受修改版本时结果与修改后代码完全一致（不丢行）', () => {
    const cases = [
      ['', 'a\nb'],
      ['a\nb', ''],
      ['a\nb', 'a\nb'],
      ['b', 'a\nb\nc'],
      ['a\nb\nc', 'a\nc'],
      ['a\nb', 'x\nb'],
      ['a\nb', 'a\ny'],
      ['one\ntwo\nthree\nfour', 'one\n2\nthree\n4\nfive']
    ];
    for (const [original, modified] of cases) {
      const blocks = groupHunks(computeDiff(original, modified));
      const merged = planToText(buildMergedLines(blocks, allHunkStates(blocks, 'modified')));
      expect(merged).toBe(modified);
    }
  });

  it('全部使用原始版本时结果与原始代码完全一致（不丢行）', () => {
    const cases = [
      ['', 'a\nb'],
      ['a\nb', ''],
      ['a\nb', 'a\nb'],
      ['b', 'a\nb\nc'],
      ['a\nb\nc', 'a\nc'],
      ['a\nb', 'x\nb'],
      ['a\nb', 'a\ny'],
      ['one\ntwo\nthree\nfour', 'one\n2\nthree\n4\nfive']
    ];
    for (const [original, modified] of cases) {
      const blocks = groupHunks(computeDiff(original, modified));
      const merged = planToText(buildMergedLines(blocks, allHunkStates(blocks, 'original')));
      expect(merged).toBe(original);
    }
  });
});
