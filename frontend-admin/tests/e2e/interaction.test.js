import { test, expect } from '@playwright/test';

const EDITOR_INIT_WAIT = 1200;
const DEBOUNCE_WAIT = 500;

async function waitForEditors({ page }) {
  await page.goto('/');
  await page.waitForFunction(() => {
    const app = window.__app;
    return app && app.originalEditor && app.modifiedEditor && app.mergeResultEditor && app._isInitialized;
  }, { timeout: 10000 });
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    document.querySelectorAll('.toast').forEach(t => t.remove());
  });
}

async function resetApp({ page }) {
  await page.evaluate(() => {
    const app = window.__app;
    const { originalEditor, modifiedEditor } = app;
    const origLines = originalEditor.getModel().getLineCount();
    const modLines = modifiedEditor.getModel().getLineCount();
    originalEditor.getModel().applyEdits([{
      range: { startLineNumber: 1, startColumn: 1, endLineNumber: origLines, endColumn: originalEditor.getModel().getLineMaxColumn(origLines) },
      text: [
        'function calculateTotal(items) {',
        '  let total = 0;',
        '  for (let i = 0; i < items.length; i++) {',
        '    total += items[i].price;',
        '  }',
        '  return total;',
        '}',
        '',
        '// Old authentication flow',
        'function login(user, password) {',
        "  if (user === 'admin' && password === '1234') {",
        '    return true;',
        '  }',
        '  return false;',
        '}',
      ].join('\n'),
    }]);
    modifiedEditor.getModel().applyEdits([{
      range: { startLineNumber: 1, startColumn: 1, endLineNumber: modLines, endColumn: modifiedEditor.getModel().getLineMaxColumn(modLines) },
      text: [
        'function calculateTotal(items) {',
        '  // Uses reduce for better readability',
        '  return items.reduce((sum, item) => sum + item.price, 0);',
        '}',
        '',
        '// Updated authentication with hash',
        'async function login(user, password) {',
        "  const hash = await crypto.subtle.digest('SHA-256', password);",
        '  // Verify against database...',
        '  // TODO: Implement actual DB check',
        '  return verifyUser(user, hash);',
        '}',
      ].join('\n'),
    }]);
  });
  await page.waitForTimeout(DEBOUNCE_WAIT);
  await page.evaluate(() => {
    document.querySelectorAll('.toast').forEach(t => t.remove());
  });
}

async function clearToasts(page) {
  await page.evaluate(() => {
    document.querySelectorAll('.toast').forEach(t => t.remove());
  });
}

test.describe('编辑器防抖自动重算', () => {
  test.beforeEach(waitForEditors);
  test.beforeEach(resetApp);

  test('编辑左侧原始代码后防抖同步合并结果', async ({ page }) => {
    const marker = '// LEFT_EDIT_SYNC_TEST';

    await page.evaluate((m) => {
      const app = window.__app;
      const model = app.originalEditor.getModel();
      const lastLine = model.getLineCount();
      const lastCol = model.getLineMaxColumn(lastLine);
      model.applyEdits([{
        range: { startLineNumber: lastLine, startColumn: lastCol, endLineNumber: lastLine, endColumn: lastCol },
        text: '\n' + m,
      }]);
    }, marker);

    await page.waitForTimeout(DEBOUNCE_WAIT);

    const hasMarker = await page.evaluate((m) => {
      return window.__app.mergeResultEditor.getValue().includes(m);
    }, marker);

    expect(hasMarker).toBe(true);
  });

  test('编辑右侧变更代码后防抖同步合并结果', async ({ page }) => {
    const marker = '// RIGHT_EDIT_SYNC_TEST';

    await page.evaluate((m) => {
      const app = window.__app;
      const model = app.modifiedEditor.getModel();
      const lastLine = model.getLineCount();
      const lastCol = model.getLineMaxColumn(lastLine);
      model.applyEdits([{
        range: { startLineNumber: lastLine, startColumn: lastCol, endLineNumber: lastLine, endColumn: lastCol },
        text: '\n' + m,
      }]);
    }, marker);

    await page.waitForTimeout(DEBOUNCE_WAIT);

    const hasMarker = await page.evaluate((m) => {
      return window.__app.mergeResultEditor.getValue().includes(m);
    }, marker);

    expect(hasMarker).toBe(true);
  });

  test('防抖期内连续编辑只触发一次最终重算', async ({ page }) => {
    await page.evaluate(() => {
      const app = window.__app;
      app._recomputeCount = 0;
      const orig = app.recomputeDiff.bind(app);
      app.recomputeDiff = (opts) => { app._recomputeCount++; return orig(opts); };

      const model = app.originalEditor.getModel();
      const lastLine = model.getLineCount();
      const lastCol = model.getLineMaxColumn(lastLine);
      for (let i = 0; i < 5; i++) {
        model.applyEdits([{
          range: { startLineNumber: lastLine, startColumn: lastCol + i, endLineNumber: lastLine, endColumn: lastCol + i },
          text: 'X',
        }]);
      }
    });

    await page.waitForTimeout(DEBOUNCE_WAIT);

    const count = await page.evaluate(() => window.__app._recomputeCount);
    expect(count).toBe(1);
  });
});

