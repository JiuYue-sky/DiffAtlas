import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';

function workspaceMirror(projectRoot) {
  return path.join(projectRoot, '.agents', 'plugins', 'diffatlas');
}

function pluginManifest(dir) {
  const file = path.join(dir, 'plugin.json');
  if (!fs.existsSync(file)) return null;
  const result = ts.parseConfigFileTextToJson(file, fs.readFileSync(file, 'utf8'));
  return result.error ? null : result.config;
}

export function getPluginStageDir(projectRoot, globalStageRequested, pluginsDir = path.join(os.homedir(), '.gemini', 'config', 'plugins')) {
  // The loader keys collisions by manifest name. Marketplace directory names can be catalog IDs.
  const foundGlobal = globalStageRequested || (fs.existsSync(pluginsDir) &&
    fs.readdirSync(pluginsDir, { withFileTypes: true }).some((entry) => {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) return false;
      const manifest = pluginManifest(path.join(pluginsDir, entry.name));
      return manifest && (manifest.name ?? entry.name) === 'diffatlas';
    }));
  return foundGlobal
    ? path.join(projectRoot, 'dist', 'staging', 'diffatlas')
    : workspaceMirror(projectRoot);
}

// Keep the complete previous directory, including local edits. Never follow links
// out of the repo or move a same-name plugin belonging to another publisher.
export function handleOldWorkspaceMirror(projectRoot, stageDir, archive = false) {
  const mirror = workspaceMirror(projectRoot);
  if (stageDir === mirror || !fs.existsSync(mirror)) return;
  const canonicalRoot = fs.realpathSync(projectRoot);
  const expected = workspaceMirror(canonicalRoot);
  if (path.relative(expected, fs.realpathSync(mirror)) !== '') {
    throw new Error(`Workspace plugin is linked. Resolve the global name collision at ${mirror}.`);
  }
  const manifest = path.join(mirror, 'plugin.json');
  if (!fs.existsSync(manifest)) return;
  const old = pluginManifest(mirror);
  if (!old) throw new Error(`Cannot identify workspace manifest at ${manifest}. Check the name collision manually.`);
  if (old.name && old.name !== 'diffatlas') return;
  const upstream = JSON.parse(fs.readFileSync(path.join(projectRoot, 'plugin.json'), 'utf8'));
  if (!archive || old.name !== upstream.name || !old.repository || old.repository !== upstream.repository) {
    throw new Error(`A workspace plugin still claims "diffatlas" at ${mirror}. Resolve the duplicate before global staging.`);
  }
  const parent = path.join(canonicalRoot, '.agents', 'retired-plugins');
  fs.mkdirSync(parent, { recursive: true });
  if (path.relative(parent, fs.realpathSync(parent)) !== '') throw new Error('Linked mirror backup directory.');
  const destination = path.join(fs.mkdtempSync(path.join(parent, 'diffatlas-')), 'diffatlas');
  fs.renameSync(mirror, destination);
  console.log(`[DiffAtlas Build] Previous workspace copy preserved at ${destination}`);
}
