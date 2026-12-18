import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadDotEnv } from '../server/env.mjs';

test('dotenv 保留注入值、加载新变量，测试模式默认跳过', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'weft-env-'));
  const path = join(dir, '.env');
  await writeFile(path, 'WEFT_TEST_VALUE="from-file"\nEXISTING_VALUE=file\n');
  const env = { NODE_ENV: 'development', EXISTING_VALUE: 'injected' };
  assert.equal(loadDotEnv({ path, env, allowInTest: true }), true);
  assert.equal(env.WEFT_TEST_VALUE, 'from-file');
  assert.equal(env.EXISTING_VALUE, 'injected');
  const testEnv = { NODE_ENV: 'test' };
  assert.equal(loadDotEnv({ path, env: testEnv }), false);
  assert.equal(testEnv.WEFT_TEST_VALUE, undefined);
  await rm(dir, { recursive: true, force: true });
});
