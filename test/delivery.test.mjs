import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, updateProject, readProject } from '../src/v2/store.mjs';
import { deliveryContext } from '../src/v2/delivery.mjs';

test('记录基线，确认态修改连续保存后仍待重确认，保留修改人', async () => {
  const project = await createProject({ idea:'支持团队协作与发布验收' });
  const id = project.project.id;
  const baseline = await updateProject(id, doc => {
    doc.clarify.summary = {goal:'团队协作'};
    doc.clarify.status = 'confirmed';
    doc.framework.modules = [{id:'M1',name:'任务'}];
    doc.framework.interfaces = [{id:'I1',module:'M1',name:'读取',path:'/tasks'}];
    doc.framework.status = 'confirmed';
    doc.architecture.layers = [{name:'接口层',responsibility:'读取任务'}];
    doc.architecture.status = 'confirmed';
  });
  assert.ok(baseline.delivery.baseline);
  await deliveryContext.run({actor:{login:'owner'}}, () => updateProject(id, doc => {doc.clarify.summary.goal = '开发协作';}));
  await updateProject(id, doc => {doc.workspace.message = '已同步';});
  const saved = await readProject(id);
  assert.equal(saved.delivery.baseline,null);
  assert.equal(saved.delivery.versions.requirements.confirmedRev,baseline.delivery.versions.requirements.rev);
  assert.equal(saved.delivery.audit.at(-1).actor,'owner');
  assert.deepEqual(saved.delivery.audit.at(-1).artifacts,['requirements']);
});
