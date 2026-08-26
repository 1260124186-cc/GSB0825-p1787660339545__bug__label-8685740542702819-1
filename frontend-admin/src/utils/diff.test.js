import { describe, it, expect } from 'vitest';
import {
  splitCodeLines,
  computeDiff,
  hasChanges,
  buildMergedLines,
  buildDisplayCode,
  buildMergedCode
} from './diff.js';

describe('splitCodeLines', () => {
  it('空字符串应视为 0 行（不产生幻影空行）', () => {
    expect(splitCodeLines('')).toEqual([]);
  });

  it('非字符串输入应视为 0 行', () => {
    expect(splitCodeLines(null)).toEqual([]);
    expect(splitCodeLines(undefined)).toEqual([]);
    expect(splitCodeLines(123)).toEqual([]);
  });

  it('正常拆分多行文本', () => {
    expect(splitCodeLines('a\nb\nc')).toEqual(['a', 'b', 'c']);
  });

  it('保留末尾换行产生的真实空行', () => {
    expect(splitCodeLines('a\n')).toEqual(['a', '']);
  });
});

describe('computeDiff - 空内容', () => {
  it('两边都为空时不产生任何差异', () => {
    const diff = computeDiff('', '');
    expect(diff).toEqual([]);
    expect(hasChanges(diff)).toBe(false);
    expect(buildMergedCode(diff)).toBe('');
  });

  it('原始为空、修改为新增时，全部为 added，且无幻影 deleted 空行', () => {
    const diff = computeDiff('', 'a\nb');
    expect(diff).toHaveLength(2);
    expect(diff.every(d => d.type === 'added')).toBe(true);
    expect(diff.map(d => d.content)).toEqual(['a', 'b']);
    expect(hasChanges(diff)).toBe(true);
  });

  it('修改为空、原始有内容时，全部为 deleted，且无幻影 added 空行', () => {
    const diff = computeDiff('a\nb', '');
    expect(diff).toHaveLength(2);
    expect(diff.every(d => d.type === 'deleted')).toBe(true);
    expect(diff.map(d => d.content)).toEqual(['a', 'b']);
    expect(hasChanges(diff)).toBe(true);
  });

  it('仅新增到空文件时，合并不丢行也不多行', () => {
    const diff = computeDiff('', 'line1\nline2\nline3');
    expect(buildMergedCode(diff)).toBe('line1\nline2\nline3');
  });

  it('仅删除到空文件时，最终结果为空；删除行在展示层可见且标记为待移除', () => {
    const diff = computeDiff('line1\nline2', '');
    expect(buildMergedCode(diff)).toBe('');

    const display = buildMergedLines(diff);
    expect(display).toHaveLength(2);
    expect(display.every(l => l.diff.type === 'deleted' && l.pendingRemoval)).toBe(true);
    expect(buildDisplayCode(diff)).toBe('line1\nline2');
  });
});

describe('computeDiff - 完全相同', () => {
  it('两段代码完全一样时全部为 unchanged，无差异', () => {
    const code = 'function a() {\n  return 1;\n}';
    const diff = computeDiff(code, code);
    expect(diff).toHaveLength(3);
    expect(diff.every(d => d.type === 'unchanged')).toBe(true);
    expect(hasChanges(diff)).toBe(false);
  });

  it('完全相同时合并结果与原代码一致', () => {
    const code = 'a\nb\nc';
    expect(buildMergedCode(computeDiff(code, code))).toBe(code);
  });
});

describe('computeDiff - 仅新增', () => {
  it('在文件开头新增行', () => {
    const diff = computeDiff('b\nc', 'a\nb\nc');
    expect(diff[0]).toMatchObject({ type: 'added', content: 'a', modifiedLine: 0 });
    expect(diff.slice(1).every(d => d.type === 'unchanged')).toBe(true);
    expect(buildMergedCode(diff)).toBe('a\nb\nc');
  });

  it('在中间新增行', () => {
    const diff = computeDiff('a\nc', 'a\nb\nc');
    const added = diff.filter(d => d.type === 'added');
    expect(added).toHaveLength(1);
    expect(added[0].content).toBe('b');
    expect(buildMergedCode(diff)).toBe('a\nb\nc');
  });

  it('在文件结尾新增行', () => {
    const diff = computeDiff('a\nb', 'a\nb\nc');
    expect(diff[diff.length - 1]).toMatchObject({ type: 'added', content: 'c' });
    expect(buildMergedCode(diff)).toBe('a\nb\nc');
  });

  it('开头和结尾同时新增时不丢行', () => {
    const diff = computeDiff('b', 'a\nb\nc');
    expect(buildMergedCode(diff)).toBe('a\nb\nc');
    expect(buildMergedLines(diff)).toHaveLength(3);
  });
});

