import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = resolve(fileURLToPath(new URL('..', import.meta.url)));
const mlserver = resolve(app, '..', '..');
const source = resolve(process.env.WEFT_BACKUP_SOURCE || mlserver);
const args = process.argv.slice(2);
const includeWorkspaces = args.includes('--with-workspaces');
const outIndex = args.indexOf('--out');
const defaultOut = join(mlserver, 'deploy', 'backups', 'loom-' + new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14));
const output = resolve(outIndex >= 0 ? args[outIndex + 1] || '' : process.env.LOOM_BACKUP_DIR || defaultOut);
const appRoot = resolve(source, 'apps/loom');
if (!isAbsolute(output) || [app, appRoot].some(root =>
  output === root || output.startsWith(root + sep) || root.startsWith(output + sep))) {
  throw new Error('备份输出必须位于 apps/loom 仓库之外');
}

const paths = [
  ['apps/loom/data/v2/agent', 'data/v2/agent'],
  ['apps/loom/data/v2/projects', 'data/v2/projects'],
  ['apps/loom/data/v2/ideas', 'data/v2/ideas'],
  ['apps/loom/data/v2/settings.json', 'data/v2/settings.json'],
  ['apps/loom/.env', '.env'],
  ['deploy/apps.json', 'deploy-snapshot/apps.json'],
  ['deploy/cloudflare.yml', 'deploy-snapshot/cloudflare.yml'],
  ['manage.py', 'deploy-snapshot/manage.py'],
  ['gateway/server.py', 'deploy-snapshot/gateway-server.py'],
];
if (includeWorkspaces) paths.push(['apps/loom/data/v2/workspaces', 'data/v2/workspaces']);

await mkdir(output, { recursive: true, mode: 0o700 });
await chmod(output, 0o700);
const manifest = { createdAt: new Date().toISOString(), files: [], counts: { projects: 0, ideas: 0 } };
const copiedDestinations = [];

async function addFile(srcPath, destPath) {
  const sourceFile = join(source, srcPath);
  const targetFile = join(output, destPath);
  const info = await stat(sourceFile).catch(() => null);
  if (!info?.isFile()) return;
  await mkdir(dirname(targetFile), { recursive: true, mode: 0o700 });
  await copyFile(sourceFile, targetFile);
  const secretFile = ['.env', 'settings.json'].includes(destPath.split(/[\\/]/).at(-1));
  await chmod(targetFile, secretFile ? 0o600 : info.mode & 0o777);
  const content = await readFile(targetFile);
  manifest.files.push({ path: destPath, size: content.length, mtime: info.mtime.toISOString(), sha256: createHash('sha256').update(content).digest('hex') });
  copiedDestinations.push(targetFile);
}

async function addDirectory(srcPath, destPath) {
  const root = join(source, srcPath);
  async function walk(current, rel = '') {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const nextRel = join(rel, entry.name);
      const child = join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await walk(child, nextRel);
      else if (entry.isFile()) await addFile(relative(source, child), join(destPath, nextRel));
    }
  }
  await walk(root);
}

try {
  for (const [src, dest] of paths) {
    const info = await stat(join(source, src)).catch(() => null);
    if (info?.isDirectory()) await addDirectory(src, dest);
    else await addFile(src, dest);
  }
  manifest.counts.projects = manifest.files.filter((entry) => /^data\/v2\/projects\/[^/]+\.json$/.test(entry.path)).length;
  manifest.counts.ideas = manifest.files.filter((entry) => /^data\/v2\/ideas\/[^/]+\.json$/.test(entry.path)).length;
  manifest.files.sort((a, b) => a.path.localeCompare(b.path));
  const manifestPath = join(output, 'manifest.json');
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  await chmod(manifestPath, 0o600);
  console.log(JSON.stringify({ output, files: manifest.files.length, counts: manifest.counts, manifest: 'manifest.json' }));
} catch (error) {
  await rm(output, { recursive: true, force: true });
  throw error;
}
