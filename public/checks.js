import {api,esc,fmtWhen,pollJob} from './lib.js';

const labels={passed:'通过',failed:'未通过',timeout:'超时',error:'检查出错',not_run:'未运行'};
const phaseLabels={install:'依赖安装',check:'执行命令'};
export const checkStatus=check=>labels[check?.status]||'状态未知';

export function checkRecordHTML(check,project,owner){
  const sha=check.commit?.slice(0,12);
  const log=owner&&check.hasLog&&/^ck_[a-f0-9]{8}$/.test(check.id)
    ?'<a href="/api/v2/project/checks/'+check.id+'/log?project='+encodeURIComponent(project)+'" download="weft-'+check.id+'.log">下载日志</a>':'';
  const output=check.outputTail?'<details '+(['failed','timeout','error'].includes(check.status)?'open':'')+
    '><summary>'+(check.truncated?'输出末尾':'输出')+'</summary><pre><code>'+esc(check.outputTail)+'</code></pre></details>':'';
  return '<article class="check-record"><div><strong>'+esc(checkStatus(check))+'</strong> · '+esc(check.branch||'未知分支')+
    (sha?' · <code>'+esc(sha)+'</code>':'')+(check.pr?' · PR #'+Number(check.pr):'')+
    (check.at?' · <small>'+esc(fmtWhen(check.at))+'</small>':'')+'</div>'+
    (check.command?'<p><code>'+esc(check.command)+'</code></p>':'')+
    '<p>'+[phaseLabels[check.phase],check.exitCode!=null?'退出码 '+check.exitCode:'',
      Number.isFinite(check.durationMs)?(check.durationMs/1000).toFixed(1)+' 秒':'',check.reason].filter(Boolean).map(esc).join(' · ')+'</p>'+
    output+log+'</article>';
}

export function checkHistoryHTML(checks,project,owner){
  return checks.length?checks.map(row=>checkRecordHTML(row,project,owner)).join(''):'<p>还没有隔离检查记录。</p>';
}

export function checkFormHTML(command='npm test'){
  return '<form data-check-form class="check-form"><label>检查命令<input name="command" required maxlength="500" value="'+esc(command)+
    '"></label><button type="submit" class="btn">运行隔离检查</button></form><p data-check-status role="status"></p>';
}

export function bindCheckForm(panel,{project,target,signal,refresh}){
  const form=panel.querySelector('[data-check-form]');
  if(!form)return;
  const status=panel.querySelector('[data-check-status]');
  form.onsubmit=async e=>{
    e.preventDefault();
    const command=form.elements.command.value.trim();
    const button=form.querySelector('button');
    if(button.disabled)return;
    if(!command){status.textContent='请输入要运行的检查命令。';return;}
    button.disabled=true;
    form.elements.command.readOnly=true;
    status.textContent='正在准备隔离检查…';
    try{
      const {job}=await api('/api/v2/project/checks',{method:'POST',body:{project,command,...target()},signal});
      const result=await pollJob(job.id,{signal,timeout:540000,onTick:(elapsed,job)=>{
        status.textContent=(job.stage==='checking'?'正在隔离环境检查':'正在准备检查')+' · '+Math.round(elapsed/1000)+' 秒';
      }});
      status.textContent=result.result?.check?'检查'+checkStatus(result.result.check)+'。':'已恢复检查状态。';
      await refresh?.(result.result?.check);
    }catch(e){if(!signal?.aborted)status.textContent=e.message;}
    finally{button.disabled=false;form.elements.command.readOnly=false;}
  };
}
