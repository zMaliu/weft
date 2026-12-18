import {api,esc} from './lib.js';
import {checkRecordHTML,checkStatus} from './checks.js';
import {designNames} from './delivery-review.js';
import {openChangeHistory} from './change-history.js';

const base='/api/v2/agent';
const live=['running','cancelling','waiting_user','waiting_approval','paused_budget','interrupted'];
const labels={running:'执行中',cancelling:'停止中',waiting_user:'等你回答',waiting_approval:'待负责人批准',paused_budget:'预算暂停',interrupted:'服务重启后可继续',completed:'已完成',failed:'运行失败',cancelled:'已停止'};
const tools={update_requirements:'更新需求',update_framework:'更新功能设计',update_interfaces:'更新接口',update_architecture:'更新架构',update_tasks:'调整任务',implement_task:'实现任务',review_pr:'独立审核',run_checks:'运行检查',request_baseline:'确认基线',merge_pr:'合并 PR',delete_repo:'删除 GitHub 仓库',delete_project:'删除 Weft 项目',close_pr:'关闭 PR',scaffold_project:'生成框架'};
Object.assign(tools,{request_approval:'请求确认',apply_design_change:'同步修改相关产物',get_delivery_plan:'读取交付计划',update_delivery_plan:'更新交付计划'});
const amount=value=>Number(value||0).toLocaleString();
const labelOf=name=>tools[name]||name;
const baselineLabel={requirements:'确认需求',framework:'确认功能设计',interfaces:'确认接口',architecture:'确认架构'};
const typedDelete=approval=>['delete_project','delete_repo'].includes(approval?.kind);
const targetOf=approval=>approval?.details?.fullName||approval?.details?.name||'';
const canManageRun=(run,access)=>access.role==='owner'||Boolean(run?.actor&&(
  run.actor.id!=null||access.id!=null?run.actor.id!=null&&run.actor.id===access.id:
    run.actor.login?.toLowerCase()===(access.login||'本地用户').toLowerCase()
));
function evidenceHTML(event,data,projectView){
  const result=event.data;
  if(!result.ok)return '';
  const {review,pull,preview,merged,beforeRev,changeRev,baselineState}=result.data||{};
  const target=pull||preview||review||merged;
  const number=pull?.number||target?.pr;
  const labels=(result.artifacts||[]).flatMap(({name,rev})=>designNames([name])?[{name,rev}]:[]);
  const labelsHTML=labels.map(({name,rev})=>'<li>'+esc(designNames([name]))+' · v'+Number(rev)+'</li>').join('');
  if(labels.length)return '<article class="agent-evidence"><strong>'+esc(result.summary)+'</strong><ul>'+labelsHTML+'</ul>'+
    (baselineState?.stale?'<p>这次设计变更需要重新确认基线，已有交付记录会保留。</p>':'')+
    (projectView&&Number.isSafeInteger(beforeRev)&&Number.isSafeInteger(changeRev)&&beforeRev<changeRev?
      '<button type="button" class="btn" data-agent-compare="'+Number(event.seq)+'">比较修改前后</button>':'')+'</article>';
  if(!target)return '';
  const pin=target.commit&&/^[a-f0-9]{40}$/.test(target.commit);
  return '<article class="agent-evidence"><strong>'+esc(result.summary)+'</strong>'+
    '<p>'+(number?'PR #'+Number(number):esc(preview?.branch||''))+(target.commit?' · <code>'+esc(target.commit.slice(0,12))+'</code>':'')+'</p>'+
    (pull?'<p>'+esc(pull.branch)+(pull.base?' → '+esc(pull.base):'')+'</p>'+
      '<p>'+(pull.check?'隔离检查'+esc(checkStatus(pull.check)):'检查尚未记录')+
      (Number.isInteger(pull.check?.exitCode)?' · 退出码 '+pull.check.exitCode:'')+'</p>':
      review?'<p>'+(review.verdict==='pass'?'AI 审核通过':'AI 建议返修')+(review.summary?' · '+esc(review.summary):'')+'</p>':
        merged?'<p>已合并到 '+esc(merged.base)+'</p>':'')+
    (projectView&&pull?.taskId?'<button type="button" class="btn" data-evidence-task="'+esc(pull.taskId)+'">查看工作项</button>':'')+
    (projectView&&(pull||review||merged)&&data.project.step==='progress'?'<button type="button" class="btn" data-evidence-review="'+Number(number)+'">打开代码审核</button>':'')+
    (projectView&&data.workspace?.enabled&&preview?'<button type="button" class="btn" data-evidence-preview="'+Number(event.seq)+'">打开 Web 运行</button>':'')+
    (projectView&&data.workspace?.enabled&&pull&&pin?'<button type="button" class="btn" data-evidence-preview="'+Number(event.seq)+'">在 Web 运行中选中此提交</button>':'')+
    '</article>';
}

