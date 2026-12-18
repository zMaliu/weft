import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { recordDelivery } from './delivery.mjs';

export const sha = value => createHash('sha256').update(value).digest('hex');
const count = xs => Array.isArray(xs) ? xs.length : 0;

export function migrateProject(raw, at) {
  const next = structuredClone(raw);
  const owner = raw.team?.ownerLogin || 'legacy';
  const by = {kind:'user',login:owner,name:raw.team?.owner || owner};
  const projection = {
    clarify: raw.clarify || {},
    framework: {modules:[],tech:[],interfaces:[],tasks:[],...raw.framework},
    architecture: {layers:[],folders:[],decisions:[],...raw.architecture},
    techConstraints: raw.techConstraints || '',
    scenarios: raw.scenarios || [],
    progress: {decisions:[],...raw.progress},
  };
  recordDelivery(projection, null, {at, by});
  next.schemaVersion = 2;
  next.rev = 1;
  next.policy = { mode:'auto', baselineApproval:'confirm', github:{autoCreateRepo:true}, sandbox:{maxCommandTimeoutMs:120000,maxOutputBytes:32768}, ...raw.policy };
  next.artifactVersions = projection.artifactVersions;
  next.baseline = projection.baseline || null;
  next.delivery = projection.delivery;
  if (next.baseline) next.project.step = 'progress';
  const scaffoldFixed = raw.scaffold?.status === 'pr_open' && (raw.reviews || []).some(r => Number(r.pr) > 0 && Number(r.pr) === Number(raw.scaffold.pr) && r.status === 'merged');
  if (scaffoldFixed) next.scaffold.status = 'merged';
  return { doc: next, scaffoldFixed };
}

export function projectCounts(doc) {
  return {
    qa:count(doc.clarify?.qa), modules:count(doc.framework?.modules), interfaces:count(doc.framework?.interfaces),
    tasks:count(doc.framework?.tasks), scenarios:count(doc.scenarios), draftScenarios:count(doc.scenarioDraft?.scenarios),
    reviews:count(doc.reviews), scaffold:Number(Boolean(doc.scaffold)), advice:Number(Boolean(doc.progress?.advice)),
  };
}

export function verifyProject(source, target, result, at) {
  const expected = migrateProject(source, at);
  return isDeepStrictEqual(projectCounts(source), projectCounts(target)) &&
    isDeepStrictEqual(target, expected.doc) && Boolean(target.baseline) === result.baseline;
}
