// --- 纯差异计算与合并计划逻辑（不依赖 Monaco，可直接在 Node/测试中使用） ---

// 将文本拆分为行数组。
// 关键点：空字符串/null/undefined 应得到 0 行，
// 否则 ''.split('\n') 会产生一个幻影空行，导致空内容对比时出现多余的增删行。
export function splitLines(text) {
  if (text === null || text === undefined || text === '') return [];
  return String(text).split('\n');
}

// 基于 LCS（最长公共子序列）计算逐行差异。
// 返回条目数组（按文档顺序）：
//   { type: 'unchanged' | 'added' | 'deleted', content, originalLine, modifiedLine }
// 行号为 0 基索引，不适用一侧时为 null。
export function computeDiff(original, modified) {
  const a = splitLines(original);
  const b = splitLines(modified);
  const m = a.length;
  const n = b.length;

  // dp[i][j] = a 前 i 行与 b 前 j 行的 LCS 长度
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }
  }

  // 回溯构建差异
  const result = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
      result.unshift({
        type: 'unchanged',
        content: a[i - 1],
        originalLine: i - 1,
        modifiedLine: j - 1
      });
      i--;
      j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      result.unshift({
        type: 'added',
        content: b[j - 1],
        originalLine: null,
        modifiedLine: j - 1
      });
      j--;
    } else {
      result.unshift({
        type: 'deleted',
        content: a[i - 1],
        originalLine: i - 1,
        modifiedLine: null
      });
      i--;
    }
  }

  return result;
}

// 判断差异结果中是否存在实际变更
export function hasChanges(diffResult) {
  return Array.isArray(diffResult) && diffResult.some((d) => d.type !== 'unchanged');
}

// 将连续的增/删条目归并为一个差异块（hunk），未变化的行作为上下文。
// 返回块数组：
//   { type: 'context', entry }
//   { type: 'hunk', id, adds: diffEntry[], dels: diffEntry[] }
export function groupHunks(diffResult) {
  const blocks = [];
  let currentHunk = null;
  let hunkId = 0;

  for (const entry of diffResult || []) {
    if (entry.type === 'unchanged') {
      currentHunk = null;
      blocks.push({ type: 'context', entry });
    } else {
      if (!currentHunk) {
        currentHunk = { type: 'hunk', id: hunkId++, adds: [], dels: [] };
        blocks.push(currentHunk);
      }
      if (entry.type === 'added') {
        currentHunk.adds.push(entry);
      } else {
        currentHunk.dels.push(entry);
      }
    }
  }

  return blocks;
}

// 差异块的默认选择：
// - 包含新增行的块（纯新增 / 修改）默认采用修改版本（绿色行）；
// - 纯删除块默认保留原始行（红色行，待用户确认删除），
//   否则被删除的行在合并结果中完全不可见、无法选择。
export function defaultHunkState(hunk) {
  return hunk.adds.length > 0 ? 'modified' : 'original';
}

// 根据差异块与每个块的选择（'modified' | 'original'）构建合并结果行计划。
// 返回的每一行与合并编辑器中的物理行 1:1 对应（数组下标 i 对应编辑器第 i+1 行），
// 从根本上保证行号不会错位：
//   { content, kind: 'unchanged' | 'added' | 'deleted', hunkId }
export function buildMergedLines(blocks, states) {
  const stateMap = states || new Map();
  const lines = [];

  for (const block of blocks) {
    if (block.type === 'context') {
      lines.push({ content: block.entry.content, kind: 'unchanged', hunkId: null });
      continue;
    }

    const state = stateMap.has(block.id) ? stateMap.get(block.id) : defaultHunkState(block);
    const entries = state === 'modified' ? block.adds : block.dels;
    const kind = state === 'modified' ? 'added' : 'deleted';
    for (const entry of entries) {
      lines.push({ content: entry.content, kind, hunkId: block.id });
    }
  }

  return lines;
}

// 便捷方法：由两段文本直接构建合并行计划
export function buildMergePlan(original, modified, states) {
  const blocks = groupHunks(computeDiff(original, modified));
  return { blocks, lines: buildMergedLines(blocks, states) };
}

// 将行计划序列化为编辑器文本
export function planToText(lines) {
  return (lines || []).map((l) => l.content).join('\n');
}