function mergeApprovalHTML(guard,data){
  const {pr,head,base,branch,baseBranch,title,verdict,reviewSummary,findingsCount,partial,checks,githubChecks,githubCheckCount,preview}=guard;
  const githubStatus=item=>item.status!=='completed'?'待完成':
    ({success:'通过',neutral:'中性',skipped:'已跳过',failure:'未通过',cancelled:'已取消',timed_out:'超时'})[item.conclusion]||'未通过';
  const owner=data.access.role==='owner';
  return '<section class="merge-approval-evidence" aria-label="合并依据"><h3>PR #'+Number(pr)+(title?' · '+esc(title):'')+'</h3>'+
    '<p>'+esc(branch)+' → '+esc(baseBranch)+'</p><p>源提交 <code>'+esc(head?.slice(0,12))+'</code>'+
    ' · 目标提交 <code>'+esc(base?.slice(0,12))+'</code></p>'+
    (verdict?'<p><strong>'+(verdict==='pass'?'AI 审核通过':'AI 建议返修')+'</strong> · '+Number(findingsCount||0)+' 条发现'+
      (partial?' · 仅覆盖部分变更':'')+(reviewSummary?' · '+esc(reviewSummary):'')+'</p>':'')+
    (checks?.length?'<details><summary>Weft 隔离检查 · '+checks.length+'</summary>'+
      checks.map(check=>checkRecordHTML(check,data.project.id,owner)).join('')+'</details>':'<p>当前提交没有 Weft 隔离检查。</p>')+
    (githubChecks?.length?'<details><summary>GitHub 检查 · '+Number(githubCheckCount||githubChecks.length)+'</summary><ul>'+
      githubChecks.map(item=>'<li>'+esc(item.name)+' · '+githubStatus(item)+'</li>').join('')+'</ul></details>':'')+
    (preview?'<p>'+(preview.current?'此 PR 提交正在预览':preview.running?'预览正在运行其他版本':'此提交未启动预览')+'</p>':'')+
    '<div>'+(data.project.step==='progress'?'<button type="button" class="btn" data-evidence-review="'+Number(pr)+'">查看审核与代码</button>':'')+
    (data.workspace?.enabled?'<button type="button" class="btn" data-approval-preview>在 Web 运行中选中此提交</button>':'')+
    '</div></section>';
}

