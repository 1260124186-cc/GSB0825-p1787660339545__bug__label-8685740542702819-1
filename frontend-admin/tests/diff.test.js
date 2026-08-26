import assert from 'node:assert/strict';
import { computeDiff, splitLines, hasChanges, getDefaultLineChoices, buildMergedResult } from '../src/diff.js';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
  }
}

function typesOf(diff) {
  return diff.map(d => d.type);
}

function contentsOf(diff) {
  return diff.map(d => d.content);
}

console.log('splitLines:');

test('空字符串返回空数组', () => {
  assert.deepEqual(splitLines(''), []);
});

test('null/undefined 返回空数组', () => {
  assert.deepEqual(splitLines(null), []);
  assert.deepEqual(splitLines(undefined), []);
});

test('单行无换行', () => {
  assert.deepEqual(splitLines('hello'), ['hello']);
});

test('多行正常分割', () => {
  assert.deepEqual(splitLines('a\nb\nc'), ['a', 'b', 'c']);
});

test('尾部换行保留末尾空行', () => {
  assert.deepEqual(splitLines('a\n'), ['a', '']);
  assert.deepEqual(splitLines('a\nb\n'), ['a', 'b', '']);
});

console.log('\ncomputeDiff:');

test('两段都为空时返回空数组（无差异）', () => {
  const diff = computeDiff('', '');
  assert.deepEqual(diff, []);
  assert.equal(hasChanges(diff), false);
});

test('原始为空、修改后有内容：全部为新增', () => {
  const diff = computeDiff('', 'a\nb');
  assert.deepEqual(typesOf(diff), ['added', 'added']);
  assert.deepEqual(contentsOf(diff), ['a', 'b']);
  assert.equal(hasChanges(diff), true);
});

test('原始有内容、修改后为空：全部为删除', () => {
  const diff = computeDiff('a\nb', '');
  assert.deepEqual(typesOf(diff), ['deleted', 'deleted']);
  assert.deepEqual(contentsOf(diff), ['a', 'b']);
  assert.equal(hasChanges(diff), true);
});

test('两段完全一样：全部为 unchanged', () => {
  const code = 'function foo() {\n  return 1;\n}';
  const diff = computeDiff(code, code);
  assert.ok(diff.length > 0);
  assert.ok(diff.every(d => d.type === 'unchanged'));
  assert.deepEqual(contentsOf(diff), ['function foo() {', '  return 1;', '}']);
  assert.equal(hasChanges(diff), false);
});

test('仅在开头新增一行', () => {
  const original = 'b\nc';
  const modified = 'a\nb\nc';
  const diff = computeDiff(original, modified);
  assert.deepEqual(typesOf(diff), ['added', 'unchanged', 'unchanged']);
  assert.deepEqual(contentsOf(diff), ['a', 'b', 'c']);
  assert.equal(diff[0].modifiedLine, 0);
  assert.equal(diff[0].originalLine, null);
});

test('仅在开头删除一行', () => {
  const original = 'a\nb\nc';
  const modified = 'b\nc';
  const diff = computeDiff(original, modified);
  assert.deepEqual(typesOf(diff), ['deleted', 'unchanged', 'unchanged']);
  assert.deepEqual(contentsOf(diff), ['a', 'b', 'c']);
  assert.equal(diff[0].originalLine, 0);
  assert.equal(diff[0].modifiedLine, null);
});

test('仅在末尾新增一行', () => {
  const original = 'a\nb';
  const modified = 'a\nb\nc';
  const diff = computeDiff(original, modified);
  assert.deepEqual(typesOf(diff), ['unchanged', 'unchanged', 'added']);
  assert.deepEqual(contentsOf(diff), ['a', 'b', 'c']);
});

test('仅在末尾删除一行', () => {
  const original = 'a\nb\nc';
  const modified = 'a\nb';
  const diff = computeDiff(original, modified);
  assert.deepEqual(typesOf(diff), ['unchanged', 'unchanged', 'deleted']);
  assert.deepEqual(contentsOf(diff), ['a', 'b', 'c']);
});

test('修改首行（删除旧首行 + 新增新首行）', () => {
  const original = 'old\nmiddle';
  const modified = 'new\nmiddle';
  const diff = computeDiff(original, modified);
  assert.deepEqual(typesOf(diff), ['deleted', 'added', 'unchanged']);
  assert.deepEqual(contentsOf(diff), ['old', 'new', 'middle']);
});

test('修改末行（删除旧末行 + 新增新末行）', () => {
  const original = 'start\nold';
  const modified = 'start\nnew';
  const diff = computeDiff(original, modified);
  assert.deepEqual(typesOf(diff), ['unchanged', 'deleted', 'added']);
  assert.deepEqual(contentsOf(diff), ['start', 'old', 'new']);
});

