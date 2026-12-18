import { esc } from './lib.js';

import { LIFECYCLE } from './lifecycle.js';
import {baselineNotice,needsBaselineReview} from './delivery-review.js';
import {scaffoldDelivery} from './scaffold.js';

const STAGE_META = Object.entries(LIFECYCLE);

function stageState(data, key) {
  const stage = data[key];
  if (key === 'clarify') return stage?.status === 'confirmed' ? '已确认' : stage?.summary ? '待确认' : '进行中';
  if (key === 'framework' || key === 'architecture') return stage?.status === 'confirmed' ? '已确认' : stage?.status === 'draft' ? '待确认' : '待开始';
  return data.stats?.tasks ? '执行中' : '待规划';
}

function taskChart(tasks) {
  const rows = [
    ['todo', '待开始', '#a9a28f'], ['doing', '进行中', '#438c77'],
    ['blocked', '阻塞', '#c56f54'], ['done', '已完成', '#9aa96b'],
  ].map(([key, label, color]) => ({ key, label, color, count: tasks.filter((task) => task.status === key).length }));
  const max = Math.max(1, ...rows.map((row) => row.count));
  const bars = rows.map((row, index) => {
    const y = index * 34 + 8;
    const width = Math.max(row.count ? 6 : 0, Math.round(row.count / max * 230));
    return '<text x="0" y="' + (y + 13) + '" class="chart-label">' + row.label + '</text>' +
      '<rect x="72" y="' + y + '" width="230" height="16" rx="8" class="chart-track" />' +
      '<rect x="72" y="' + y + '" width="' + width + '" height="16" rx="8" fill="' + row.color + '" />' +
      '<text x="314" y="' + (y + 13) + '" class="chart-value">' + row.count + '</text>';
  }).join('');
  return '<svg class="overview-chart" viewBox="0 0 336 152" role="img" aria-label="任务状态分布">' + bars + '</svg>';
}