function baselineApprovalHTML({details,summary}){
  if(!details?.artifacts?.length)return '';
  return (summary?'<p>'+esc(summary)+'</p>':'')+
    '<ul>'+details.artifacts.map(({name,rev})=>'<li><strong>'+esc(designNames([name]))+' · v'+Number(rev)+'</strong> '+
    esc(details.changes?.find(row=>row.artifact===name)?.summary||'')+'</li>').join('')+'</ul>'+
    '<p>当前 '+Number(details.tasksCount||0)+' 个工作项</p>'+
    (details.risks?.length?'<ul>'+details.risks.map(risk=>'<li>'+esc(risk)+'</li>').join('')+'</ul>':'')+
    (details.nextSteps?'<p>'+esc(details.nextSteps)+'</p>':'')+
    (Number.isSafeInteger(details.rev)?'<button type="button" class="btn" data-baseline-snapshot>查看待确认产物</button>':'');
}
function timelineEvent(e){
  if(e.type==='question.asked'){
    return '<article><strong>Weft 提问</strong>'+ (e.data.questions||[]).map(q=>'<p>'+esc(q.question)+'</p>').join('')+'</article>';
  }
  if(e.type==='question.answered'&&e.data.via!=='message'){
    const answers=(e.data.answers||[]).flatMap(a=>[...(a.selected||[]),a.custom].filter(Boolean));
    return '<article><strong>'+esc(e.actor.login||'用户')+'</strong><p>'+esc(answers.join(' · ')||(e.data.status==='skipped'?'已跳过问题':'已提交回答'))+'</p></article>';
  }
  if(e.type==='approval.decided'){
    return '<article><strong>'+esc(e.actor.login||'负责人')+'</strong><p>'+esc(e.data.status==='approved'?'已批准操作':'已拒绝操作')+'</p>'+
      (e.data.note?'<p>'+esc(e.data.note)+'</p>':'')+'</article>';
  }
  return '';
}

export function usageHTML(usage,label) {
  if(!usage)return '';
  const {day,limit,today,days}=usage;
  const scope=esc(label);
  const remaining=Math.max(0,Number(limit)-Number(today.totalTokens));
  const labels={conversation:'会话',code:'代码生成',review:'独立审核',generation:'其他生成',previous:'旧版累计'};
  const sources=Object.entries(labels).filter(([key])=>Object.hasOwn(today.sources||{},key));
  return '<details class="model-usage"><summary>'+scope+'今日 '+amount(today.totalTokens)+' / '+amount(limit)+' Token</summary>'+
    '<p>'+esc(day)+' UTC · 剩余 '+amount(remaining)+' · '+amount(today.calls)+' 次调用</p>'+
    '<p>输入 '+amount(today.promptTokens)+' · 输出 '+amount(today.completionTokens)+
    (today.unreportedCalls?' · '+amount(today.unreportedCalls)+' 次未收到用量':'')+'</p>'+
    (sources.length?'<ul aria-label="今日用量明细">'+sources.map(([key,name])=>'<li>'+name+' · '+amount(today.sources[key].totalTokens)+' Token</li>').join('')+'</ul>':'')+
    (days.length>1?'<ul aria-label="历史用量">'+days.slice(0,7).map(row=>'<li>'+esc(row.day)+' · '+amount(row.totalTokens)+' Token</li>').join('')+'</ul>':'')+'</details>';
}

