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
export const designKeys = Object.freeze(Object.keys(stages));
const hasRequirements = value => Boolean(value && Object.values(value).some(v => Array.isArray(v) ? v.some(Boolean) : Boolean(v)));
const hash = value => createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex');

export function recordDelivery(next, previous, options = {}) {
  const prior = previous?.delivery;
  const versions = {};
  const changed = [];
  const at = options.at || new Date().toISOString();
  const actor = options.by?.login || deliveryContext.getStore()?.actor?.login || '系统或本地用户';
  for (const [key, projectValue] of Object.entries(ARTIFACTS)) {
    const digest = hash(projectValue(next));
    const old = prior?.versions?.[key];
    const differs = !previous || hash(projectValue(previous)) !== digest;
    const status = next[stages[key]]?.status;
    const has=value=>Array.isArray(value)?value.some(has):value&&typeof value==='object'?Object.values(value).some(has):Boolean(value);
    const rev = old ? old.rev + Number(differs) : Number(has(projectValue(next)));
    const previousStatus=previous?.[stages[key]]?.status;
    const selected=options.confirm?.includes(key);
    const confirmedRev=!rev||!Object.hasOwn(stages,key)?null:options.explicitOnly
      ? selected?rev:old?.confirmedRev??null
      : status==='confirmed'?selected||!old||previousStatus!=='confirmed'?rev:old.confirmedRev
      : status===previousStatus?old?.confirmedRev??null:null;
    versions[key] = { rev, confirmedRev, digest };
    if (differs || (old && old.confirmedRev !== confirmedRev)) changed.push(key);
  }
  const design = designKeys;
  if(options.explicitOnly){
    const confirmed=key=>versions[key].rev>0&&versions[key].rev===versions[key].confirmedRev;
    next.clarify.status=confirmed('requirements')?'confirmed':next.clarify.summary?'ready':'asking';
    next.framework.status=confirmed('framework')?'confirmed':next.framework.modules.length||next.framework.tech.length?'draft':'empty';
    next.architecture.status=confirmed('interfaces')&&confirmed('architecture')?'confirmed':
      next.architecture.layers.length||next.architecture.folders.length||next.architecture.decisions.length||next.framework.interfaces.length?'draft':'empty';
    next.project.step=next.clarify.status!=='confirmed'?'clarify':next.framework.status!=='confirmed'?'framework':
      next.architecture.status!=='confirmed'?'architecture':'progress';
  }
  const ready = Boolean(hasRequirements(next.clarify.summary) && (next.framework.modules.length || next.framework.tech.length || next.techConstraints) && next.framework.interfaces.length &&
    (next.architecture.layers.length || next.architecture.folders.length || next.architecture.decisions.length) &&
    design.every(key => versions[key].rev > 0 && versions[key].rev === versions[key].confirmedRev));
  const revs = Object.fromEntries(design.map(key => [key, versions[key].rev]));
  const baseline = ready ? (JSON.stringify(prior?.baseline?.revs) === JSON.stringify(revs) ? prior.baseline : { at, actor, revs }) : null;
  const by = options.by || {kind:'user',login:actor,name:actor};
  if(baseline && baseline !== prior?.baseline) next.baseline={at,by,approvalId:options.approvalId || null,revs};
  else if(previous?.baseline) next.baseline=previous.baseline;
  if (!previous?.artifactVersions || previous.artifactVersions.tasks) {
    next.artifactVersions=Object.fromEntries(Object.entries(versions).map(([key,v])=>{
      const last=previous?.artifactVersions?.[key];
      if(last&&!changed.includes(key)) return [key,last];
      return [key,key in stages ? {rev:v.rev,confirmedRev:v.confirmedRev,
        confirmedAt:v.confirmedRev?(last?.confirmedRev===v.confirmedRev?last.confirmedAt:at):null,
        confirmedBy:v.confirmedRev?(last?.confirmedRev===v.confirmedRev?last.confirmedBy:by):null} : {rev:v.rev,updatedAt:at,updatedBy:by}];
    }));
  }
  const audit = prior?.audit || [];
  const rev = (prior?.rev || 0) + Number(!prior || changed.length > 0);
  next.delivery = { rev, versions, baseline, stale: Boolean(next.baseline&&!baseline), audit: !prior || changed.length
    ? [...audit, { rev, at, actor, artifacts: changed }].slice(-100) : audit };
}