function assignmentChart(tasks, members) {
  const labels = new Map((members || []).map((member) => [member.login || member.name, member.name || member.login]));
  const counts = new Map();
  for (const task of tasks) {
    const key = String(task.assignee || '未分配').trim() || '未分配';
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const items = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (!items.length) return '<p class="overview-empty">任务规划后会显示成员分工。</p>';
  const max = Math.max(1, ...items.map((item) => item[1]));
  return '<div class="assignment-chart">' + items.map(([key, count]) =>
    '<div class="assignment-row"><span title="' + esc(labels.get(key) || key) + '">' + esc(labels.get(key) || key) + '</span>' +
    '<span class="assignment-track"><i style="width:' + Math.round(count / max * 100) + '%"></i></span><b>' + count + '</b></div>'
  ).join('') + '</div>';
}

export function overviewHTML(data, agentState = {}, agentMarkup = '') {
  const project = data.project || {};
  const summary = data.clarify?.summary || {};
  const modules = data.framework?.modules || [];
  const tasks = data.framework?.tasks || [];
  const interfaces = data.framework?.interfaces || [];
  const blocked = tasks.filter((task) => task.status === 'blocked');
  const affected = tasks.filter((task) => needsBaselineReview(data,task)).length;
  const syncIssue = data.github?.syncError || data.workspace?.status === 'error';
  const currentIndex = Math.max(0, STAGE_META.findIndex(([key]) => key === project.step));
  const stageTiles = STAGE_META.map(([key, { label, output }], index) =>
    '<button class="overview-stage" type="button" data-open-stage="' + key + '"' + (index <= currentIndex ? '' : ' disabled') + '><span class="overview-stage-index">0' + (index + 1) + '</span>' +
    '<strong>' + label + '</strong><small>' + esc(output) + '</small><small>' + (index <= currentIndex ? stageState(data, key) + ' · 查看产物' : '待解锁') + '</small></button>'
  ).join('');
  const alerts = [
    ...blocked.map((task) => ({ title: task.title, detail: task.blocker || '任务需要处理', kind: 'blocked' })),
    ...(syncIssue ? [{ title: '仓库同步需要关注', detail: data.github?.syncError || data.workspace?.message || '检查 GitHub 连接', kind: 'sync' }] : []),
  ];
  const scaffoldHint = project.archived ? '恢复项目后可以生成框架。'
    : !data.github?.fullName ? '先在「团队与权限」中关联 GitHub 仓库。'
    : !data.delivery?.baseline ? '先确认需求、功能、接口和架构，建立开发基线。' : '';
  const frameworkDelivery=scaffoldDelivery(data);
  const scaffoldStatus={pr_open:'待审核',closed:'已关闭',merged:'已合并'};
  const scaffoldAction = frameworkDelivery
      ? '<div class="overview-goal scaffold-receipt"><small>初版框架 · '+esc(scaffoldStatus[frameworkDelivery.status]||'已生成')+'</small>'+
        '<strong>PR #'+frameworkDelivery.number+(frameworkDelivery.target?' · <code>'+esc(frameworkDelivery.target.commit.slice(0,12))+'</code>':'')+'</strong>'+
        (frameworkDelivery.target&&!project.archived&&data.access?.role==='owner'?'<p>可以检查和预览此提交，再决定是否合并。</p>'+
          '<div class="desk-delivery"><button type="button" class="btn" data-scaffold-review>查看代码与审核</button>'+
          '<button type="button" class="btn" data-scaffold-preview>验证此提交</button></div>':'')+
        (frameworkDelivery.previousRepository?'<p>此框架记录来自先前关联的仓库。</p>':'')+
        (frameworkDelivery.url ? '<a href="'+esc(frameworkDelivery.url)+'" target="_blank" rel="noopener">在 GitHub 打开 PR #'+frameworkDelivery.number+' ↗</a>':'')+'</div>'
    : data.access?.role === 'owner'
      ? '<button type="button" class="btn" data-generate-scaffold' + (scaffoldHint || agentState.busy ? ' disabled' : '') +
        (scaffoldHint ? ' aria-describedby="scaffold-hint"' : '') + '>按需求生成初版框架</button>' +
        (scaffoldHint ? '<small id="scaffold-hint">' + esc(scaffoldHint) + '</small>' : '')+
        (!data.github&&!project.archived?'<button type="button" class="btn btn--text" data-scaffold-team>打开团队与权限</button>':'') : '';
  const teamNudge = (data.access?.role === 'owner'||data.access?.login) && data.github && !project.archived && !data.access?.teamReviewed && !agentState.teamVisited
    ? '<section class="overview-team-nudge"><div><strong>确认项目团队</strong><p>'+
      (data.team?.githubSyncedAt?'已从 GitHub 预填负责人和协作者。':'仓库所有者为默认负责人，协作者名单同步后会显示。')+
      (data.access?.role==='owner'?'可稍后补充分工与模块权限。':'可查看负责人分配的职责和编辑权限。')+
      '</p></div><button type="button" class="btn" data-team-review>检查团队</button></section>' : '';
  const owner=data.access?.role==='owner';
  const busy=agentState.busy;
  const entries=data.dialogue||[];
  const focus = agentState.focus || project.step || 'clarify';
  const mode=agentState.mode || (owner?'review':'discuss');
  const modes=owner ? {discuss:'只讨论',review:'先审阅',change:'直接修改'} : {discuss:'只讨论',change:'修改已授权模块/任务'};
  const feed=entries.map(item=>`
    <article><small>${esc(item.actor)} · ${esc(new Date(item.at).toLocaleString())}</small>
      <p class="desk-request">${esc(item.message)}</p><strong>Weft</strong>
      <p>${esc(item.reply)}</p>
      ${item.changed?.length?'<b>已写入 · '+esc(item.changed.join('、'))+'</b>':esc(item.decision||'')}
      ${item.plan?.length ? '<ol>' + item.plan.map(step => '<li>' + esc(step) + '</li>').join('') + '</ol>' : ''}
      ${item.question ? '<b>等待回答</b><p>' + esc(item.question) + '</p>' : ''}
      ${item.pending?`<details open><summary>待审阅的变更</summary><pre>${esc(JSON.stringify(item.pending.edits,null,2))}</pre></details>
        ${owner?`<button class="btn" data-decision="approve" data-id="${esc(item.id)}">批准写入</button>
        <button class="btn btn--text" data-decision="reject" data-id="${esc(item.id)}">放弃</button>`:''}`:''}
    </article>`).join('');
  return `<div class="desk">${agentMarkup || `<section class="desk-chat">
    <header><div><span class="eyebrow">项目协作</span><h2>Weft 智能体</h2></div><small>团队可见</small></header>
    <div class="desk-focus"><label>当前关注 <select data-agent-focus aria-label="会话关注阶段">${STAGE_META.map(([key, phase]) =>
      `<option value="${key}" ${key === focus ? 'selected' : ''}>${phase.label}</option>`).join('')}</select></label>
      <button type="button" data-focus-suggest ${busy ? 'disabled' : ''}>试用阶段提示</button></div>
    <div class="desk-feed" aria-live="polite">${feed||`<h3>下一步想推进什么？</h3>
      <p>${esc(project.idea)}</p>
      <button data-suggest>梳理核心需求和用户场景，先向我确认不明确的地方</button>
      <button data-suggest>根据现有需求补齐模块、接口和开发任务</button>
      <button data-suggest>检查进度和阻塞，给出下一步安排</button>`}
      ${busy?'<p>正在分析项目…</p>':''}
      ${agentState.reply?'<p>'+esc(agentState.reply)+'</p>':''}
    </div>
    <form data-dialogue>
      <textarea name="message" aria-label="项目消息" maxlength="4000" rows="3" required placeholder="提出问题，或描述要改动的需求…" ${busy?'readonly':''}>${esc(agentState.draft||'')}</textarea>
      <footer><small class="desk-count" data-dialogue-count>${(agentState.draft||'').length}/4000</small><select name="mode" aria-label="修改方式">${Object.entries(modes).map(([key,label])=>'<option value="'+key+'" '+(mode===key?'selected':'')+'>'+label+'</option>').join('')}</select>
      ${agentState.busy && owner?'<button type="button" class="btn" data-decision="cancel">停止</button>':'<button class="btn btn--primary" data-dialogue-send '+(busy || !agentState.draft?.trim()?'disabled':'')+'>发送</button>'}</footer>
    </form></section>`}<aside class="project-overview">` +
    teamNudge +
    '<header class="lifecycle-heading"><span class="eyebrow">产物与进度</span><h2>软件生命周期</h2><p>打开阶段可查看产物，并按项目权限手动编辑。Web 运行可用于查看实际页面。</p></header>' +
    '<div class="overview-goal"><small>项目目标</small><strong>'+esc(summary.goal || project.idea || '待讨论')+'</strong></div>' +
    baselineNotice(data) +
    (!data.delivery?.stale&&affected?'<button type="button" class="btn" data-affected-work>核对 '+affected+' 项基于旧版本的交付</button>':'') +
    '<section class="overview-stages" aria-label="项目阶段进度">' + stageTiles + '</section>' +
    (data.delivery ? '<details class="lifecycle-metrics"><summary>版本与变更记录 · ' +
      (data.delivery.baseline ? '已建立基线' : data.delivery.stale ? '基线已过期' : '待确认基线') + '</summary><ul>' +
      (data.delivery.audit || []).slice(-8).reverse().map(entry => '<li>版本 ' + Number(entry.rev) + ' · ' +
        esc(entry.actor) + ' · ' + esc(entry.artifacts.join('、')) + ' <button type="button" class="btn btn--text" data-history-rev="' + Number(entry.rev) + '">查看版本</button></li>').join('') + '</ul></details>' : '') +
    '<details class="lifecycle-metrics"><summary>项目概况与分工</summary><section class="overview-grid">' +
      '<article class="overview-card overview-requirements"><header><div><span class="eyebrow">已确认的方向</span><h3>需求摘要</h3></div><span class="overview-status">' + (data.clarify?.status === 'confirmed' ? '已确认' : '待完善') + '</span></header>' +
        '<div class="requirement-facts"><div><small>目标用户</small><p>' + esc(summary.users || '待补充') + '</p></div><div><small>核心目标</small><p>' + esc(summary.goal || project.idea || '待讨论') + '</p></div></div>' +
        '<div class="requirement-tags">' + (summary.inScope || []).slice(0, 5).map((item) => '<span>' + esc(item) + '</span>').join('') + '</div>' +
      '</article>' +
      '<article class="overview-card"><header><div><span class="eyebrow">执行状态</span><h3>任务进度</h3></div><strong class="overview-total">' + tasks.length + '<small> 项</small></strong></header>' + taskChart(tasks) +
        '<p class="chart-footnote">' + Number(data.stats?.done || 0) + ' 项完成 · ' + Number(data.stats?.doing || 0) + ' 项进行中 · ' + blocked.length + ' 项阻塞</p></article>' +
      '<article class="overview-card"><header><div><span class="eyebrow">协作安排</span><h3>任务分工</h3></div><strong class="overview-total">' + (data.team?.members || []).length + '<small> 人</small></strong></header>' + assignmentChart(tasks, data.team?.members) +
        '<p class="chart-footnote">' + modules.length + ' 个模块 · ' + interfaces.length + ' 个接口约定</p></article>' +
      '<article class="overview-card overview-alerts"><header><div><span class="eyebrow">需要关注</span><h3>风险与阻塞</h3></div><strong class="overview-total' + (alerts.length ? ' is-alert' : '') + '">' + alerts.length + '</strong></header>' +
        (alerts.length ? '<ul>' + alerts.slice(0, 4).map((alert) => '<li><span class="alert-dot alert-dot--' + alert.kind + '"></span><span><strong>' + esc(alert.title) + '</strong><small>' + esc(alert.detail) + '</small></span></li>').join('') + '</ul>' : '<p class="overview-empty">目前没有待处理的阻塞或同步问题。</p>') + '</article>' +
    '</section></details>' +
    scaffoldAction+'<div class="desk-delivery">' +
      (project.step === 'progress' ? '<button class="btn" type="button" data-delivery-view="tasks">开发任务</button><button class="btn" type="button" data-delivery-view="code">代码审核</button>' : '') +
      (data.github?.fullName ? '<button class="btn" type="button" data-delivery-view="runtime">Web 运行</button>' : '') + '</div></aside></div>';
}

export function bindOverview(root, {onStage,onAgentMessage,onTeamReview,onAction,agent}) {
  root.querySelectorAll('[data-open-stage]').forEach(b=>b.onclick=()=>onStage(b.dataset.openStage));
  root.querySelector('[data-team-review]')?.addEventListener('click',onTeamReview);
  const form=root.querySelector('[data-dialogue]');
  const {message,mode}=form.elements;
  const count=root.querySelector('[data-dialogue-count]');
  const send = form.querySelector('[data-dialogue-send]');
  const focus = root.querySelector('[data-agent-focus]');
  agent.focus = focus.value;
  focus.onchange = () => { agent.focus = focus.value; };
  const updateCount=()=> {
    agent.draft=message.value;
    if(count) count.textContent=message.value.length+'/4000';
    if(send) send.disabled = message.readOnly || !message.value.trim() || message.value.length > 4000;
  };
  const suggest = value => {
    if (message.readOnly) return;
    message.value = value;
    updateCount();
    message.focus();
  };
  root.querySelector('[data-focus-suggest]').onclick = () => suggest(LIFECYCLE[focus.value].prompt);
  message.oninput=updateCount;
  mode.onchange=()=>agent.mode=mode.value;
  form.onsubmit=e=>{
    e.preventDefault();
    if(message.value.trim() && message.value.length <= 4000 && !message.readOnly && !agent.busy) onAgentMessage(message.value.trim(),mode.value);
  };
  root.querySelectorAll('[data-decision]').forEach(b=>b.onclick=()=>onAction(b.dataset.decision,b.dataset.id));
  root.querySelectorAll('[data-suggest]').forEach(b=>b.onclick=()=>suggest(b.textContent));
  const feed=root.querySelector('.desk-feed');
  feed.scrollTop=feed.scrollHeight;
}
