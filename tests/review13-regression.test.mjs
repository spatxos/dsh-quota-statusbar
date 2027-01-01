import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const CLIENT = new URL('../client.js', import.meta.url);

test('SettingsCard keeps its display notice above the dock checkbox grid', async () => {
  const source = await fs.readFile(CLIENT, 'utf8');
  const start = source.indexOf('// Dock items grid');
  const end = source.indexOf('// Template editor', start);
  assert.ok(start >= 0 && end > start, 'Dock items grid block is present');
  const block = source.slice(start, end);

  const hint = block.indexOf("t('sec.dockItemsHint')");
  const notice = block.indexOf('displayNotice(state)');
  const preview = block.indexOf('h(DockPreview');
  const grid = block.indexOf("className: 'dqs-check-grid'");
  assert.ok(hint >= 0, 'dock items hint is present');
  assert.ok(notice > hint, 'displayNotice follows the dock items hint');
  assert.ok(preview > notice, 'displayNotice is above DockPreview');
  assert.ok(grid > preview, 'checkbox grid follows DockPreview');

  const gridBlock = block.slice(grid);
  assert.equal((gridBlock.match(/displayNotice\(state\)/g) || []).length, 0,
    'displayNotice is no longer a grid child');
});
