import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { expect, it } from 'vitest';

it('keeps stdio responsive and stops synchronous indexing after a scan deadline', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'da-stdio-'));
  const client = new Client({ name: 'deadline-test', version: '1' });
  try {
    const preload = path.join(root, 'slow-read.cjs');
    // Emulate a blocking filesystem during the synchronous JVM declaration pass.
    fs.writeFileSync(preload, `
      const fs = require('node:fs');
      const read = fs.readFileSync;
      fs.readFileSync = function (file, ...rest) {
        if (String(file).endsWith('Blocked.java')) {
          fs.writeFileSync('entered', '');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500);
          fs.writeFileSync('completed', '');
        }
        return read(file, ...rest);
      };
    `);
    const project = path.join(root, 'project');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, 'base.ts'), 'export const value = 1;');
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: ['--require', preload, path.resolve('dist/server/index.mjs'), '--plugin-root=' + root, '--data-dir=' + root],
      cwd: root,
      env: { DIFFATLAS_TOOL_TIMEOUT_MS: '1000' },
    }));
    const analyze = () => client.callTool({ name: 'app_analyze_impact', arguments: { workspacePath: project } });
    expect((await analyze()).structuredContent).toMatchObject({ impact: { totalIndexedCodeFiles: 1 } });
    const blocked = path.join(project, 'Blocked.java');
    fs.writeFileSync(blocked, 'package example; class Blocked {}');
    const start = performance.now();
    const scan = analyze();
    await expect.poll(() => fs.existsSync(path.join(root, 'entered')), { timeout: 2000 }).toBe(true);
    await client.listTools();
    const result = await scan;
    expect(result.structuredContent).toMatchObject({ code: 'SCAN_TIMEOUT' });
    expect(performance.now() - start).toBeLessThan(2000);
    fs.unlinkSync(blocked);
    expect((await analyze()).structuredContent).toMatchObject({ impact: { totalIndexedCodeFiles: 1 } });
    await wait(1600);
    expect(fs.existsSync(path.join(root, 'completed'))).toBe(false);
  } finally {
    await client.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