test('仅新增（无删除、无修改）', () => {
  const original = 'a\nd';
  const modified = 'a\nb\nc\nd';
  const diff = computeDiff(original, modified);
  assert.deepEqual(typesOf(diff), ['unchanged', 'added', 'added', 'unchanged']);
  assert.ok(!diff.some(d => d.type === 'deleted'));
});

test('仅删除（无新增）', () => {
  const original = 'a\nb\nc\nd';
  const modified = 'a\nd';
  const diff = computeDiff(original, modified);
  assert.deepEqual(typesOf(diff), ['unchanged', 'deleted', 'deleted', 'unchanged']);
  assert.ok(!diff.some(d => d.type === 'added'));
});

test('尾部换行差异能被识别', () => {
  const diff = computeDiff('a', 'a\n');
  assert.deepEqual(typesOf(diff), ['unchanged', 'added']);
  assert.equal(diff[1].content, '');
});

test('移除尾部换行能被识别', () => {
  const diff = computeDiff('a\n', 'a');
  assert.deepEqual(typesOf(diff), ['unchanged', 'deleted']);
  assert.equal(diff[1].content, '');
});

test('单行内容相同但包含空行', () => {
  const diff = computeDiff('\n', '\n');
  assert.deepEqual(typesOf(diff), ['unchanged', 'unchanged']);
  assert.equal(hasChanges(diff), false);
});

test('差异行号映射正确（originalLine / modifiedLine）', () => {
  const original = 'a\nb\nc';
  const modified = 'x\nb\ny';
  const diff = computeDiff(original, modified);
  const deleted = diff.filter(d => d.type === 'deleted');
  const added = diff.filter(d => d.type === 'added');
  assert.equal(deleted.length, 2);
  assert.equal(added.length, 2);
  assert.deepEqual(deleted.map(d => d.originalLine), [0, 2]);
  assert.deepEqual(added.map(d => d.modifiedLine), [0, 2]);
});

test('重复行不会导致差异错位', () => {
  const original = 'a\na\nb';
  const modified = 'a\nb\nb';
  const diff = computeDiff(original, modified);
  const merged = diff
    .filter(d => d.type !== 'deleted')
    .map(d => d.content)
    .join('\n');
  assert.equal(merged, 'a\nb\nb');
});

console.log('\ngetDefaultLineChoices:');

test('空差异返回空对象', () => {
  assert.deepEqual(getDefaultLineChoices([]), {});
  assert.deepEqual(getDefaultLineChoices(null), {});
});

test('unchanged 行默认 both', () => {
  const diff = [{ type: 'unchanged', content: 'a' }];
  assert.deepEqual(getDefaultLineChoices(diff), { 0: 'both' });
});

test('added 行默认 modified（保留新增）', () => {
  const diff = [{ type: 'added', content: 'a' }];
  assert.deepEqual(getDefaultLineChoices(diff), { 0: 'modified' });
});

test('deleted 行默认 deleted（可见、带删除标记）', () => {
  const diff = [{ type: 'deleted', content: 'a' }];
  assert.deepEqual(getDefaultLineChoices(diff), { 0: 'deleted' });
});

console.log('\nbuildMergedResult:');

test('空差异返回空内容', () => {
  const result = buildMergedResult([], {});
  assert.equal(result.content, '');
  assert.deepEqual(result.lineMap, []);
});

test('null 差异安全返回空内容', () => {
  const result = buildMergedResult(null, {});
  assert.equal(result.content, '');
  assert.deepEqual(result.lineMap, []);
});

test('全部 unchanged 时内容与输入一致', () => {
  const diff = computeDiff('a\nb\nc', 'a\nb\nc');
  const choices = getDefaultLineChoices(diff);
  const { content, lineMap } = buildMergedResult(diff, choices);
  assert.equal(content, 'a\nb\nc');
  assert.equal(lineMap.length, 3);
  assert.ok(lineMap.every(e => e.type === 'unchanged'));
});

test('仅新增时新增行默认可见', () => {
  const diff = computeDiff('a\nc', 'a\nb\nc');
  const choices = getDefaultLineChoices(diff);
  const { content, lineMap } = buildMergedResult(diff, choices);
  assert.equal(content, 'a\nb\nc');
  const added = lineMap.filter(e => e.type === 'added');
  assert.equal(added.length, 1);
  assert.equal(added[0].choice, 'modified');
});

test('仅删除时删除行默认可见（带删除标记）', () => {
  const diff = computeDiff('a\nb\nc', 'a\nc');
  const choices = getDefaultLineChoices(diff);
  const { content, lineMap } = buildMergedResult(diff, choices);
  assert.equal(content, 'a\nb\nc');
  const deleted = lineMap.filter(e => e.type === 'deleted');
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0].choice, 'deleted');
});

