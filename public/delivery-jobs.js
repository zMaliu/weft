import {api,esc,fmtWhen,showToast} from './lib.js';

const types={'v2:ai-task':'AI 编码','v2:scaffold':'生成框架','v2:review':'独立代码审核','v2:check':'隔离检查','v2:preview':'启动 Web 预览'};
const states={running:'运行中',done:'已完成',error:'未完成',interrupted:'服务重启，操作未确认'};
const stages={queued:'等待执行',preparing:'准备产物',checking:'隔离检查',initializing:'初始化空仓库',branch_prepared:'已记录计划分支',branch_created:'已创建分支',
  commit_created:'已创建提交',pull_created:'已创建 PR',saved:'已保存到项目'};
export const deliveryStageLabel=stage=>stages[stage]||'';
const validRepo=repo=>typeof repo==='string'&&/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(repo);
const pullLink=row=>validRepo(row.repo)&&Number.isSafeInteger(row.pr)?
  '<a href="https://github.com/'+esc(row.repo)+'/pull/'+row.pr+'" target="_blank" rel="noopener">PR #'+row.pr+' ↗</a>':'';
const branchLink=row=>validRepo(row.repo)&&row.branch?
  '<a href="https://github.com/'+esc(row.repo)+'/tree/'+encodeURIComponent(row.branch)+'" target="_blank" rel="noopener">'+esc(row.branch)+' ↗</a>':'';

export function jobsHTML(rows,canRecover){
  if(!rows.length)return '<p class="overview-empty">还没有交付作业。</p>';
  return '<ul class="delivery-jobs-list">'+rows.map(row=>{
    const receipt=[pullLink(row),row.pr&&row.branch?esc(row.branch):branchLink(row),row.commit?'<code>'+esc(row.commit.slice(0,12))+'</code>':''].filter(Boolean).join(' · ');
    const recover=canRecover&&['error','interrupted'].includes(row.status)&&row.stage!=='saved'&&row.branch&&['v2:ai-task','v2:scaffold'].includes(row.kind);
    return '<li><strong>'+esc(types[row.kind]||'交付作业')+'</strong> · '+esc(states[row.status]||row.status)+
      ' · '+esc(stages[row.stage]||row.stage)+' <small>'+esc(fmtWhen(new Date(row.updatedAt).toISOString()))+'</small>'+
      (receipt?'<p>'+receipt+'</p>':'')+
      (recover?'<button type="button" class="btn btn--text" data-reconcile-job="'+esc(row.id)+'">找回 GitHub PR</button>':'')+'</li>';
  }).join('')+'</ul>';
}

export function bindDeliveryJobs(root,project,access,{task,refresh,readInitial,signal}={}){
  const details=root.querySelector('[data-delivery-jobs]');
  if(!details)return;
  const path='/api/v2/project/delivery-jobs',result=details.querySelector('[data-job-list]');
  const query=new URLSearchParams({id:project,view:'delivery-jobs'});
  if(task)query.set('task',task);
  let loading=false;
  async function load({fresh=false}={}){
    if(loading)return;
    loading=true;
    result.textContent='正在读取交付记录…';
    try{
      const initial=readInitial?.();
      const data=!fresh&&Array.isArray(initial)?{jobs:initial}:
        await api('/api/v2/project?'+query,{signal,timeout:12000,retryRead:true});
      if(!details.isConnected)return;
      result.innerHTML=jobsHTML(data.jobs,access.role==='owner');
      result.querySelectorAll('[data-reconcile-job]').forEach(button=>button.onclick=async()=>{
        button.disabled=true;
        const status=details.querySelector('[data-job-status]');
        try{
          const saved=await api(path+'/reconcile',{method:'POST',body:{project,job:button.dataset.reconcileJob}});
          status.textContent='已找回 GitHub PR #'+saved.pr;
          showToast(status.textContent);
          button.remove();
          await refresh?.(saved.project);
        }catch(e){status.textContent=e.message;button.disabled=false;}
      });
    }catch(e){if(details.isConnected&&!signal?.aborted)result.textContent=e.message;}
    finally{loading=false;}
  }
  details.addEventListener('toggle',()=>{if(details.open)void load();});
  details.querySelector('[data-jobs-refresh]').onclick=()=>void load({fresh:true});
}

export const deliveryJobsPanel='<details data-delivery-jobs><summary>交付作业记录</summary>'+
  '<p>可以核对最近的执行状态、分支、提交和 PR。中断的作业不会自行重跑。</p>'+
  '<button class="btn btn--text" type="button" data-jobs-refresh>刷新</button><p data-job-status role="status"></p><div data-job-list></div></details>';