describe('computeDiff - 仅删除', () => {
  it('删除文件开头行', () => {
    const diff = computeDiff('a\nb\nc', 'b\nc');
    expect(diff[0]).toMatchObject({ type: 'deleted', content: 'a', originalLine: 0 });
    expect(buildMergedCode(diff)).toBe('b\nc');
  });

  it('删除中间行', () => {
    const diff = computeDiff('a\nb\nc', 'a\nc');
    const deleted = diff.filter(d => d.type === 'deleted');
    expect(deleted).toHaveLength(1);
    expect(deleted[0].content).toBe('b');
    expect(buildMergedCode(diff)).toBe('a\nc');
  });

  it('删除文件结尾行', () => {
    const diff = computeDiff('a\nb\nc', 'a\nb');
    expect(diff[diff.length - 1]).toMatchObject({ type: 'deleted', content: 'c' });
    expect(buildMergedCode(diff)).toBe('a\nb');
  });
});

describe('computeDiff - 修改行', () => {
  it('首行修改：产生 deleted + added，合并结果不丢行', () => {
    const diff = computeDiff('a\nb\nc', 'x\nb\nc');
    const changed = diff.filter(d => d.type !== 'unchanged');
    expect(changed).toHaveLength(2);
    expect(changed[0]).toMatchObject({ type: 'deleted', content: 'a' });
    expect(changed[1]).toMatchObject({ type: 'added', content: 'x' });
    expect(buildMergedCode(diff)).toBe('x\nb\nc');
  });

  it('末行修改：产生 deleted + added，合并结果不丢行', () => {
    const diff = computeDiff('a\nb\nc', 'a\nb\ny');
    const changed = diff.filter(d => d.type !== 'unchanged');
    expect(changed).toHaveLength(2);
    expect(changed[0]).toMatchObject({ type: 'deleted', content: 'c' });
    expect(changed[1]).toMatchObject({ type: 'added', content: 'y' });
    expect(buildMergedCode(diff)).toBe('a\nb\ny');
  });
});

describe('buildMergedLines / buildMergedCode - 对齐与合并状态', () => {
  it('重复内容行不会导致对齐漂移（回归：删除的行内容与其他行相同）', () => {
    // 原始有两行相同的 'x'，修改后只剩一行
    const diff = computeDiff('x\nx', 'x');
    expect(diff).toHaveLength(2);
    expect(diff[0].type).toBe('deleted');
    expect(diff[1].type).toBe('unchanged');

    // 展示层 2 行：删除行（待移除）+ 未变更行，归属清晰不漂移
    const display = buildMergedLines(diff);
    expect(display).toHaveLength(2);
    expect(display[0].diff.type).toBe('deleted');
    expect(display[0].pendingRemoval).toBe(true);
    expect(display[1].diff.type).toBe('unchanged');

    // 最终合并结果只有 1 行
    expect(buildMergedCode(diff)).toBe('x');
  });

  it('deleted 条目 retained=true 时进入最终合并结果，且不再标记为待移除', () => {
    const diff = computeDiff('a\nb\nc', 'a\nc');
    const deletedEntry = diff.find(d => d.type === 'deleted');

    // 默认：待移除，展示层可见但不进入最终结果
    expect(buildDisplayCode(diff)).toBe('a\nb\nc');
    expect(buildMergedCode(diff)).toBe('a\nc');

    deletedEntry.retained = true;
    expect(buildMergedCode(diff)).toBe('a\nb\nc');
    const display = buildMergedLines(diff);
    expect(display.find(l => l.diff === deletedEntry).pendingRemoval).toBe(false);
  });

  it('deleted 条目 removed=true 时从展示层和最终结果中同时消失', () => {
    const diff = computeDiff('a\nb\nc', 'a\nc');
    const deletedEntry = diff.find(d => d.type === 'deleted');
    deletedEntry.removed = true;
    expect(buildDisplayCode(diff)).toBe('a\nc');
    expect(buildMergedCode(diff)).toBe('a\nc');
  });

  it('added 条目 excluded=true 时从展示层和最终结果中移除', () => {
    const diff = computeDiff('a\nc', 'a\nb\nc');
    const addedEntry = diff.find(d => d.type === 'added');
    addedEntry.excluded = true;
    expect(buildDisplayCode(diff)).toBe('a\nc');
    expect(buildMergedCode(diff)).toBe('a\nc');
  });

  it('非数组输入返回空结果', () => {
    expect(buildMergedLines(null)).toEqual([]);
    expect(buildDisplayCode(null)).toBe('');
    expect(buildMergedCode(undefined)).toBe('');
  });
});