export function agentHTML(state,data){
  const a=state.snapshot||{};
  const run=a.run;
  const canAct=canManageRun(run,data.access);
  const approval=a.pending?.approvals?.[0], question=a.pending?.questions?.[0];
  const decisions=(a.events||[]).filter(e=>e.type==='approval.decided'&&e.data.status==='approved'&&e.runId===run?.id).map(e=>e.data.id);
  const mergedReview=['interrupted','failed','cancelled'].includes(run?.status)&&
    data.reviews?.find(r=>r.status==='merged'&&decisions.includes(r.human?.approvalId)&&r.mergeCommit);
  const items=(a.events||[]).map(e=>{
    if(['user.message','assistant.message'].includes(e.type)){
      return '<article class="'+(e.type==='user.message'?'agent-user':'agent-answer')+'"><strong>'+
        (e.type==='user.message'?esc(e.actor.login||'用户'):'Weft')+'</strong><p>'+esc(e.data.text||e.data.summary)+'</p></article>';
    }
    if(e.type==='system.notice')return '<div class="agent-tool">'+esc(e.data.message||e.data.summary)+'</div>';
    if(e.type==='tool.result'&&e.data.data?.check){
      const check=(a.checks||[]).find(c=>c.id===e.data.checkId)||e.data.data.check;
      return checkRecordHTML(check,data.project.id,data.access.role==='owner');
    }
    if(e.type==='tool.result')return evidenceHTML(e,data,!state.ideaId)||
      '<div class="agent-tool">'+(e.data.ok?'✓ ':'! ')+esc(tools[e.data.name]||e.data.name)+' · '+esc(e.data.summary)+'</div>';
    if(e.type==='question.asked'&&question&&e.data.questionId===question.id)return '';
    return timelineEvent(e);
  }).join('');
  const busy=live.includes(run?.status);
  const readonly=Boolean(data.project.archived||a.thread?.archived);
  const canReply=!!question&&canAct;
  const preview=run?.status==='running'&&state.preview?.runId===run.id?state.preview.text:'';
  const deleting=typedDelete(approval),target=targetOf(approval),guard=approval?.details?.guard;
  const baseline=approval?.kind==='baseline'?approval.details?.artifacts:null;
  const approveLabel=deleting?'确认删除':baseline?.length===1?baselineLabel[baseline[0].name]||'确认所列版本':
    baseline?.length?'确认所列版本':approval?.kind==='merge'?'通过并合并':'批准';
  return '<section class="desk-chat agent-chat"><header><div><span class="eyebrow">'+(state.ideaId?'想法验证':'项目执行台')+'</span><h2>Weft 智能体</h2></div><small>'+
    esc(mergedReview?'已补登记合并':run?.status==='interrupted'&&run.fixedTool?'合并审批已中断':labels[run?.status]||'准备就绪')+'</small></header>'+
    '<div class="agent-controls">'+(state.older?'<button class="btn btn--text" data-agent-older>加载更早消息</button>':'')+
    (run?.usage?'<span>本次运行 '+amount(run.usage.totalTokens)+' Token</span>':'')+
    usageHTML(a.modelUsage,state.ideaId?'想法':'项目')+
    (data.access.role==='owner'&&!state.ideaId?'<label>执行策略 <select data-agent-policy><option value="auto" '+(a.policy?.mode!=='stepwise'?'selected':'')+'>自动推进</option><option value="stepwise" '+(a.policy?.mode==='stepwise'?'selected':'')+'>逐步审批</option></select></label>':'')+'</div>'+
    '<div class="desk-feed" aria-live="polite">'+(items||(state.ideaId?
      '<h3>这个想法值得做吗？</h3><p>可以一起核对目标用户、风险、范围和成功标准。</p><button data-agent-prompt>帮我验证这个想法，先问清关键问题</button>':
      '<h3>下一步想推进什么？</h3><p>可以请我梳理需求、同步修改接口和任务，或为选定任务准备 PR。</p><button data-agent-prompt>先核对项目现状，给出下一步计划</button>'))+
    (run?.plan?.length?'<article><strong>执行计划</strong><ol>'+run.plan.map(p=>'<li>'+esc(p.title)+' · '+esc(({done:'完成',in_progress:'进行中',pending:'待处理',blocked:'阻塞',skipped:'跳过'})[p.status])+'</li>').join('')+'</ol></article>':'')+
    (mergedReview?'<article class="agent-evidence"><strong>合并结果已从 GitHub 同步</strong><p>PR #'+Number(mergedReview.pr)+
      ' · <code>'+esc(mergedReview.mergeCommit.slice(0,12))+'</code></p>'+
      (data.project.step==='progress'?'<button type="button" class="btn" data-evidence-review="'+Number(mergedReview.pr)+'">查看合并记录</button>':'')+'</article>':
      (run?.error?'<p role="alert">'+esc(run.error.message)+'</p>':'')+
      (run?.status==='interrupted'&&run.fixedTool?'<p role="alert">请先在代码审核同步合并结果，核对后可以结束这次运行。</p>':''))+
    '<article data-agent-preview aria-live="off" aria-hidden="true" '+(!preview?'hidden':'')+'><strong>Weft · 正在回复</strong><p>'+esc(preview)+'</p></article>'+
    '<p data-agent-progress role="status">'+(run?.status==='running'?'正在处理…':'')+'</p>'+
    (approval?'<article class="agent-pending" data-approval-card tabindex="-1"><strong>负责人审批</strong><p>'+esc(approval.details?.tool==='request_approval'?approval.title:labelOf(approval.details?.tool)||approval.title)+'</p>'+
    (run?.actor?.login?'<p>发起人 '+esc(run.actor.login)+'</p>':'')+
    (approval.details?.tool==='request_approval'?'<p>'+esc(approval.summary||'')+'</p><p>批准会把决定交还智能体，后续操作仍按发起人的权限执行。</p>':
      approval.kind==='merge'?'<p>批准后，Weft 会复核当前提交和检查状态，再向 GitHub 请求合并。</p>':
        '<p>批准仅适用于这项操作。后续操作仍按发起人的权限执行。</p>')+
    (guard?.pr?mergeApprovalHTML(guard,data):'')+
    (guard?.needsNote?'<p class="review-hint">'+esc(guard.reasons?.join('。')||'需要说明批准理由')+'。</p>':'')+
    (approval.kind==='baseline'&&approval.details?.artifacts?.length?baselineApprovalHTML(approval):deleting?'<p><strong>'+esc(target||'删除目标已失效，请拒绝后重新发起')+'</strong></p>'+
      (approval.details?.effects?.length?'<ul>'+approval.details.effects.map(effect=>'<li>'+esc(effect)+'</li>').join('')+'</ul>':'')+
      '<p>删除无法在 Weft 撤销。</p>':guard?.pr?'':'<details><summary>审批参数</summary><pre>'+esc(approval.details?.args||'')+'</pre></details>')+
    (data.access.role==='owner'?'<form data-agent-approval>'+
      (deleting?'<label>输入完整名称以确认删除<input name="note" autocomplete="off" spellcheck="false" maxlength="2000"></label>':
        '<textarea name="note" maxlength="2000" aria-label="审批理由" placeholder="审批理由"></textarea>')+
      '<div><button class="btn '+(deleting?'btn--danger':'btn--primary')+'" value="approved" '+(deleting||guard?.needsNote?'disabled':'')+'>'+
      approveLabel+'</button> <button type="submit" class="btn" value="rejected">'+(deleting?'取消':'拒绝')+'</button></div></form>':
      '<p>等待负责人确认。</p>')+'</article>':'')+
    (question?'<article class="agent-pending"><strong>'+(canAct?'等你回答':'等待发起人或负责人回答')+'</strong>'+
    (data.access.role==='owner'&&run?.actor?.login&&data.access.login&&run.actor.login.toLowerCase()!==data.access.login.toLowerCase()?
      '<p>你可以代答。智能体会继续按 '+esc(run.actor.login)+' 的项目权限执行。</p>':'')+(canAct?'<form data-agent-answers>'+question.questions.map(q=>'<fieldset><legend>'+esc(q.question)+'</legend>'+
      q.options.map(o=>'<label><input type="'+(q.multiSelect?'checkbox':'radio')+'" name="'+esc(q.id)+'" value="'+esc(o.label)+'"> '+esc(o.label)+(o.description?' · '+esc(o.description):'')+'</label>').join('')+
      (q.allowCustom?'<input name="'+esc(q.id)+'-custom" maxlength="2000" placeholder="补充回答">':'')+'</fieldset>').join('')+
      '<div><button class="btn btn--primary" value="answer">提交答案</button> '+(question.allowSkip?'<button class="btn" value="skip">跳过</button>':'')+'</div></form>':
      question.questions.map(q=>'<p>'+esc(q.question)+'</p>').join(''))+'</article>':'')+'</div>'+
    '<form data-agent-send><textarea name="message" maxlength="20000" rows="3" aria-label="项目消息" placeholder="'+(canReply?'直接在这里回答，继续当前运行。':'描述你要做的事，或让智能体同步改动相关产物。')+'">'+esc(state.draft||'')+'</textarea>'+
    '<footer><label class="agent-mode">本次 <select name="action" '+(canReply?'disabled':'')+'><option value="execute">执行</option><option value="discuss" '+(state.discuss?'selected':'')+'>只讨论</option></select></label><small data-agent-count>'+String((state.draft||'').length)+'/20000</small>'+
    (busy&&canAct?(['paused_budget','interrupted'].includes(run.status)&&!run.fixedTool?'<button type="button" class="btn" data-agent-run="continue">继续</button>':'')+
      '<button type="button" class="btn" data-agent-run="cancel">'+(run.status==='interrupted'?'结束这次运行':'停止')+'</button>':'')+
    '<button class="btn btn--primary" '+(busy&&!canReply||state.sending||readonly||!a.thread?'disabled':'')+'>'+(canReply?'发送回答':'发送')+'</button></footer></form></section>';
}