test('删除行选择 removed 后从结果中移除', () => {
  const diff = computeDiff('a\nb\nc', 'a\nc');
  const choices = getDefaultLineChoices(diff);
  const deletedIndex = diff.findIndex(d => d.type === 'deleted');
  choices[deletedIndex] = 'removed';
  const { content, lineMap } = buildMergedResult(diff, choices);
  assert.equal(content, 'a\nc');
  assert.ok(!lineMap.some(e => e.type === 'deleted'));
});

test('删除行选择 original 后保留但不带删除标记', () => {
  const diff = computeDiff('a\nb\nc', 'a\nc');
  const choices = getDefaultLineChoices(diff);
  const deletedIndex = diff.findIndex(d => d.type === 'deleted');
  choices[deletedIndex] = 'original';
  const { content, lineMap } = buildMergedResult(diff, choices);
  assert.equal(content, 'a\nb\nc');
  const deleted = lineMap.filter(e => e.type === 'deleted');
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0].choice, 'original');
});

test('新增行选择 original（舍弃）后从结果中移除', () => {
  const diff = computeDiff('a\nc', 'a\nb\nc');
  const choices = getDefaultLineChoices(diff);
  const addedIndex = diff.findIndex(d => d.type === 'added');
  choices[addedIndex] = 'original';
  const { content, lineMap } = buildMergedResult(diff, choices);
  assert.equal(content, 'a\nc');
  assert.ok(!lineMap.some(e => e.type === 'added'));
});

test('accept current：舍弃新增、保留删除', () => {
  const diff = computeDiff('let x = 1', 'const x = 1');
  const choices = {};
  diff.forEach((d, i) => {
    if (d.type === 'added') choices[i] = 'original';
    else if (d.type === 'deleted') choices[i] = 'original';
    else choices[i] = 'both';
  });
  const { content } = buildMergedResult(diff, choices);
  assert.ok(content.includes('let x = 1'));
  assert.ok(!content.includes('const x = 1'));
});

test('accept incoming：保留新增、移除删除', () => {
  const diff = computeDiff('let x = 1', 'const x = 1');
  const choices = {};
  diff.forEach((d, i) => {
    if (d.type === 'added') choices[i] = 'modified';
    else if (d.type === 'deleted') choices[i] = 'removed';
    else choices[i] = 'both';
  });
  const { content } = buildMergedResult(diff, choices);
  assert.ok(content.includes('const x = 1'));
  assert.ok(!content.includes('let x = 1'));
});

test('首尾同时增删时不丢行', () => {
  const original = 'oldStart\nmiddle\noldEnd';
  const modified = 'newStart\nmiddle\nnewEnd';
  const diff = computeDiff(original, modified);
  const choices = getDefaultLineChoices(diff);
  const { content, lineMap } = buildMergedResult(diff, choices);
  assert.ok(content.includes('oldStart'));
  assert.ok(content.includes('newStart'));
  assert.ok(content.includes('middle'));
  assert.ok(content.includes('oldEnd'));
  assert.ok(content.includes('newEnd'));
  assert.equal(lineMap.length, 5);
});

test('多次逐行操作后 lineMap 与内容行数一致', () => {
  const diff = computeDiff('a\nb\nc\nd', 'a\nx\nc\ny');
  const choices = getDefaultLineChoices(diff);
  const indices = {
    delB: diff.findIndex(d => d.content === 'b'),
    addX: diff.findIndex(d => d.content === 'x'),
    delD: diff.findIndex(d => d.content === 'd'),
    addY: diff.findIndex(d => d.content === 'y')
  };
  choices[indices.delB] = 'removed';
  choices[indices.addX] = 'original';
  choices[indices.delD] = 'original';
  choices[indices.addY] = 'modified';
  const { content, lineMap } = buildMergedResult(diff, choices);
  const contentLines = content.split('\n');
  assert.equal(contentLines.length, lineMap.length);
  assert.equal(content, 'a\nc\nd\ny');
});

test('空内容与空内容合并不产生行', () => {
  const diff = computeDiff('', '');
  const choices = getDefaultLineChoices(diff);
  const { content, lineMap } = buildMergedResult(diff, choices);
  assert.equal(content, '');
  assert.equal(lineMap.length, 0);
});

test('从空到有内容：全部新增且可见', () => {
  const diff = computeDiff('', 'x\ny');
  const choices = getDefaultLineChoices(diff);
  const { content, lineMap } = buildMergedResult(diff, choices);
  assert.equal(content, 'x\ny');
  assert.equal(lineMap.length, 2);
  assert.ok(lineMap.every(e => e.type === 'added'));
});

test('从有内容到空：全部删除行默认可见', () => {
  const diff = computeDiff('x\ny', '');
  const choices = getDefaultLineChoices(diff);
  const { content, lineMap } = buildMergedResult(diff, choices);
  assert.equal(content, 'x\ny');
  assert.equal(lineMap.length, 2);
  assert.ok(lineMap.every(e => e.type === 'deleted'));
  assert.ok(lineMap.every(e => e.choice === 'deleted'));
});

console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
if (failed > 0) {
  process.exit(1);
}
