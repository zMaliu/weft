import {api,esc,showToast} from './lib.js';

const route='/api/v2/project/github/issues/import';
export function issueImportHTML(state,modules){
  const {listing,loading,error,page,selected,module}=state;
  return '<section class="board-detail" aria-labelledby="issue-import-heading"><h3 id="issue-import-heading" tabindex="-1">导入 GitHub Issue</h3>'+
    '<p>从关联仓库选择开放的 Issue，导入为指定模块的待办工作项。GitHub 上的内容保持原样。</p>'+
    (error?'<p role="alert">'+esc(error)+'</p>':'')+
    (!modules.length?'<p role="status">请先在功能设计中创建模块。</p>':'')+
    (loading?'<p role="status">'+(listing?'正在导入所选 Issue…':'正在读取 Issue…')+'</p>':'')+
    (!loading&&listing?'<form data-issue-form><label>目标模块 <select name="module">'+modules.map(m=>
      '<option value="'+esc(m.id)+'" '+(m.id===module?'selected':'')+'>'+esc(m.name)+'</option>').join('')+'</select></label>'+
      (listing.issues.length?'<fieldset><legend>选择工作项（每次最多 25 条）</legend>'+listing.issues.map(row=>
        '<label class="board-issue"><input type="checkbox" name="issue" value="'+Number(row.number)+'" '+(row.taskId?'disabled':selected?.includes(row.number)?'checked':'')+
        '> <span>#'+Number(row.number)+' · '+esc(row.title)+(row.taskId?' <small>已关联 '+esc(row.taskId)+'</small>':'')+'</span></label>').join('')+'</fieldset>':
        '<p>这一页没有开放的 Issue。</p>')+
      '<div class="board-rank"><button type="button" class="btn" data-issue-page="'+(page-1)+'" '+(page===1?'disabled':'')+'>上一页</button>'+
      '<span>第 '+page+' 页</span><button type="button" class="btn" data-issue-page="'+(page+1)+'" '+(!listing.hasNext?'disabled':'')+'>下一页</button>'+
      '<button type="submit" class="btn btn--primary" '+(!modules.length||!selected?.length?'disabled':'')+'>导入所选</button></div></form>':'')+
    (!loading&&error&&!listing&&page>1?'<button type="button" class="btn btn--text" data-issue-page="'+(page-1)+'">返回上一页</button>':'')+
    (!loading?'<button type="button" class="btn btn--text" data-issue-page="'+page+'">刷新 Issue</button>':'')+
    '<button type="button" class="btn btn--text" data-issue-close '+(loading&&listing?'disabled':'')+'>关闭导入</button></section>';
}

export function bindIssueImport(root,data,s,{paint,save,signal}){
  const project=data.project.id;
  let view=root;
  const repaint=()=>{view=paint()||view;};
  const focus=()=>view.querySelector('#issue-import-heading')?.focus();
  const read=async page=>{
    const state=s.issueImport;
    const request=state.request=(state.request||0)+1;
    const keep=()=>s.issueImport===state&&state.request===request&&!signal?.aborted;
    Object.assign(state,{page,loading:true,error:'',listing:null,selected:[]});
    repaint();focus();
    try{
      const listing=await api(route+'?'+new URLSearchParams({project,page}),{signal});
      if(keep())state.listing=listing;
    }catch(e){if(keep())state.error=e.message;}
    finally{if(keep()){state.loading=false;repaint();focus();}}
  };
  const open=root.querySelector('[data-open-issues]');
  if(open)open.onclick=()=>{
    if(!s.issueImport){
      s.issueImport={module:data.framework.modules[0]?.id};
      void read(1);
    }else focus();
  };
  const close=root.querySelector('[data-issue-close]');
  if(close)close.onclick=()=>{s.issueImport=null;repaint();view.querySelector('.board-files summary')?.focus();};
  root.querySelectorAll('[data-issue-page]').forEach(b=>b.onclick=()=>void read(Number(b.dataset.issuePage)));
  const form=root.querySelector('[data-issue-form]');
  if(!form)return;
  const state=s.issueImport;
  const choices=()=>new FormData(form).getAll('issue').map(Number);
  form.onchange=()=>{
    state.module=form.elements.module.value;
    state.selected=choices();
    form.querySelector('[type=submit]').disabled=!state.module||!state.selected.length||state.selected.length>25;
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    if(state.loading)return;
    const numbers=choices(),module=form.elements.module.value;
    if(!numbers.length||numbers.length>25||!module)return;
    Object.assign(state,{loading:true,error:''});
    repaint();focus();
    try{
      const next=await api(route,{method:'POST',body:{project,repo:state.listing.repo,expectedRev:state.listing.rev,module,numbers},signal,timeout:120000});
      if(signal?.aborted)return;
      if(s.issueImport===state)s.issueImport=null;
      const task=next.framework.tasks.find(t=>t.issue===numbers[0]);
      if(task)s.selected=task.id;
      await save(next);
      showToast('已导入 '+numbers.length+' 个 GitHub Issue');
    }catch(e){
      if(s.issueImport===state&&!signal?.aborted){state.loading=false;state.error=e.message;repaint();focus();}
    }
  };
}
