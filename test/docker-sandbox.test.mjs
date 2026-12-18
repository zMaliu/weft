import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const enabled = process.env.DOCKER_TEST === '1';
const docker = process.env.LOOM_DOCKER_BIN || 'docker';
const image = process.env.LOOM_PREVIEW_IMAGE || 'node:22-alpine';
const runDocker = (args, options = {}) => execFileSync(docker, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });

test('DOCKER_TEST gated sandbox probes', { skip: enabled ? false : '设置 DOCKER_TEST=1 后运行隔离 Docker 攻击探针' }, async (t) => {
  runDocker(['info'], { stdio: 'ignore' });
  const root = await mkdtemp(join(tmpdir(), 'weft-docker-probe-'));
  const network = 'weft-probe-' + process.pid;
  try {
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'probe', version: '1.0.0', scripts: { postinstall: 'node postinstall.js' } }));
    await writeFile(join(root, 'postinstall.js'), "require('node:fs').writeFileSync('/workspace/postinstall-ran', 'bad')\n");
    await writeFile(join(root, 'package-lock.json'), JSON.stringify({ name: 'probe', version: '1.0.0', lockfileVersion: 3, packages: { '': { name: 'probe', version: '1.0.0' } } }));
    runDocker(['run', '--rm', '--add-host', 'host.docker.internal:127.0.0.1', '-v', root + ':/workspace', '-w', '/workspace', image, 'npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], { timeout: 180000 });
    assert.equal(await import('node:fs/promises').then(({ access }) => access(join(root, 'postinstall-ran')).then(() => true, () => false)), false);
    runDocker(['network', 'create', '--internal', network]);
    const result = runDocker(['run', '--rm', '--network', network, '--add-host', 'host.docker.internal:127.0.0.1', image, 'node', '-e',
      "fetch('http://host.docker.internal:3410').then(()=>process.exit(1),()=>process.exit(0))"], { timeout: 30000 });
    assert.equal(typeof result, 'string');
  } finally {
    try { runDocker(['network', 'rm', network]); } catch { /* network may not have been created */ }
    await rm(root, { recursive: true, force: true });
  }
});
