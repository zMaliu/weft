import {api,esc,showToast} from './lib.js';
import {designNames} from './delivery-review.js';

const keyed=(list,key)=>new Map((list||[]).map(row=>[row[key],row]));
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const label={
  goal:'项目目标',users:'目标用户',inScope:'范围',outOfScope:'不包含',constraints:'约束',success:'成功标准',layers:'分层',
  name:'名称',module:'所属模块',title:'标题',responsibility:'职责',method:'方法',path:'路径',auth:'授权',
  request:'请求',response:'响应',version:'版本',errors:'错误响应',idempotent:'幂等',description:'说明',
  reviewChecklist:'审核清单',aiRole:'AI 职责',priority:'优先级',note:'任务说明',acceptance:'验收标准',status:'状态',
  assignee:'负责人',estimate:'点数',parent:'父事项',dependsOn:'依赖',sprint:'迭代',milestone:'里程碑',release:'发布',
  due:'截止日期',branch:'分支',blocker:'阻塞原因',purpose:'用途',question:'问题',choice:'选择',why:'理由',folders:'目录',
};
const taskKeys=['title','module','type','status','priority','note','acceptance','assignee','estimate','parent','dependsOn','sprint','milestone','release','due','branch','blocker'];
const pretty=value=>value===undefined||value===null||value===''||(Array.isArray(value)&&!value.length)?'未填写':
  typeof value==='string'?value:JSON.stringify(value,null,2);

export function describeChanges(before,after,names){
  const rows=[];
  const field=(group,key,oldValue,newValue)=>{
    if(!equal(oldValue,newValue))rows.push({group,field:label[key]||key,before:oldValue,after:newValue});
  };
  const fields=(group,oldRow,newRow,keys)=>keys.forEach(key=>field(group,key,oldRow?.[key],newRow?.[key]));
  const list=(group,oldList,newList,id,keys)=>{
    const old=keyed(oldList,id),next=keyed(newList,id);
    for(const key of new Set([...old.keys(),...next.keys()])){
      const a=old.get(key),b=next.get(key);
      const section=group+' · '+key;
      const allowed=keys||[...new Set([...Object.keys(a||{}),...Object.keys(b||{})])].filter(k=>k!==id);
      fields(section,a,b,allowed);
      if(!allowed.length&&(!a||!b))field(section,'条目',a?key:undefined,b?key:undefined);
    }
  };
  for(const name of names){
    const a=before[name],b=after[name],group=designNames([name]);
    if(!group)continue;
    if(name==='requirements')fields(group,a,b,['users','goal','inScope','outOfScope','constraints','success']);
    else if(name==='framework'){
      list('功能模块',a?.[0],b?.[0],'id');
      list('技术选型',a?.[1],b?.[1],'name');
      field(group,'技术约束',a?.[2],b?.[2]);
    }else if(name==='architecture'){
      list('架构分层',a?.[0],b?.[0],'name');
      list('目录',a?.[1],b?.[1],'path');
      list('架构决策',a?.[2],b?.[2],'question');
    }else if(name==='decisions'){
      field(group,'决策',a?.map(row=>row.text),b?.map(row=>row.text));
    }else{
      list(group,a,b,'id',name==='tasks'?taskKeys:undefined);
    }
  }
  return rows;
}

export function changeComparisonHTML(before,after,names,compare=true){
  const rows=describeChanges(before,after,names);
  const title=compare?' 处字段变化':' 项已记录字段';
  return rows.length?'<details open class="change-fields"><summary>'+rows.length+title+'</summary>'+
    rows.map(row=>'<section><h3>'+esc(row.group)+' · '+esc(row.field)+'</h3><div class="change-columns">'+
      (compare?'<div><strong>修改前</strong><pre>'+esc(pretty(row.before))+'</pre></div>':'')+
      '<div>'+(compare?'<strong>修改后</strong>':'')+'<pre>'+esc(pretty(row.after))+'</pre></div>'+
      '</div></section>').join('')+'</details>':'<p>'+(compare?'所选版本的这些产物没有可对比的字段变化。':'所选产物没有已记录的字段。')+'</p>';
}

export function openChangeHistory({project,rev,beforeRev,names,signal,restore}){
  if(signal?.aborted||!Number.isSafeInteger(rev)||rev<0)return;
  const dialog=document.createElement('dialog');
  dialog.className='work-dialog diff-dialog change-dialog';
  dialog.setAttribute('aria-labelledby','change-heading');
  const comparing=Number.isSafeInteger(beforeRev)&&beforeRev<rev&&names?.length;
  dialog.innerHTML='<div class="work-compose"><div class="work-compose-head"><h2 id="change-heading">'+
    (comparing?'比较项目版本 '+beforeRev+' 与 '+rev:'设计快照 · '+rev)+
    '</h2><button type="button" class="work-close" aria-label="关闭版本记录">×</button></div><div data-history-body role="status">正在读取版本记录…</div></div>';
  const result=dialog.querySelector('[data-history-body]');
  const close=()=>{if(dialog.open)dialog.close();};
  const controller=new AbortController();
  const lifetime=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
  dialog.querySelector('button').onclick=close;
  dialog.addEventListener('close',()=>{
    controller.abort();
    signal?.removeEventListener('abort',close);
    dialog.remove();
  },{once:true});
  signal?.addEventListener('abort',close,{once:true});
  document.body.append(dialog);
  dialog.showModal();
  const read=revision=>api('/api/v2/project/history?'+new URLSearchParams({project,rev:revision}),{signal:lifetime});
  Promise.all([read(rev),comparing?read(beforeRev):null]).then(([snapshot,previous])=>{
    if(lifetime.aborted)return;
    if(names?.length)result.innerHTML=changeComparisonHTML(previous?.values||{},snapshot.values,names,!!previous);
    else{
      const pre=document.createElement('pre');
      pre.textContent=JSON.stringify(snapshot.values,null,2);
      result.replaceChildren(pre);
    }
    if(restore&&!comparing){
      const button=document.createElement('button');
      button.textContent='恢复为新草稿';
      button.className='btn';
      result.append(button);
      button.onclick=async()=>{
        if(!window.confirm('将恢复这份设计快照并重新进入确认流程。当前执行记录将保留。继续吗？'))return;
        button.disabled=true;
        try{await restore();close();}
        catch(e){showToast(e.message,'bad');button.disabled=false;}
      };
    }
  }).catch(e=>{if(!lifetime.aborted)result.textContent=e.message;});
}
