import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { githubSession, githubSessionCookie } from '../src/v2/auth.mjs';

test('OAuth session 接受 GitHub 合法的数字与连字符登录名', () => {
  process.env.LOOM_GITHUB_OAUTH_CLIENT_ID = 'fixture-client';
  process.env.LOOM_GITHUB_OAUTH_CLIENT_SECRET = 'fixture-secret';
  const cookie = githubSessionCookie({ headers: {}, socket: {} }, { id: 42, login: '123-bot', name: 'Fixture' }).split(';')[0];
  assert.deepEqual(githubSession({ headers: { cookie } }), { id: 42, login: '123-bot', name: 'Fixture' });
  delete process.env.LOOM_GITHUB_OAUTH_CLIENT_ID;
  delete process.env.LOOM_GITHUB_OAUTH_CLIENT_SECRET;
});
