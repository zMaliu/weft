import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = resolve(fileURLToPath(new URL('..', import.meta.url)));
const dataDir = join(app, 'data/v2');
const temp = await mkdtemp(join(tmpdir(), 'weft-isolation-check-'));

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

try {
  const before=await snapshot(dataDir);
  const files=(await readdir(join(app,'test'))).filter(name=>name.endsWith('.test.mjs')).sort();
  if(!files.length)throw new Error('没有找到隔离测试');
  const child=spawn(process.execPath,['--import','./test/helpers/env.mjs','--test',...files.map(name=>'test/'+name)],{
    cwd:app,stdio:'inherit',
    env:{...process.env,NODE_ENV:'test',WEFT_TEST_ISOLATION_REPORT_DIR:temp},
  });
  const code=await new Promise((resolveCode,reject)=>{
    child.once('error',reject);
    child.once('exit',exitCode=>resolveCode(exitCode??1));
  });
  if(code!==0)throw new Error('隔离测试子进程失败，exit='+code);
  const reports=(await readdir(temp)).sort();
  if(JSON.stringify(reports)!==JSON.stringify(files.map(name=>name+'.json')))throw new Error('测试网络隔离报告不完整');
  let calls=0;
  for(const report of reports){
    const {externalCallCount}=JSON.parse(await readFile(join(temp,report),'utf8'));
    if(!Number.isSafeInteger(externalCallCount)||externalCallCount<0)throw new Error('测试网络隔离报告无效');
    calls+=externalCallCount;
  }
  if(calls)throw new Error('测试期间尝试外部网络请求，共 '+calls+' 次');
  if(JSON.stringify(before)!==JSON.stringify(await snapshot(dataDir)))throw new Error('data/v2 文件内容或 mtime 发生变化');
  console.log('PASS 测试进程记录的外部 fetch 请求=0（'+reports.length+' 份报告）');
  console.log('PASS data/v2 内容与 mtime 未变化 ('+before.length+' 个文件)');
} finally {
  await rm(temp,{recursive:true,force:true});
}
