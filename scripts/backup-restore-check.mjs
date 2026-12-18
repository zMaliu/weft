import { createHash } from 'node:crypto';
import { lstat, mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const backup = resolve(process.argv[2] || '');
if (!process.argv[2]) throw new Error('用法：node scripts/backup-restore-check.mjs <backup-dir>');
function validateJSON(text) {
  try { return JSON.parse(text); }
  catch { throw new Error('备份中存在无法解析的 JSON 数据'); }
}
const manifest = validateJSON(await readFile(join(backup, 'manifest.json'), 'utf8'));
if(!Array.isArray(manifest.files))throw new Error('无法读取备份清单');
const restore = await mkdtemp(join(tmpdir(), 'weft-restore-drill-'));
try {
  const visited=new Set();
  for (const entry of manifest.files) {
    const parts=typeof entry?.path==='string'?entry.path.split('/'):[];
    if(!parts.length||parts.some(part=>!part||part==='.'||part==='..'||/[\\:\x00-\x1f]/.test(part))||visited.has(entry.path))throw new Error('备份清单包含重复或无效路径');
    visited.add(entry.path);
    let source=backup;
    for(const [i,part] of parts.entries()){
      source=join(source,part);
      const info=await lstat(source);
      if(i===parts.length-1?!info.isFile():!info.isDirectory())throw new Error('备份文件或目录类型无效');
    }
    const target = join(restore, entry.path);
    await mkdir(dirname(target), { recursive: true });
    const bytes = await readFile(source);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== entry.sha256 || (Number.isSafeInteger(entry.size)&&bytes.length!==entry.size)) throw new Error('恢复校验失败');
    await writeFile(target,bytes,{mode:0o600,flag:'wx'});
    if (/\.json$/.test(entry.path)) validateJSON(bytes.toString('utf8'));
    if (/\.jsonl$/.test(entry.path)) {
      for (const line of bytes.toString('utf8').split('\n')) {
        if (line.trim()) validateJSON(line);
      }
    }
  }
  console.log('PASS restored_files=' + manifest.files.length + ' sha256_and_json_jsonl=valid target=/tmp');
} finally {
  await rm(restore, { recursive: true, force: true });
}
