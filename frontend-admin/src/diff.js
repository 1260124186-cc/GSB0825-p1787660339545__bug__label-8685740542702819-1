export function splitLines(text) {
  if (text === null || text === undefined || text === '') return [];
  return text.split('\n');
}

export function computeDiff(original, modified) {
  const originalLines = splitLines(original);
  const modifiedLines = splitLines(modified);
  const m = originalLines.length;
  const n = modifiedLines.length;

  if (m === 0 && n === 0) return [];

  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (originalLines[i - 1] === modifiedLines[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }
  }

  const result = [];
  let i = m;
  let j = n;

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
        originalLine: null,
        modifiedLine: j - 1,
        content: modifiedLines[j - 1]
      });
      j--;
    } else {
      result.unshift({
        type: 'deleted',
        originalLine: i - 1,
        modifiedLine: null,
        content: originalLines[i - 1]
      });
      i--;
    }
  }

  return result;
}

export function hasChanges(diffResult) {
  if (!diffResult || diffResult.length === 0) return false;
  return diffResult.some(d => d.type !== 'unchanged');
}

export function getDefaultLineChoices(diffResult) {
  const choices = {};
  if (!diffResult) return choices;
  diffResult.forEach((diff, index) => {
    if (diff.type === 'unchanged') {
      choices[index] = 'both';
    } else if (diff.type === 'added') {
      choices[index] = 'modified';
    } else if (diff.type === 'deleted') {
      choices[index] = 'deleted';
    }
  });
  return choices;
}

export function buildMergedResult(diffResult, lineChoices) {
  const lines = [];
  const lineMap = [];

  if (!diffResult) return { content: '', lineMap };

  diffResult.forEach((diff, diffIndex) => {
    const choice = lineChoices[diffIndex];

    if (diff.type === 'unchanged') {
      lines.push(diff.content);
      lineMap.push({ diffIndex, type: 'unchanged', choice: 'both' });
    } else if (diff.type === 'added') {
      if (choice !== 'original') {
        lines.push(diff.content);
        lineMap.push({ diffIndex, type: 'added', choice: choice || 'modified' });
      }
    } else if (diff.type === 'deleted') {
      if (choice !== 'removed') {
        lines.push(diff.content);
        lineMap.push({ diffIndex, type: 'deleted', choice: choice || 'deleted' });
      }
    }
  });

  return { content: lines.join('\n'), lineMap };
}
