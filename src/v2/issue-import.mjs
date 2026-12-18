import {listOpenIssuePage,openIssuesByNumber} from './github.mjs';
import {updateBoard} from './planning.mjs';
import {safeText} from './redact.mjs';
import {v2Error,updateProject} from './store.mjs';

function checkProject(doc,access){
  if(access.role!=='owner')throw v2Error(403,'只有项目负责人可以导入 GitHub Issue');
  if(doc.project.archived||!doc.github||doc.github.repoMissing)throw v2Error(409,'请先在活跃项目中关联可用的 GitHub 仓库');
}

export async function previewIssueImport(doc,access,page){
  checkProject(doc,access);
  if(!Number.isSafeInteger(page)||page<1||page>100)throw v2Error(422,'页码须在 1 到 100 之间');
  const {issues,hasNext}=await listOpenIssuePage(doc.github.fullName,page);
  const linked=new Map(doc.framework.tasks.filter(t=>t.issue).map(t=>[t.issue,t.id]));
  return {repo:doc.github.fullName,page,hasNext:hasNext&&page<100,rev:doc.delivery?.versions.tasks.rev||0,
    issues:issues.map(i=>({number:i.number,title:safeText(i.title,200),taskId:linked.get(i.number)||null}))};
}

export async function importIssues({doc,accessFor,repo,module,numbers,expectedRev}){
  if(!Array.isArray(numbers)||!numbers.length||numbers.length>25||new Set(numbers).size!==numbers.length||
    numbers.some(n=>!Number.isSafeInteger(n)||n<1)||typeof module!=='string'||typeof repo!=='string'){
    throw v2Error(422,'请选择模块和 1 至 25 个不同的 Issue');
  }
  const validate=live=>{
    const access=accessFor(live);
    checkProject(live,access);
    if(live.github.fullName!==repo||expectedRev!==(live.delivery?.versions.tasks.rev||0)){
      throw v2Error(409,'仓库或工作项已变化，请重新载入 Issue 列表');
    }
    if(!live.framework.modules.some(m=>m.id===module))throw v2Error(422,'所选模块不存在');
    if(live.framework.tasks.some(t=>numbers.includes(t.issue)))throw v2Error(409,'有 Issue 已经关联工作项，请重新载入列表');
    return access;
  };
  validate(doc);
  const issues=await openIssuesByNumber(repo,numbers);
  return updateProject(doc.project.id,live=>{
    const access=validate(live);
    const tasks=live.framework.tasks;
    const offset=tasks.length;
    updateBoard(live,{items:issues.map(i=>({module,title:safeText(i.title.trim(),200),type:'Task',priority:'P1',status:'todo',
      note:safeText(typeof i.body==='string'?i.body.trim():'',2000)}))},access);
    tasks.slice(offset).forEach((t,index)=>{t.issue=issues[index].number;});
  });
}
