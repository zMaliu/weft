import {agentHTML,bindAgent,connectAgent} from './agent.js';
import {esc,showToast} from './lib.js';

export function mountIdeaConversation(root,ctx){
  const state={ideaId:ctx.id};
  const data={project:{id:ctx.id},access:{role:'owner',login:ctx.auth.user?.login||'本地用户'}};
  const error=message=>showToast(message,'bad');
  const paint=()=>{
    if(ctx.signal.aborted)return;
    const active=document.activeElement;
    const editing=active?.matches('[data-agent-send] textarea');
    if(root.contains(active)&&active.matches('input,textarea')&&active.closest('.agent-pending')&&
      ['waiting_user','waiting_approval'].includes(state.snapshot?.run?.status))return;
    const start=editing?active.selectionStart:null,end=editing?active.selectionEnd:null;
    const idea=state.snapshot?.idea;
    data.project.archived=Boolean(idea?.archived||idea?.projectId);
    const id=encodeURIComponent(ctx.id);
    root.innerHTML='<div class="desk">'+agentHTML(state,data)+'<aside class="project-overview">'+
      '<header class="lifecycle-heading"><span class="eyebrow">项目起点</span><h2>'+esc(idea?.name||'想法')+'</h2></header>'+
      '<p>'+esc(idea?.idea||'正在载入想法…')+'</p>'+
      (idea?.projectId?'<p><a class="btn btn--primary" href="#/p/'+encodeURIComponent(idea.projectId)+'">打开项目</a></p>':'')+
      '<p>可以让智能体验证需求、整理成功标准，并将准备好的想法转入项目。</p>'+
      '<a class="btn" href="#/ideas/'+id+'?view=details">查看想法资料</a></aside></div>';
    bindAgent(root,state,data,{signal:ctx.signal,refresh:()=>connection.refresh(),error});
    if(editing){
      const field=root.querySelector('[data-agent-send] textarea');
      field.focus({preventScroll:true});field.setSelectionRange(start,end);
    }
  };
  const connection=connectAgent(ctx.id,state,{signal:ctx.signal,change:paint,error,progress:frame=>{
    const line=root.querySelector('[data-agent-progress]');
    if(line)line.textContent='正在生成 · 第 '+frame.step+' 步';
  }});
  paint();
}
