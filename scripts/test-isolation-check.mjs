import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = resolve(fileURLToPath(new URL('..', import.meta.url)));
const dataDir = join(app, 'data/v2');
const temp = await mkdtemp(join(tmpdir(), 'weft-isolation-check-'));
const reportPath = join(temp, 'network-report.json');

async function snapshot(directory) {
  const entries = [];
  async function walk(path) {
    for (const name of (await readdir(path, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = join(path, name.name);
      if (name.isDirectory()) await walk(absolute);
      else if (name.isFile()) {
        const [content, info] = await Promise.all([readFile(absolute), stat(absolute)]);
        entries.push({ path: absolute.slice(directory.length + 1), mtimeMs: info.mtimeMs, size: info.size,
          sha256: createHash('sha256').update(content).digest('hex') });
      }
    }
  }
  await walk(directory);
  return entries;
}

const before = await snapshot(dataDir);
const child = spawn(process.execPath, ['--import', './test/helpers/env.mjs', '--test', 'test/*.test.mjs'], {
  cwd: app,
  shell: true,
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: 'test', WEFT_TEST_ISOLATION_REPORT: reportPath },
});
const code = await new Promise((resolveCode, reject) => {
  child.once('error', reject);
  child.once('exit', (exitCode) => resolveCode(exitCode ?? 1));
});
const after = await snapshot(dataDir);
let calls = [];
try { calls = JSON.parse(await readFile(reportPath, 'utf8')).externalCalls || []; }
catch { throw new Error('测试网络隔离报告缺失'); }
const dataUnchanged = JSON.stringify(before) === JSON.stringify(after);
await rm(temp, { recursive: true, force: true });
if (code !== 0) throw new Error('隔离测试子进程失败，exit=' + code);
if (calls.length) throw new Error('测试期间尝试外部网络请求，共 ' + calls.length + ' 次');
if (!dataUnchanged) throw new Error('真实 data/v2 文件内容或 mtime 发生变化');
console.log('PASS 外部网络请求=0');
console.log('PASS 真实 data/v2 内容与 mtime 未变化 (' + before.length + ' 个文件)');
