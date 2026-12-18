import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

export const deliveryContext = new AsyncLocalStorage();
export const ARTIFACTS = {
  requirements: d => d.clarify.summary,
  framework: d => [d.framework.modules, d.framework.tech, d.techConstraints],
  interfaces: d => d.framework.interfaces,
  architecture: d => [d.architecture.layers, d.architecture.folders, d.architecture.decisions],
  tasks: d => d.framework.tasks,
  scenarios: d => d.scenarios,
  decisions: d => d.progress.decisions,
};
const stages = { requirements: 'clarify', framework: 'framework', interfaces: 'architecture', architecture: 'architecture' };
const hash = value => createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex');

export function recordDelivery(next, previous) {
  const prior = previous?.delivery;
  const versions = {};
  const changed = [];
  const at = new Date().toISOString();
  const actor = deliveryContext.getStore()?.actor?.login || '系统或本地用户';
  for (const [key, projectValue] of Object.entries(ARTIFACTS)) {
    const digest = hash(projectValue(next));
    const old = prior?.versions?.[key];
    const differs = !previous || hash(projectValue(previous)) !== digest;
    const status = next[stages[key]]?.status;
    const rev = old ? old.rev + Number(differs) : 1;
    const confirmedRev = status === 'confirmed' ? (old && previous?.[stages[key]]?.status === 'confirmed' ? old.confirmedRev : rev) : null;
    versions[key] = { rev, confirmedRev, digest };
    if (differs || (old && old.confirmedRev !== confirmedRev)) changed.push(key);
  }
  const design = Object.keys(stages);
  const ready = Boolean(next.clarify.summary?.goal && next.framework.modules.length && next.framework.interfaces.length &&
    (next.architecture.layers.length || next.architecture.folders.length || next.architecture.decisions.length) &&
    design.every(key => versions[key].rev === versions[key].confirmedRev));
  const revs = Object.fromEntries(design.map(key => [key, versions[key].rev]));
  const baseline = ready ? (JSON.stringify(prior?.baseline?.revs) === JSON.stringify(revs) ? prior.baseline : { at, actor, revs }) : null;
  const audit = prior?.audit || [];
  const rev = (prior?.rev || 0) + Number(!prior || changed.length > 0);
  next.delivery = { rev, versions, baseline, audit: !prior || changed.length
    ? [...audit, { rev, at, actor, artifacts: changed }].slice(-100) : audit };
}
