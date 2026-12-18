// Shared safety boundary for Node's test runner. This module must load before
// application modules so no test can inherit production credentials or paths.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

process.env.NODE_ENV = 'test';
for (const key of [
  'DEEPSEEK_API_KEY', 'GITHUB_TOKEN', 'LOOM_GITHUB_ADMIN_LOGIN',
  'LOOM_GITHUB_OAUTH_CLIENT_ID', 'LOOM_GITHUB_OAUTH_CLIENT_SECRET',
  'LOOM_SESSION_SECRET', 'LOOM_REQUIRE_GITHUB_OAUTH',
  'LOOM_AUTH_MODE','LOOM_PORTAL_LOGIN','LOOM_PORTAL_URL','LOOM_PORTAL_SESSION_KEY_FILE',
  'LOOM_AGENT_DAILY_TOKENS','LOOM_WORKSPACE_DAILY_TOKENS','LOOM_MODEL_PRICE_MODEL','LOOM_MODEL_PRICE_CURRENCY',
  'LOOM_MODEL_PRICE_INPUT','LOOM_MODEL_PRICE_OUTPUT','LOOM_MODEL_PRICE_CACHED_INPUT',
]) delete process.env[key];
process.env.LOOM_GITHUB_SYNC_DISABLE = '1';
process.env.LOOM_GITHUB_AUTO_IMPORT = '0';

const root = mkdtempSync(join(tmpdir(), 'weft-test-'));
for (const name of ['projects', 'ideas', 'workspaces', 'legacy-projects', 'fs']) {
  mkdirSync(join(root, name), { recursive: true });
}
process.env.LOOM_V2_DATA_DIR = join(root, 'projects');
process.env.LOOM_V2_IDEA_DIR = join(root, 'ideas');
process.env.LOOM_V2_SETTINGS = join(root, 'settings.json');
process.env.LOOM_WORKSPACE_DIR = join(root, 'workspaces');
process.env.LOOM_PROJECTS_DIR = join(root, 'legacy-projects');
process.env.LOOM_FS_ROOT = join(root, 'fs');

const nativeFetch = globalThis.fetch.bind(globalThis);
globalThis.__weftTestRawFetch = nativeFetch;
globalThis.__weftTestExternalCalls = [];
globalThis.fetch = (input, init = {}) => {
  const address = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
  let local = false;
  try { local = ['127.0.0.1', 'localhost', '::1'].includes(new URL(address).hostname); } catch { /* relative URL */ }
  const method = String(init.method || 'GET').toUpperCase();
  if (!local) {
    globalThis.__weftTestExternalCalls.push(true);
    return Promise.reject(new Error('外部网络已在测试环境禁用'));
  }
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return nativeFetch(input, init);
  const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
  if (!headers.has('X-Weft-CSRF')) headers.set('X-Weft-CSRF', '1');
  return nativeFetch(input, { ...init, headers });
};

const testFile=basename(process.argv[1]||'');
if (process.env.WEFT_TEST_ISOLATION_REPORT_DIR && testFile.endsWith('.test.mjs')) {
  process.on('exit', () => {
    try {
      writeFileSync(join(process.env.WEFT_TEST_ISOLATION_REPORT_DIR,testFile+'.json'),
        JSON.stringify({externalCallCount:globalThis.__weftTestExternalCalls.length}),{flag:'wx'});
    } catch { /* Verification reports missing files. */ }
  });
}
