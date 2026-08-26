// diff.js
// 纯粹的差异计算与合并逻辑，独立于 Monaco / DOM，方便单元测试。
//
// 设计要点（针对历史 Bug）：
// 1. splitLines 将空字符串 / null / undefined 视为「零行」，避免把空内容当成一行，
//    从而修复空内容、完全相同（都为空）时的错行与崩溃。
// 2. computeDiff 使用 LCS 回溯，保证首行/末行的新增、删除都能被正确识别。
// 3. 采用「候选行(candidate rows)」模型：unchanged / added / deleted 全部作为可见候选行，
//    每一行都带 included 标记表示是否进入最终合并结果。这样：
//      - 新增、删除、修改的行都能展示和选择；
//      - 候选行与编辑器行号 1:1 对应，不会发生行号漂移；
//      - 最终合并结果由 buildMergedResult 纯函数推导，天然幂等、不丢行。

/**
 * 将文本安全地拆分为行数组。
 * 空字符串 / null / undefined 一律返回 [] （零行），而不是 ['']。
 * @param {string|null|undefined} text
 * @returns {string[]}
 */
export function splitLines(text) {
  if (text === null || text === undefined) return [];
  const str = String(text);
  if (str === '') return [];
  return str.split('\n');
}

/**
 * 基于 LCS 计算逐行差异。
 * @param {string} original 原始文本
 * @param {string} modified 修改后文本
 * @returns {Array<{type:'unchanged'|'added'|'deleted', originalLine:number|null, modifiedLine:number|null, content:string}>}
 */
export function computeDiff(original, modified) {
  const a = splitLines(original);
  const b = splitLines(modified);
  const m = a.length;
  const n = b.length;

  // dp[i][j] = a[0..i) 与 b[0..j) 的 LCS 长度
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

  // 回溯生成差异序列
  const result = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
      result.unshift({
        type: 'unchanged',
        originalLine: i - 1,
        modifiedLine: j - 1,
        content: a[i - 1],
      });
      i--;
      j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      result.unshift({
        type: 'added',
        originalLine: null,
        modifiedLine: j - 1,
        content: b[j - 1],
      });
      j--;
    } else if (i > 0) {
      result.unshift({
        type: 'deleted',
        originalLine: i - 1,
        modifiedLine: null,
        content: a[i - 1],
      });
      i--;
    } else {
      // 理论上不可达，保险起见跳出，避免死循环
      break;
    }
  }

  return result;
}

/**
 * 判断差异中是否存在实际变更（新增或删除）。
 * @param {ReturnType<typeof computeDiff>} diff
 * @returns {boolean}
 */
export function hasChanges(diff) {
  return Array.isArray(diff) && diff.some((d) => d.type === 'added' || d.type === 'deleted');
}

/**
 * 将差异转换为候选行模型。
 * 每一行都会在合并编辑器中展示（包含被删除的行），并带有：
 *   - included: 是否进入最终合并结果
 *       unchanged -> true
 *       added     -> true （默认采用修改版本）
 *       deleted   -> false（默认删除，即采用修改版本）
 * @param {ReturnType<typeof computeDiff>} diff
 */
export function buildCandidateRows(diff) {
  return (diff || []).map((d, index) => ({
    index,
    type: d.type,
    content: d.content,
    originalLine: d.originalLine,
    modifiedLine: d.modifiedLine,
    included: d.type !== 'deleted',
  }));
}

/**
 * 候选视图文本：展示所有候选行（含被删除行），行号与数组下标 1:1 对应。
 * @param {ReturnType<typeof buildCandidateRows>} rows
 * @returns {string}
 */
export function candidateText(rows) {
  return (rows || []).map((r) => r.content).join('\n');
}

/**
 * 最终合并结果：仅保留 included 为 true 的行。纯函数、幂等、不丢行。
 * @param {ReturnType<typeof buildCandidateRows>} rows
 * @returns {string}
 */
export function buildMergedResult(rows) {
  return (rows || [])
    .filter((r) => r.included)
    .map((r) => r.content)
    .join('\n');
}

/**
 * 对某一候选行应用操作，返回新的行数组（不修改入参）。
 * action 取值：
 *   'original' | 'modified' | 'accept' | 'reject' | 'remove' | 'keep'
 * 语义：
 *   added  行：'modified'/'accept'/'keep' -> included=true；'original'/'reject'/'remove' -> included=false
 *   deleted行：'original'/'accept'/'keep' -> included=true（保留原始行）；'modified'/'reject'/'remove' -> included=false
 *   unchanged 行：不受影响
 * @param {ReturnType<typeof buildCandidateRows>} rows
 * @param {number} index 候选行下标
 * @param {string} action
 */
export function applyRowAction(rows, index, action) {
  const next = (rows || []).map((r) => ({ ...r }));
  const row = next[index];
  if (!row) return next;

  if (row.type === 'added') {
    if (action === 'modified' || action === 'accept' || action === 'keep') {
      row.included = true;
    } else if (action === 'original' || action === 'reject' || action === 'remove') {
      row.included = false;
    }
  } else if (row.type === 'deleted') {
    if (action === 'original' || action === 'accept' || action === 'keep') {
      row.included = true;
    } else if (action === 'modified' || action === 'reject' || action === 'remove') {
      row.included = false;
    }
  }
  // unchanged 行保持不变
  return next;
}

/**
 * 便捷合并：直接由原始/修改文本得到默认合并结果（等价于采用修改版本）。
 * @param {string} original
 * @param {string} modified
 * @returns {string}
 */
export function mergeDefault(original, modified) {
  const diff = computeDiff(original, modified);
  const rows = buildCandidateRows(diff);
  return buildMergedResult(rows);
}
