// --- 差异计算与合并工具（纯函数，便于单元测试） ---

// 将代码文本拆分为行数组。
// 注意：空文本应视为 0 行，避免 ''.split('\n') 产生幻影空行导致差异与行号错乱。
export function splitCodeLines(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  return text.split('\n');
}

// 基于 LCS（最长公共子序列）的行级差异计算。
// 返回条目形如：
// { type: 'unchanged' | 'added' | 'deleted', originalLine, modifiedLine, content }
// 合并状态标记（由合并逻辑维护）：
// - added 条目：excluded = true 表示用户选择不保留该新增行（使用原始版本）
// - deleted 条目：retained = true 表示用户选择保留该删除行（使用原始版本）
export function computeDiff(original, modified) {
  const originalLines = splitCodeLines(original);
  const modifiedLines = splitCodeLines(modified);
  const m = originalLines.length;
  const n = modifiedLines.length;

  // 两边都为空：无差异
  if (m === 0 && n === 0) return [];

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
  let i = m;
  let j = n;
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

// 是否存在真实差异（新增/删除）
export function hasChanges(diffResult) {
  return Array.isArray(diffResult) && diffResult.some(d => d && d.type !== 'unchanged');
}

// 根据差异结果与合并状态标记，计算合并编辑器中应展示的行。
// 合并状态标记（由合并逻辑维护）：
// - added 条目：excluded = true 表示用户选择不保留该新增行（使用原始版本）
// - deleted 条目：retained = true 表示保留该行；removed = true 表示从视图中移除；
//   默认（均不为 true）表示"待移除"——仍可见，但不进入最终合并结果。
// 返回 [{ content, diff, source, pendingRemoval }]，source 为 'both' | 'modified' | 'original'。
// 通过显式状态标记（而非内容猜测）对齐，重复行内容不会导致行号漂移。
export function buildMergedLines(diffResult) {
  const lines = [];
  if (!Array.isArray(diffResult)) return lines;

  diffResult.forEach((diff) => {
    if (!diff) return;
    if (diff.type === 'unchanged') {
      lines.push({ content: diff.content, diff, source: 'both', pendingRemoval: false });
    } else if (diff.type === 'added') {
      if (!diff.excluded) {
        lines.push({ content: diff.content, diff, source: 'modified', pendingRemoval: false });
      }
    } else if (diff.type === 'deleted') {
      // 删除行默认可见（标记为待移除），用户可逐行保留或移除
      if (!diff.removed) {
        lines.push({ content: diff.content, diff, source: 'original', pendingRemoval: !diff.retained });
      }
    }
  });

  return lines;
}

// 构建合并编辑器中展示的代码文本（含待移除的删除行）
export function buildDisplayCode(diffResult) {
  return buildMergedLines(diffResult).map(line => line.content).join('\n');
}

// 构建最终合并结果的代码文本：未变更 + 新增(未排除) + 删除(已保留)
export function buildMergedCode(diffResult) {
  const lines = [];
  if (!Array.isArray(diffResult)) return '';

  diffResult.forEach((diff) => {
    if (!diff) return;
    if (diff.type === 'unchanged') {
      lines.push(diff.content);
    } else if (diff.type === 'added') {
      if (!diff.excluded) lines.push(diff.content);
    } else if (diff.type === 'deleted') {
      if (diff.retained && !diff.removed) lines.push(diff.content);
    }
  });

  return lines.join('\n');
}
