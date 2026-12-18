import {esc} from './lib.js';

const designLabels={requirements:'需求',framework:'功能设计',interfaces:'接口',architecture:'架构',scenarios:'用户场景',tasks:'工作项',decisions:'决策记录'};
export const designNames=keys=>(keys||[]).map(key=>designLabels[key]).filter(Boolean).join('、');
export const reviewWarnings={
  draft:'设计基线已过期。请在智能体工作台确认后重新审核。',
  design:'设计基线已更新。请按当前基线重新审核。',
  scope:'设计或关联工作项的审核范围已变化。请重新审核。',
  unrecorded:'旧审核缺少可核对的范围记录。请重新审核。',
};
export const needsBaselineReview=(data,task)=>task.pull?.state==='open'&&data.taskBaselines?.[task.id]?.state==='stale';

export function baselineNotice(data){
  if(!data.delivery?.stale)return '';
  const changes=designNames(data.baselineChanges);
  const count=(data.framework?.tasks||[]).filter(task=>needsBaselineReview(data,task)).length;
  return '<section class="baseline-notice" aria-label="开发基线过期"><strong>开发基线待重新确认</strong>'+
    '<p>'+(changes?esc(changes)+'有更新或已重新打开编辑。':'已确认的设计需要复核。')+'请重新确认基线，再继续开发和审核。</p>'+
    (data.access?.role==='owner'&&!data.project.archived?'<button type="button" class="btn" data-reconfirm-baseline>请智能体核对并确认基线</button>':'')+
    (count?'<button type="button" class="btn btn--text" data-affected-work>查看 '+count+' 项待核对交付</button>':'')+'</section>';
}
