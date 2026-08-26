import { describe, it, expect } from 'vitest';
import {
  splitLines,
  computeDiff,
  hasChanges,
  buildCandidateRows,
  candidateText,
  buildMergedResult,
  applyRowAction,
  mergeDefault,
} from '../src/diff.js';

// 统计各类型差异行数量的小工具
function count(diff, type) {
  return diff.filter((d) => d.type === type).length;
}

describe('splitLines', () => {
  it('空字符串视为零行', () => {
    expect(splitLines('')).toEqual([]);
  });

  it('null / undefined 视为零行', () => {
    expect(splitLines(null)).toEqual([]);
    expect(splitLines(undefined)).toEqual([]);
  });

  it('单行文本返回一行', () => {
    expect(splitLines('hello')).toEqual(['hello']);
  });

  it('多行文本按换行拆分', () => {
    expect(splitLines('a\nb\nc')).toEqual(['a', 'b', 'c']);
  });

  it('末尾换行保留空行', () => {
    expect(splitLines('a\n')).toEqual(['a', '']);
  });
});

describe('computeDiff - 空内容', () => {
  it('两者都为空：无差异、无幻影空行', () => {
    const diff = computeDiff('', '');
    expect(diff).toEqual([]);
    expect(hasChanges(diff)).toBe(false);
  });

  it('原始为空、修改有内容：全部为新增', () => {
    const diff = computeDiff('', 'a\nb');
    expect(count(diff, 'added')).toBe(2);
    expect(count(diff, 'deleted')).toBe(0);
    expect(count(diff, 'unchanged')).toBe(0);
  });

  it('原始有内容、修改为空：全部为删除', () => {
    const diff = computeDiff('a\nb', '');
    expect(count(diff, 'deleted')).toBe(2);
    expect(count(diff, 'added')).toBe(0);
  });

  it('null / undefined 输入不崩溃', () => {
    expect(() => computeDiff(null, undefined)).not.toThrow();
    expect(computeDiff(null, undefined)).toEqual([]);
  });
});

describe('computeDiff - 完全相同', () => {
  it('相同多行：全部 unchanged，无变更', () => {
    const text = 'line1\nline2\nline3';
    const diff = computeDiff(text, text);
    expect(count(diff, 'unchanged')).toBe(3);
    expect(hasChanges(diff)).toBe(false);
  });

  it('完全相同的合并结果等于原文', () => {
    const text = 'a\nb\nc';
    expect(mergeDefault(text, text)).toBe(text);
  });
});

describe('computeDiff - 仅新增', () => {
  it('中间新增一行', () => {
    const diff = computeDiff('a\nc', 'a\nb\nc');
    expect(count(diff, 'added')).toBe(1);
    expect(count(diff, 'deleted')).toBe(0);
    expect(count(diff, 'unchanged')).toBe(2);
    const added = diff.find((d) => d.type === 'added');
    expect(added.content).toBe('b');
  });

  it('末行新增', () => {
    const diff = computeDiff('a\nb', 'a\nb\nc');
    expect(count(diff, 'added')).toBe(1);
    expect(diff[diff.length - 1]).toMatchObject({ type: 'added', content: 'c' });
  });

  it('首行新增', () => {
    const diff = computeDiff('b\nc', 'a\nb\nc');
    expect(count(diff, 'added')).toBe(1);
    expect(diff[0]).toMatchObject({ type: 'added', content: 'a' });
  });
});

describe('computeDiff - 仅删除', () => {
  it('中间删除一行', () => {
    const diff = computeDiff('a\nb\nc', 'a\nc');
    expect(count(diff, 'deleted')).toBe(1);
    expect(count(diff, 'added')).toBe(0);
    const deleted = diff.find((d) => d.type === 'deleted');
    expect(deleted.content).toBe('b');
  });

  it('末行删除', () => {
    const diff = computeDiff('a\nb\nc', 'a\nb');
    expect(count(diff, 'deleted')).toBe(1);
    expect(diff[diff.length - 1]).toMatchObject({ type: 'deleted', content: 'c' });
  });

  it('首行删除', () => {
    const diff = computeDiff('a\nb\nc', 'b\nc');
    expect(count(diff, 'deleted')).toBe(1);
    expect(diff[0]).toMatchObject({ type: 'deleted', content: 'a' });
  });
});