test.describe('接受两者后手动模式', () => {
  test.beforeEach(waitForEditors);
  test.beforeEach(resetApp);

  test('点击接受两者后清除所有差异装饰器', async ({ page }) => {
    const beforeDecos = await page.evaluate(() => {
      return window.__app._diffDecorations ? window.__app._diffDecorations.length : 0;
    });
    expect(beforeDecos).toBeGreaterThan(0);

    await page.evaluate(() => window.__app.acceptBothChanges());

    const afterDecos = await page.evaluate(() => {
      return window.__app._diffDecorations ? window.__app._diffDecorations.length : 0;
    });
    expect(afterDecos).toBe(0);

    const manualMode = await page.evaluate(() => window.__app._manualMode);
    expect(manualMode).toBe(true);

    const lineMapLen = await page.evaluate(() => window.__app.resultLineMap.length);
    expect(lineMapLen).toBe(0);
  });

  test('接受两者后手动编辑不重新出现差异装饰器', async ({ page }) => {
    await page.evaluate(() => window.__app.acceptBothChanges());

    await page.evaluate(() => {
      const app = window.__app;
      const model = app.mergeResultEditor.getModel();
      const lastLine = model.getLineCount();
      const lastCol = model.getLineMaxColumn(lastLine);
      model.applyEdits([{
        range: { startLineNumber: lastLine, startColumn: lastCol, endLineNumber: lastLine, endColumn: lastCol },
        text: '\n// MANUAL_EDIT_SHOULD_NOT_MARK',
      }]);
    });

    await page.waitForTimeout(DEBOUNCE_WAIT);

    const decos = await page.evaluate(() => {
      return window.__app._diffDecorations ? window.__app._diffDecorations.length : 0;
    });
    expect(decos).toBe(0);

    const manualMode = await page.evaluate(() => window.__app._manualMode);
    expect(manualMode).toBe(true);
  });

  test('接受两者后点击 glyph margin 不弹出行操作菜单', async ({ page }) => {
    await page.evaluate(() => window.__app.acceptBothChanges());

    const menuExistsBefore = await page.locator('.line-action-menu').count();
    expect(menuExistsBefore).toBe(0);

    await page.evaluate(() => {
      window.__app.handleLineAction(1);
    });

    await page.waitForTimeout(100);

    const menuExistsAfter = await page.locator('.line-action-menu').count();
    expect(menuExistsAfter).toBe(0);
  });

  test('接受两者后 DOM 中不残留 diff-line-added / diff-line-deleted 样式', async ({ page }) => {
    await page.evaluate(() => window.__app.acceptBothChanges());

    await expect.poll(async () => {
      return page.locator('#merge-result-container .diff-line-added').count();
    }, { timeout: 3000 }).toBe(0);

    await expect.poll(async () => {
      return page.locator('#merge-result-container .diff-line-deleted').count();
    }, { timeout: 3000 }).toBe(0);
  });
});

test.describe('关闭结果页后编辑器不重复创建', () => {
  test.beforeEach(waitForEditors);
  test.beforeEach(resetApp);

  test('关闭再打开合并结果卡片复用同一个编辑器实例', async ({ page }) => {
    await clearToasts(page);
    await page.click('#merge-btn');
    await page.waitForTimeout(1000);

    const cardVisible1 = await page.evaluate(() => {
      return document.getElementById('merge-result-card').style.display !== 'none';
    });
    expect(cardVisible1).toBe(true);

    const editorId1 = await page.evaluate(() => {
      return window.__app.mergeResultCardEditor && window.__app.mergeResultCardEditor.getId();
    });
    expect(editorId1).toBeTruthy();

    await page.click('#close-merge-result-card');
    await page.waitForTimeout(300);

    const cardHidden = await page.evaluate(() => {
      return document.getElementById('merge-result-card').style.display === 'none';
    });
    expect(cardHidden).toBe(true);

    const editorStillExists = await page.evaluate(() => {
      return !!window.__app.mergeResultCardEditor;
    });
    expect(editorStillExists).toBe(true);

    await clearToasts(page);
    await page.click('#merge-btn');
    await page.waitForTimeout(1000);

    const cardVisible2 = await page.evaluate(() => {
      return document.getElementById('merge-result-card').style.display !== 'none';
    });
    expect(cardVisible2).toBe(true);

    const editorId2 = await page.evaluate(() => {
      return window.__app.mergeResultCardEditor && window.__app.mergeResultCardEditor.getId();
    });
    expect(editorId2).toBe(editorId1);
  });

  test('多次打开关闭合并结果卡片不会增加 Monaco model 数量', async ({ page }) => {
    const countModels = () => {
      const app = window.__app;
      const editors = [app.originalEditor, app.modifiedEditor, app.mergeResultEditor, app.mergeResultCardEditor];
      const modelUris = new Set();
      editors.forEach(e => {
        if (e) {
          const m = e.getModel();
          if (m) modelUris.add(m.uri.toString());
        }
      });
      return modelUris.size;
    };

    await clearToasts(page);
    await page.click('#merge-btn');
    await page.waitForTimeout(900);
    await page.click('#close-merge-result-card');
    await page.waitForTimeout(300);

    const initialModelCount = await page.evaluate(countModels);
    expect(initialModelCount).toBe(4);

    for (let i = 0; i < 3; i++) {
      await clearToasts(page);
      await page.click('#merge-btn');
      await page.waitForTimeout(900);
      await page.click('#close-merge-result-card');
      await page.waitForTimeout(200);
    }

    const finalModelCount = await page.evaluate(countModels);

    expect(finalModelCount).toBe(initialModelCount);
  });
});