export function paintAgentProgress(root,state,frame){
  const card=root.querySelector('[data-agent-preview]');
  const line=root.querySelector('[data-agent-progress]');
  if(!card||!line)return;
  const feed=card.parentElement;
  const follow=feed.scrollHeight-feed.scrollTop-feed.clientHeight<36;
  card.querySelector('p').textContent=state.preview?.text||'';
  card.hidden=!state.preview?.text;
  const message=frame?.step?'正在处理 · 第 '+frame.step+' 步':card.hidden?'正在处理…':'正在回复…';
  if(line.textContent!==message)line.textContent=message;
  if(follow)feed.scrollTop=feed.scrollHeight;
}

export function agentView(root){
  const feed=root.querySelector('.agent-chat .desk-feed');
  const usage=root.querySelector('.agent-chat .model-usage');
  return {scrolled:feed&&feed.scrollHeight-feed.scrollTop-feed.clientHeight>=36,top:feed?.scrollTop||0,usageOpen:usage?.open||false};
}

export function bindAgent(root,state,data,actions){
  const thread=base+'/threads/'+(state.snapshot?.thread?.id||'t_'+data.project.id.slice(2));
  const send=(path,body)=>api(base+path,{method:'POST',body,signal:actions.signal});
  const action=async(fn)=>{
    if(state.sending)return;
    state.sending=true;
    try{await fn();}catch(e){actions.error(e.message);}
    finally{state.sending=false;await actions.refresh().catch(e=>actions.error(e.message));}
  };
  const run=state.snapshot?.run,pending=state.snapshot?.pending;
  const form=root.querySelector('[data-agent-send]');
  form.elements.action.onchange=()=>{state.discuss=form.elements.action.value==='discuss';};
  form.message.oninput=()=>{state.draft=form.message.value;root.querySelector('[data-agent-count]').textContent=state.draft.length+'/20000';};
  form.message.onkeydown=e=>{if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)){e.preventDefault();form.requestSubmit();}};
  form.onsubmit=e=>{
    e.preventDefault();
    const message=form.message.value;
    const question=pending?.questions?.[0];
    const canReply=question&&canManageRun(run,data.access);
    if(!message.trim()||(live.includes(run?.status)&&!canReply))return;
    action(async()=>{await api(thread+'/turns',{method:'POST',body:{message,discuss:state.discuss===true,idempotencyKey:crypto.randomUUID(),questionId:canReply?question.id:undefined},signal:actions.signal});if(state.draft===message)state.draft='';});
  };
  const prefill=message=>{
    if(live.includes(run?.status)||state.sending||data.project.archived||state.snapshot?.thread?.archived){
      actions.notify?.('当前会话还有事项待处理。完成后可回到这里确认基线。');
      return;
    }
    if(!form.message.value.trim()){
      form.message.value=message;
      form.message.oninput();
    }else if(form.message.value!==message){
      actions.notify?.('已保留输入框里的草稿。发送或清空后可载入提示。');
    }
    form.message.focus();
  };
  root.querySelector('[data-agent-prompt]')?.addEventListener('click',e=>prefill(e.currentTarget.textContent));
  root.querySelector('[data-reconfirm-baseline]')?.addEventListener('click',()=>prefill(
    '请核对当前需求、功能设计、接口和架构，说明与原开发基线的差异，以及受影响的工作项和 PR。提交当前版本的基线确认请求，遇到不明确的变动请先问我。请保留已有 PR 的原始基线记录。'
  ));
  root.querySelector('[data-agent-older]')?.addEventListener('click',()=>{state.tail=Math.min(500,(state.tail||100)+100);action(async()=>{});});
  root.querySelector('[data-agent-policy]')?.addEventListener('change',e=>action(()=>api('/api/v2/project/policy',{method:'PATCH',body:{project:data.project.id,mode:e.target.value}})));
  root.querySelectorAll('[data-agent-run]').forEach(b=>b.onclick=()=>action(()=>send('/runs/'+run.id+'/'+b.dataset.agentRun,{})));
  root.querySelectorAll('[data-agent-compare]').forEach(button=>button.onclick=()=>{
    const event=state.snapshot?.events?.find(e=>e.seq===Number(button.dataset.agentCompare));
    const meta=event?.data?.data;
    if(!meta)return;
    openChangeHistory({project:data.project.id,rev:meta.changeRev,beforeRev:meta.beforeRev,
      names:event.data.artifacts.map(row=>row.name),signal:actions.signal});
  });
  root.querySelectorAll('[data-evidence-task]').forEach(button=>button.onclick=()=>actions.openTask?.(button.dataset.evidenceTask));
  root.querySelectorAll('[data-evidence-review]').forEach(button=>button.onclick=()=>actions.openReview?.(Number(button.dataset.evidenceReview)));
  root.querySelectorAll('[data-evidence-preview]').forEach(button=>button.onclick=()=>{
    const evidence=state.snapshot?.events?.find(e=>e.seq===Number(button.dataset.evidencePreview))?.data?.data;
    if(evidence?.preview||evidence?.pull)actions.openPreview?.(evidence.preview||{...evidence.pull,pr:evidence.pull.number});
  });
  root.querySelector('[data-approval-preview]')?.addEventListener('click',()=>{
    const guard=pending.approvals[0].details.guard;
    actions.openPreview?.({pr:guard.pr,commit:guard.head,branch:guard.branch});
  });
  root.querySelector('[data-baseline-snapshot]')?.addEventListener('click',()=>{
    const {rev,artifacts}=pending.approvals[0].details;
    openChangeHistory({project:data.project.id,rev,names:artifacts.map(row=>row.name),signal:actions.signal});
  });
  const approvalForm=root.querySelector('[data-agent-approval]');
  if(approvalForm){
    const approval=pending.approvals[0],deleting=typedDelete(approval),target=targetOf(approval);
    const confirm=approvalForm.querySelector('[value="approved"]');
    const note=approvalForm.elements.note;
    const valid=()=>deleting?Boolean(target&&note.value===target):!approval.details?.guard?.needsNote||Boolean(note.value.trim());
    note.addEventListener('input',()=>{confirm.disabled=state.sending||!valid();});
    approvalForm.addEventListener('submit',e=>{
      e.preventDefault();
      const decision=e.submitter?.value;
      if(!decision||(decision==='approved'&&!valid())||state.sending)return;
      for(const button of approvalForm.querySelectorAll('button'))button.disabled=true;
      note.readOnly=true;
      const value=deleting&&decision==='rejected'?'':note.value;
      const key=JSON.stringify([approval.id,decision,value]);
      if(state.approvalAttempt?.key!==key)state.approvalAttempt={key,id:crypto.randomUUID()};
      action(()=>send('/approvals/'+approval.id,{decision,note:value,idempotencyKey:state.approvalAttempt.id})).finally(()=>{
        if(approvalForm.isConnected){confirm.disabled=!valid();approvalForm.querySelector('[value="rejected"]').disabled=false;note.readOnly=false;}
      });
    });
  }
  root.querySelector('[data-agent-answers]')?.addEventListener('submit',e=>{
    e.preventDefault();const q=pending.questions[0],f=new FormData(e.target);
    action(()=>send('/questions/'+q.id+'/answers',{skip:e.submitter?.value==='skip',answers:q.questions.map(item=>({id:item.id,selected:f.getAll(item.id),custom:f.get(item.id+'-custom')||''}))}));
  });
  const feed=root.querySelector('.desk-feed');
  feed.scrollTop=actions.view?.scrolled?actions.view.top:feed.scrollHeight;
  const usage=root.querySelector('.model-usage');
  if(usage&&actions.view?.usageOpen)usage.open=true;
}

