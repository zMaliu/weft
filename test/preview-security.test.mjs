import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PREVIEW_TIMEOUT_MS, isSensitivePreviewPath, previewRequestHeaders, previewResponseHeaders } from '../src/v2/preview.mjs';

test('预览代理请求头采用白名单，不转发身份、来源和代理头', () => {
  const headers = previewRequestHeaders({
    accept: 'text/html', cookie: 'session=secret', authorization: 'Bearer secret',
    'proxy-authorization': 'secret', origin: 'https://loom.example', referer: 'https://loom.example',
    'x-forwarded-for': '127.0.0.1', 'x-real-ip': '127.0.0.1', 'x-mlserver-public': '1',
    connection: 'keep-alive', range: 'bytes=0-10',
  });
  assert.equal(headers.get('accept'), 'text/html');
  assert.equal(headers.get('range'), 'bytes=0-10');
  for (const name of ['cookie', 'authorization', 'proxy-authorization', 'origin', 'referer', 'x-forwarded-for', 'x-real-ip', 'x-mlserver-public', 'connection']) {
    assert.equal(headers.has(name), false, name);
  }
});

test('预览响应移除 Cookie、HSTS、hop-by-hop 与自动解压后的编码长度头', () => {
  const headers = previewResponseHeaders(new Headers({
    'content-type': 'text/plain', 'content-encoding': 'gzip', 'content-length': '120',
    'set-cookie': 'session=secret', 'strict-transport-security': 'max-age=31536000',
    connection: 'keep-alive', 'x-frame-options': 'DENY',
  }));
  assert.equal(headers['content-type'], 'text/plain');
  for (const name of ['content-encoding', 'content-length', 'set-cookie', 'strict-transport-security', 'connection', 'x-frame-options']) {
    assert.equal(headers[name], undefined, name);
  }
});

test('工作区密钥路径过滤并将默认预览超时设为至少 120 秒', () => {
  for (const path of ['.env', '.env.production', 'secrets.json', 'credentials.txt', 'private-key.pem', 'cert.p12', 'cert.pfx', 'id.key']) {
    assert.equal(isSensitivePreviewPath(path), true, path);
  }
  assert.equal(isSensitivePreviewPath('src/app.mjs'), false);
  assert.ok(PREVIEW_TIMEOUT_MS >= 120000);
});
