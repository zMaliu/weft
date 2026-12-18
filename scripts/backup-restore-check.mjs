import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const backup = resolve(process.argv[2] || '');
if (!process.argv[2]) throw new Error('用法：node scripts/backup-restore-check.mjs <backup-dir>');
const manifest = JSON.parse(await readFile(join(backup, 'manifest.json'), 'utf8'));
const restore = await mkdtemp(join(tmpdir(), 'weft-restore-drill-'));
try {
  for (const entry of manifest.files || []) {
    const source = join(backup, entry.path);
    const target = join(restore, entry.path);
    await mkdir(dirname(target), { recursive: true });
    await cp(source, target);
    const bytes = await readFile(target);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== entry.sha256) throw new Error('恢复校验失败：' + entry.path);
    if (/\.json$/.test(entry.path)) JSON.parse(bytes.toString('utf8'));
  }
  console.log('PASS restored_files=' + (manifest.files || []).length + ' sha256_and_json=valid target=/tmp');
} finally {
  await rm(restore, { recursive: true, force: true });
}