test.describe('删除行默认可见且逐行操作', () => {
  test.beforeEach(waitForEditors);
  test.beforeEach(resetApp);

  test('删除行默认显示在合并结果中且带 deleted choice', async ({ page }) => {
    const result = await page.evaluate(() => {
      const app = window.__app;
      const model = app.mergeResultEditor.getModel();
      const deletedEntries = app.resultLineMap.filter(e => e.type === 'deleted');
      const allDeleted = deletedEntries.every(e => e.choice === 'deleted');
      const deletedContents = deletedEntries.map(e => {
        const line = app.resultLineMap.indexOf(e) + 1;
        return model.getLineContent(line);
      });
      return {
        deletedCount: deletedEntries.length,
        allChoicesDeleted: allDeleted,
        hasLetTotal: deletedContents.some(c => c.includes('let total = 0')),
        hasOldAuth: deletedContents.some(c => c.includes('Old authentication flow')),
      };
    });

    expect(result.deletedCount).toBeGreaterThan(0);
    expect(result.allChoicesDeleted).toBe(true);
    expect(result.hasLetTotal).toBe(true);
    expect(result.hasOldAuth).toBe(true);
  });

  test('保留删除行后 choice 变为 original 且行仍存在', async ({ page }) => {
    const result = await page.evaluate(() => {
      const app = window.__app;
      const deletedEntry = app.resultLineMap.find(e => e.type === 'deleted' && e.choice === 'deleted');
      const beforeLineCount = app.mergeResultEditor.getModel().getLineCount();
      const diffIndex = deletedEntry.diffIndex;

      app.applyLineAction(diffIndex, 'original');

      const afterChoice = app.lineChoices[diffIndex];
      const afterLineCount = app.mergeResultEditor.getModel().getLineCount();
      const stillInMap = app.resultLineMap.some(e => e.diffIndex === diffIndex);

      return { beforeLineCount, afterLineCount, afterChoice, stillInMap };
    });

    expect(result.afterChoice).toBe('original');
    expect(result.afterLineCount).toBe(result.beforeLineCount);
    expect(result.stillInMap).toBe(true);
  });

  test('移除删除行后该行从结果和 lineMap 中消失', async ({ page }) => {
    const result = await page.evaluate(() => {
      const app = window.__app;
      const deletedEntry = app.resultLineMap.find(e => e.type === 'deleted' && e.choice === 'deleted');
      const beforeLineCount = app.mergeResultEditor.getModel().getLineCount();
      const diffIndex = deletedEntry.diffIndex;
      const beforeContent = app.mergeResultEditor.getModel().getLineContent(
        app.resultLineMap.indexOf(deletedEntry) + 1
      );

      app.applyLineAction(diffIndex, 'remove');

      const afterChoice = app.lineChoices[diffIndex];
      const afterLineCount = app.mergeResultEditor.getModel().getLineCount();
      const stillInMap = app.resultLineMap.some(e => e.diffIndex === diffIndex);
      const afterContent = app.mergeResultEditor.getValue();

      return {
        beforeLineCount,
        afterLineCount,
        afterChoice,
        stillInMap,
        contentRemoved: !afterContent.includes(beforeContent.trim()) || afterLineCount < beforeLineCount,
      };
    });

    expect(result.afterChoice).toBe('removed');
    expect(result.afterLineCount).toBeLessThan(result.beforeLineCount);
    expect(result.stillInMap).toBe(false);
  });
});
