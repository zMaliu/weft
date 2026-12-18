import { createServer } from 'node:http';

const target = process.argv.find((value) => value.startsWith('--url='))?.slice(6);
const controller = new AbortController();
const server = createServer((req, res) => {
  if (req.url !== '/events') { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
  res.flushHeaders();
  res.write(': connected\n\n');
  res.write('id: 1\nevent: assistant.message\ndata: {"seq":1,"text":"ready"}\n\n');
  res.write(': hb 10000\n\n');
  res.write('id: 2\nevent: system.notice\ndata: {"seq":2,"code":"SMOKE"}\n\n');
  res.end();
});

let localUrl = target;
if (!localUrl) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  localUrl = 'http://127.0.0.1:' + server.address().port + '/events';
}

try {
  const response = await fetch(localUrl, { signal: AbortSignal.timeout(20000), headers: { Accept: 'text/event-stream' } });
  if (!response.ok || !String(response.headers.get('content-type')).includes('text/event-stream')) throw new Error('SSE 响应状态或 Content-Type 无效');
  const text = await response.text();
  const checks = {
    connected: text.includes(': connected'),
    firstMessage: /id: 1\nevent: assistant\.message/.test(text),
    heartbeat: text.includes(': hb '),
    resumedEvent: /id: 2\nevent: system\.notice/.test(text),
  };
  for (const [name, passed] of Object.entries(checks)) console.log((passed ? 'PASS ' : 'FAIL ') + name);
  if (Object.values(checks).some((passed) => !passed)) process.exitCode = 1;
  if (!target) console.log('MODE local mock upstream; pass --url=<SSE URL> for an endpoint smoke check');
} finally {
  controller.abort();
  if (server.listening) await new Promise((resolve) => server.close(resolve));
}
