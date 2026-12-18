// 进度分母为 0（刚生成的草稿项目）时必须给出 0 与可读结论，而不是 NaN。
import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildReport } from '../src/report.mjs';

test('零任务项目：三口径为 0，不出现 NaN，结论可读', async () => {
  const seed = JSON.parse(await readFile(new URL('../data/seed-linli.json', import.meta.url), 'utf8'));
  seed.node4.tasks = [];
  seed.node4.commits = [];
  seed.node4.evidence = [];
  const r = buildReport(seed);
  assert.equal(r.progress.headline.naiveTaskPct, 0);
  assert.equal(r.progress.headline.completedWeightPct, 0);
  assert.equal(r.progress.headline.weightedPct, 0);
  assert.doesNotMatch(r.progress.headline.reading, /NaN/);
  assert.match(r.progress.headline.reading, /还没有任务/);
  assert.equal(r.progress.rows.length, 0);
});
