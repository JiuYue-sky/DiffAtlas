import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { getPluginStageDir, handleOldWorkspaceMirror } from '../scripts/plugin-stage.mjs';

let root, mirror, stage;
const manifest = { name: 'diffatlas', repository: 'https://github.com/JiuYue-sky/DiffAtlas' };
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'diffatlas-upgrade-'));
  mirror = path.join(root, '.agents', 'plugins', 'diffatlas');
  stage = getPluginStageDir(root, true);
  fs.mkdirSync(mirror, { recursive: true });
  fs.writeFileSync(path.join(root, 'plugin.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(mirror, 'plugin.json'), JSON.stringify({ ...manifest, version: '0.1.0' }));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it('retires the complete old workspace mirror only for global staging, safely on retry', () => {
  fs.writeFileSync(path.join(mirror, 'local.txt'), 'local edit');
  handleOldWorkspaceMirror(root, mirror, true);
  expect(() => handleOldWorkspaceMirror(root, stage)).toThrow(/duplicate/);
  handleOldWorkspaceMirror(root, stage, true);
  handleOldWorkspaceMirror(root, stage, true);
  expect(fs.existsSync(mirror)).toBe(false);
  const parent = path.join(root, '.agents', 'retired-plugins');
  const backups = fs.readdirSync(parent);
  expect(backups).toHaveLength(1);
  expect(fs.readFileSync(path.join(parent, backups[0], 'diffatlas', 'local.txt'), 'utf8')).toBe('local edit');
});
it('leaves unrecognized same-name plugins in place and reports the conflict', () => {
  fs.writeFileSync(path.join(mirror, 'plugin.json'), JSON.stringify({ name: 'diffatlas' }));
  expect(() => handleOldWorkspaceMirror(root, stage, true)).toThrow(/duplicate/);
  expect(fs.existsSync(mirror)).toBe(true);
});

it('finds the same global manifest name in a catalog-ID directory with JSONC metadata', () => {
  const plugins = path.join(root, 'user-plugins');
  const installed = path.join(plugins, 'catalog-123');
  fs.mkdirSync(installed, { recursive: true });
  expect(getPluginStageDir(root, false, plugins)).toBe(mirror);
  fs.writeFileSync(path.join(installed, 'plugin.json'), '{/* catalog */ "name":"diffatlas",}');
  expect(getPluginStageDir(root, false, plugins)).toBe(stage);
});
