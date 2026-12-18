import {ARTIFACTS,designKeys} from '../src/v2/delivery.mjs';
import {v2Error,retainModuleGrants} from '../src/v2/store.mjs';
import {updateBoard,validateGraph} from '../src/v2/planning.mjs';
import {applyEdits} from './project-agent.mjs';

export function artifact(doc,key) {
  if(!Object.hasOwn(ARTIFACTS,key))throw v2Error(404,'产物不存在');
  const value=ARTIFACTS[key](doc);
  const {rev=0,confirmedRev=null}=doc.delivery?.versions?.[key]||{};
  return {artifact:key,rev,confirmedRev,confirmed:rev>0&&rev===confirmedRev,
    baselineState:{complete:!!doc.delivery?.baseline,stale:!!doc.delivery?.stale},
    value:key==='framework'?{modules:value[0],tech:value[1],techConstraints:value[2]}:
      key==='architecture'?{layers:value[0],folders:value[1],decisions:value[2]}:
      key==='tasks'?{tasks:value}:value};
}

export function restore(doc,snapshot) {
  const {requirements,framework,interfaces,architecture,tasks,scenarios}=snapshot.values;
  const [modules,tech,constraints]=framework;
  const current=new Map(doc.framework.tasks.map(t=>[t.id,t]));
  const restored=tasks.map(t=>{
    const live=current.get(t.id);
    current.delete(t.id);
    if(!live)return {...t,status:'todo',issue:0,branch:'',pull:undefined,aiRun:null,assignee:'',blocker:'',note:''};
    return {...t,...Object.fromEntries(['status','issue','branch','pull','aiRun','assignee','blocker','note','createdAt','startedAt','completedAt'].map(k=>[k,live[k]]))};
  });
  if([...current.values()].some(t=>t.pull||t.aiRun||t.issue||t.status!=='todo'||t.branch||t.assignee)) throw v2Error(409,'恢复将移除已分配或执行的任务，请手动合并');
  validateGraph(restored);
  retainModuleGrants(doc,modules);
  Object.assign(doc.framework,{modules,tech,interfaces,tasks:restored,status:'draft'});
  doc.techConstraints=constraints;
  doc.scenarios=scenarios;
  Object.assign(doc.clarify,{summary:requirements,status:requirements?'ready':'asking'});
  const [layers,folders,decisions]=architecture;
  Object.assign(doc.architecture,{layers,folders,decisions,status:'draft'});
  doc.project.step='clarify';
  doc.progress.decisions.push({at:new Date().toISOString(),text:'恢复设计草稿至版本 '+snapshot.rev+'，保留当前任务执行记录'});
}

function editArtifact(doc,key,body,access){
  const state=artifact(doc,key);
  if(body.expectedRev!==state.rev) throw v2Error(409,'版本已变化，请重新加载', {currentRev:state.rev,value:state.value});
  const v=body.value;
  if(access.role!=='owner'){
    const rows=key==='tasks'?v?.tasks:key==='framework'?v?.modules:null;
    const permitted=key==='tasks'?access.editTasks:access.editModules;
    if(!Array.isArray(rows)||Object.keys(v).length!==1||rows.some(r=>{
      if(key==='framework'&&(Object.hasOwn(r||{},'aiRole')||Object.hasOwn(r||{},'reviewChecklist')))return true;
      const old=doc.framework[key==='tasks'?'tasks':'modules'].find(item=>item.id===r?.id);
      return !old||!permitted.includes(key==='tasks'?old.module:old.id)||r.assignee!==undefined||(r.module&&old.module!==r.module);
    }))throw v2Error(403,'没有对应产物的编辑权限');
  }
  if(key==='scenarios'&&body.draftAction){
    if(body.draftAction==='apply')applyEdits(doc,{scenarios:v||doc.scenarioDraft?.scenarios});
    else if(body.draftAction!=='discard')throw v2Error(422,'不支持此草稿操作');
    doc.scenarioDraft=null;
    return;
  }
  if(!v||typeof v!=='object'||key==='decisions')throw v2Error(422,'请输入有效产物');
  if(key==='tasks'){
    if(Object.keys(v).some(k=>k!=='tasks'))throw v2Error(422,'产物字段无效');
    updateBoard(doc,{items:v.tasks},access);
    return;
  }
  const edits=key==='requirements'?{summary:v}:['scenarios','interfaces'].includes(key)?{[key]:v.items||v}:{...v};
  const allowed={requirements:['summary'],framework:['modules','tech','techConstraints'],architecture:['layers','folders','decisions'],tasks:['tasks'],interfaces:['interfaces'],scenarios:['scenarios']};
  if(Object.keys(edits).some(k=>!allowed[key].includes(k))) throw v2Error(422,'产物字段无效');
  if(key==='framework'&&edits.techConstraints!==undefined){
    if(typeof edits.techConstraints!=='string'||edits.techConstraints.length>2000)throw v2Error(422,'技术约束无效');
    doc.techConstraints=edits.techConstraints;
    doc.framework.status='draft';
    doc.architecture.status='draft';
    delete edits.techConstraints;
  }
  if(Object.keys(edits).length)applyEdits(doc,edits);
}

export function patchArtifact(doc,key,body,access){
  const draft=structuredClone(doc);
  editArtifact(draft,key,body,access);
  if(!body.draftAction&&JSON.stringify(ARTIFACTS[key](draft))===JSON.stringify(ARTIFACTS[key](doc)))return false;
  if(designKeys.includes(key))draft.confirmation={explicitOnly:true};
  Object.assign(doc,draft);
  return true;
}

export function patchDesignChange(doc,updates,access){
  if(access.role!=='owner')throw v2Error(403,'只有项目负责人可以同步修改多类产物');
  const order=['requirements','framework','interfaces','architecture','scenarios','tasks'];
  if(!Array.isArray(updates)||updates.length<2||updates.length>order.length||
    updates.some(u=>!u||typeof u!=='object'||Array.isArray(u)||!order.includes(u.artifact)||
      !Number.isSafeInteger(u.expectedRev)||Object.keys(u).some(k=>!['artifact','expectedRev','value'].includes(k)))||
    new Set(updates.map(u=>u.artifact)).size!==updates.length)throw v2Error(422,'请选择至少两类不同的产物，并填写各自的当前版本');
  const rows=updates.slice().sort((a,b)=>order.indexOf(a.artifact)-order.indexOf(b.artifact));
  for(const row of rows){
    const state=artifact(doc,row.artifact);
    if(row.expectedRev!==state.rev)throw v2Error(409,'产物版本已变化，请重新核对变更',{artifact:row.artifact,currentRev:state.rev});
  }
  // Stage the complete change before copying any updated artifacts into the project.
  const draft=structuredClone(doc);
  const changed=rows.filter(row=>patchArtifact(draft,row.artifact,row,access)).map(row=>row.artifact);
  if(changed.length)Object.assign(doc,draft);
  return changed;
}