export function connectAgent(id,state,{signal,change,progress,error}){
  const controller=new AbortController();
  const lifetime=controller.signal;
  const path=()=>base+'/threads/'+(state.snapshot?.thread?.id||'t_'+id.slice(2));
  const scope=(state.ideaId?'&idea=':'&project=')+encodeURIComponent(id);
  let source,timer,pollTimer,stopped=false,polling=false,latest=0,chain=Promise.resolve();
  let failures=0;
  const resetPreview=()=>{state.preview=null;};
  const read=()=>{chain=chain.catch(()=>{}).then(async()=>{
    if(stopped)return;
    const snapshot=await api(path()+'?eventsTail='+(state.tail||100)+scope,{signal:lifetime,timeout:11000,retryRead:true});
    if(stopped)return;
    state.snapshot=snapshot;
    if(snapshot.run?.status!=='running'||snapshot.run.id!==state.preview?.runId)resetPreview();
    state.older=(state.snapshot.eventsFromSeq||0)>1&&(state.tail||100)<500;
    latest=state.snapshot.lastSeq;
    change();
  });return chain;};
  const refresh=()=>{if(!timer)timer=setTimeout(()=>{timer=null;read().catch(e=>{if(!stopped)error(e.message);});},150);};
  const usePolling=()=>{
    if(polling||stopped)return;
    polling=true;
    const tick=async()=>{
      try{
        if(!state.snapshot)await read();
        const r=await api(path()+'/events?format=json&wait=1&after='+latest,{signal:lifetime,timeout:30000});
        if(r.lastSeq!==latest||r.resync)await read();
        failures=0;
      }catch(e){if(!stopped&&++failures===3)error('智能体连接暂时中断，正在重连。');}
      if(!stopped)pollTimer=setTimeout(tick,Math.min(15000,1000*2**Math.min(failures,4)));
    };
    pollTimer=setTimeout(tick,1000);
  };
  const boot=async()=>{
    await read();
    if(stopped)return;
    if(!globalThis.EventSource){usePolling();return;}
    openStream();
  };
  const openStream=()=>{
    if(stopped)return;
    source=new EventSource(path()+'/events?format=sse&after='+latest);
    for(const type of ['thread.updated','user.message','assistant.message','run.started','run.interrupted','run.ended','run.resumed','run.paused','tool.result','plan.updated','question.asked','question.answered','approval.requested','approval.decided','artifact.updated','baseline.updated','policy.updated','board.updated','system.notice']){
      source.addEventListener(type,()=>{
        if(['assistant.message','run.started','run.interrupted','run.ended','run.paused','question.asked','approval.requested'].includes(type))resetPreview();
        refresh();
      });
    }
    source.addEventListener('run.progress',e=>{try{resetPreview();progress(JSON.parse(e.data));}catch{/* invalid frame */}});
    source.addEventListener('assistant.delta',e=>{
      try{
        const {runId,text}=JSON.parse(e.data);
        if(!runId||typeof text!=='string')return;
        if(state.preview?.runId!==runId)state.preview={runId,text:''};
        state.preview.text=(state.preview.text+text).slice(0,12000);
        progress();
      }catch{/* invalid frame */}
    });
    source.addEventListener('resync',()=>{
      resetPreview();source.onerror=null;source.close();
      read().then(openStream).catch(()=>usePolling());
    });
    source.onerror=()=>{resetPreview();source.close();refresh();usePolling();};
  };
  const close=()=>{
    if(stopped)return;
    stopped=true;resetPreview();controller.abort();source?.close();clearTimeout(timer);clearTimeout(pollTimer);
    signal?.removeEventListener('abort',close);
  };
  if(signal?.aborted){close();return {refresh:read,close};}
  signal?.addEventListener('abort',close,{once:true});
  boot().catch(e=>{if(!stopped){error(e.message);usePolling();}});
  return {refresh:read,close};
}
