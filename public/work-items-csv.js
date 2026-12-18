const columns=[
  ['id','编号'],['title','标题'],['module','模块'],['type','类型'],['status','状态'],['priority','优先级'],['estimate','点数'],
  ['assignee','负责人'],['parent','父工作项编号'],['dependsOn','依赖编号'],['sprint','迭代'],['milestone','里程碑'],
  ['release','发布'],['due','截止日期'],['branch','开发分支'],['blocker','阻塞原因'],['note','任务说明'],['acceptance','验收标准'],
];
const aliases=new Map(columns.flatMap(([key,label])=>[[key.toLowerCase(),key],[label,key]]));
const toStatus={待办:'todo',进行中:'doing',阻塞:'blocked',完成:'done',已完成:'done'};
const toType={史诗:'Epic',故事:'Story',任务:'Task',缺陷:'Bug'};
const formula=/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/;
const escapedFormula=/^'(?=[\s\uFEFF]*[=+\-@]|[\t\r\n])/;

function records(input){
  const csv=input.replace(/^\uFEFF/,'');
  const rows=[];
  let row=[],value='',quoted=false,closed=false;
  function cell(){row.push(value);value='';closed=false;}
  function finish(){
    cell();
    if(row.some(x=>x.trim()))rows.push(row);
    row=[];
    if(rows.length>101)throw new Error('CSV 每次最多导入 100 个工作项');
  }
  for(let i=0;i<csv.length;i++){
    const ch=csv[i];
    if(quoted){
      if(ch==='"'&&csv[i+1]==='"'){value+='"';i++;}
      else if(ch==='"'){quoted=false;closed=true;}
      else value+=ch;
    }else if(ch===','){cell();}
    else if(ch==='\r'||ch==='\n'){
      finish();
      if(ch==='\r'&&csv[i+1]==='\n')i++;
    }else if(ch==='"'&&!value&&!closed)quoted=true;
    else if(closed||ch==='"')throw new Error('CSV 引号格式无效');
    else value+=ch;
  }
  if(quoted)throw new Error('CSV 存在未闭合引号');
  if(row.length||value||closed)finish();
  return rows;
}

export function importWorkItemsCSV(text,modules=[]){
  const [head,...rows]=records(text);
  if(!head||!rows.length)throw new Error('CSV 需要表头及至少一个工作项');
  const keys=head.map(value=>aliases.get(value.trim().toLowerCase()));
  const known=keys.filter(Boolean);
  if(!known.includes('title')||known.length!==new Set(known).size)throw new Error('CSV 需要标题列，已识别的列名不得重复');
  const workItems=rows.map((values,index)=>{
    if(values.length!==keys.length)throw new Error('第 '+(index+1)+' 条工作项的列数与表头不一致');
    const item={};
    for(const [i,key] of keys.entries()){
      if(!key)continue;
      let value=values[i].replace(escapedFormula,'').trim();
      if(!value)continue;
      if(key==='dependsOn')value=value.split(/[,，;；\r\n]+/).map(s=>s.trim()).filter(Boolean);
      else if(key==='acceptance')value=value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
      else if(key==='estimate')value=Number(value);
      else if(key==='type')value=Object.hasOwn(toType,value)?toType[value]:value;
      else if(key==='status')value=Object.hasOwn(toStatus,value)?toStatus[value]:value;
      else if(key==='module'&&!modules.some(m=>m.id===value)){
        const matches=modules.filter(m=>m.name===value);
        if(matches.length===1)value=matches[0].id;
      }
      item[key]=value;
    }
    if(!item.title)throw new Error('第 '+(index+1)+' 条工作项缺少标题');
    return item;
  });
  return {workItems};
}

export function exportWorkItemsCSV(workItems){
  const cell=value=>{
    const str=String(value??'');
    const protectedValue=formula.test(str)?"'"+str:str;
    return '"'+protectedValue.replaceAll('"','""')+'"';
  };
  return '\uFEFF'+[columns.map(([key])=>cell(key)).join(','),...workItems.map(item=>columns.map(([key])=>
    cell(Array.isArray(item[key])?item[key].join(key==='acceptance'?'\n':', '):item[key])).join(','))].join('\r\n')+'\r\n';
}