describe('computeDiff - 首行/末行修改', () => {
  it('首行修改 = 删除旧首行 + 新增新首行', () => {
    const diff = computeDiff('old\nb\nc', 'new\nb\nc');
    expect(count(diff, 'added')).toBe(1);
    expect(count(diff, 'deleted')).toBe(1);
    expect(count(diff, 'unchanged')).toBe(2);
  });

  it('末行修改 = 删除旧末行 + 新增新末行', () => {
    const diff = computeDiff('a\nb\nold', 'a\nb\nnew');
    expect(count(diff, 'added')).toBe(1);
    expect(count(diff, 'deleted')).toBe(1);
    expect(count(diff, 'unchanged')).toBe(2);
  });
});

describe('候选行模型与合并结果', () => {
  it('默认合并：新增保留、删除移除，等价于修改版本', () => {
    const original = 'a\nold\nc';
    const modified = 'a\nnew\nc';
    const rows = buildCandidateRows(computeDiff(original, modified));
    // 候选视图包含所有行（含被删除的 old）
    expect(candidateText(rows).split('\n')).toContain('old');
    // 最终合并结果等于修改版本
    expect(buildMergedResult(rows)).toBe(modified);
  });

  it('候选视图行数 = 候选行数（行号 1:1 对应）', () => {
    const rows = buildCandidateRows(computeDiff('a\nb\nc', 'a\nx\nc'));
    expect(candidateText(rows).split('\n').length).toBe(rows.length);
  });

  it('合并结果幂等：多次构建结果一致', () => {
    const rows = buildCandidateRows(computeDiff('a\nb', 'a\nb\nc'));
    const r1 = buildMergedResult(rows);
    const r2 = buildMergedResult(rows);
    expect(r1).toBe(r2);
    expect(r1).toBe('a\nb\nc');
  });

  it('无差异时合并结果不丢行', () => {
    const text = 'a\nb\nc';
    const rows = buildCandidateRows(computeDiff(text, text));
    expect(buildMergedResult(rows)).toBe(text);
  });
});

describe('applyRowAction - 行操作', () => {
  it('移除新增行：该行不进入合并结果', () => {
    let rows = buildCandidateRows(computeDiff('a\nc', 'a\nb\nc'));
    const addedIndex = rows.findIndex((r) => r.type === 'added');
    rows = applyRowAction(rows, addedIndex, 'remove');
    expect(rows[addedIndex].included).toBe(false);
    expect(buildMergedResult(rows)).toBe('a\nc');
  });

  it('保留删除行：该行重新进入合并结果', () => {
    let rows = buildCandidateRows(computeDiff('a\nb\nc', 'a\nc'));
    const delIndex = rows.findIndex((r) => r.type === 'deleted');
    rows = applyRowAction(rows, delIndex, 'keep');
    expect(rows[delIndex].included).toBe(true);
    expect(buildMergedResult(rows)).toBe('a\nb\nc');
  });

  it('操作不修改原数组（纯函数）', () => {
    const rows = buildCandidateRows(computeDiff('a\nc', 'a\nb\nc'));
    const snapshot = JSON.stringify(rows);
    const idx = rows.findIndex((r) => r.type === 'added');
    applyRowAction(rows, idx, 'remove');
    expect(JSON.stringify(rows)).toBe(snapshot);
  });

  it('对 unchanged 行操作无效', () => {
    let rows = buildCandidateRows(computeDiff('a\nb', 'a\nb\nc'));
    const idx = rows.findIndex((r) => r.type === 'unchanged');
    rows = applyRowAction(rows, idx, 'remove');
    expect(rows[idx].included).toBe(true);
  });

  it('越界下标不崩溃', () => {
    const rows = buildCandidateRows(computeDiff('a', 'b'));
    expect(() => applyRowAction(rows, 999, 'remove')).not.toThrow();
  });
});

describe('hasChanges', () => {
  it('无差异返回 false', () => {
    expect(hasChanges(computeDiff('a\nb', 'a\nb'))).toBe(false);
  });
  it('有新增返回 true', () => {
    expect(hasChanges(computeDiff('a', 'a\nb'))).toBe(true);
  });
  it('非数组安全返回 false', () => {
    expect(hasChanges(null)).toBe(false);
  });
});
