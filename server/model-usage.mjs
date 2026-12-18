import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {modelMeter} from '../src/ai/meter.mjs';
import {atomic} from '../src/v2/history.mjs';
import {AGENT_DIR,readProject,listProjectDocuments,listIdeas} from '../src/v2/store.mjs';

const ledgerDir=join(AGENT_DIR,'usage');
const queued=new Map();
const date=()=>new Date().toISOString().slice(0,10);
const fields=['promptTokens','completionTokens','totalTokens','calls','unreportedCalls'];
const count=value=>Number.isSafeInteger(value)&&value>=0?value:0;
const blank=()=>Object.fromEntries(fields.map(key=>[key,0]));
const budget=()=>{
  const value=Number(process.env.LOOM_AGENT_DAILY_TOKENS);
  return Number.isSafeInteger(value)&&value>=8000?value:300000;
};
const validScope=scope=>typeof scope==='string'&&/^(?:[pi]_[a-f0-9]{8}|workspace)$/.test(scope);
const workspaceLimit=()=>{
  const value=Number(process.env.LOOM_WORKSPACE_DAILY_TOKENS);
  return Number.isSafeInteger(value)&&value>0?value:null;
};
const rates=()=>{
  const rate=value=>/^\d{1,5}(?:\.\d{1,3})?$/.test(value)?Math.round(Number(value)*1000):null;
  const {LOOM_MODEL_PRICE_MODEL:model,LOOM_MODEL_PRICE_CURRENCY:currency,LOOM_MODEL_PRICE_INPUT:input,
    LOOM_MODEL_PRICE_OUTPUT:output,LOOM_MODEL_PRICE_CACHED_INPUT:cached}=process.env;
  const prices={model,currency,input:rate(input),output:rate(output),cached:rate(cached)};
  return model&&/^[A-Z]{3}$/.test(currency)&&prices.input!=null&&prices.output!=null&&(!cached||prices.cached!=null)?prices:null;
};
function estimate(model,usage,prices){
  if(!prices||model!==prices.model||usage.unreportedCalls||
    usage.promptTokens+usage.completionTokens!==usage.totalTokens)return null;
  // If configured with distinct cached-input pricing, no cache breakdown
  // means the actual mix cannot be estimated.
  if(usage.promptTokens&&prices.cached!=null&&prices.cached!==prices.input&&usage.cachedTokens==null)return null;
  const cached=usage.cachedTokens??0;
  if(cached>0&&prices.cached==null)return null;
  const n=(usage.promptTokens-cached)*prices.input+cached*(prices.cached??0)+usage.completionTokens*prices.output;
  return Number.isSafeInteger(n)?{currency:prices.currency,n}:null;
}
function addBill(target,source){
  for(const field of ['pricedCalls','unpricedCalls'])target[field]=count(target[field])+count(source[field]);
  for(const [currency,n] of Object.entries(source.nanoByCurrency||{})){
    if(!/^[A-Z]{3}$/.test(currency))continue;
    target.nanoByCurrency??={};
    target.nanoByCurrency[currency]=count(target.nanoByCurrency[currency])+count(n);
  }
}

function filename(scope) {
  if(!validScope(scope))throw new Error('无效的模型用量范围');
  return join(ledgerDir,scope+'.json');
}
async function read(scope,previous) {
  try {
    return JSON.parse(await readFile(filename(scope),'utf8'));
  } catch(error) {
    if(error.code!=='ENOENT')throw error;
    const prior=scope.startsWith('p_')?(previous??(await readProject(scope))?.usage):null;
    return {days:prior?.day&&/^\d{4}-\d{2}-\d{2}$/.test(prior.day)&&count(prior.tokens)
      ?{[prior.day]:{...blank(),totalTokens:prior.tokens,sources:{previous:{...blank(),totalTokens:prior.tokens}}}}:{}};
  }
}
function withScope(scope,operation) {
  const before=queued.get(scope)||Promise.resolve();
  const next=before.catch(()=>{}).then(operation);
  queued.set(scope,next);
  return next.finally(()=>{if(queued.get(scope)===next)queued.delete(scope);});
}

export function meterFor(getScope,onUsage) {
  return {onUsage,async call(operation,{signal,source='generation',model}={}) {
    const scope=getScope();
    if(!validScope(scope))throw new Error('无效的模型用量范围');
    const cap=workspaceLimit(),prices=rates();
    const call=()=>withScope(scope,async()=>{
      signal?.throwIfAborted();
      const day=date(),ledger=await read(scope);
      const row=ledger.days[day]||{...blank(),sources:{}};
      if(row.totalTokens>=budget())throw Object.assign(new Error('今日模型用量已达上限，UTC 午夜重置'),{status:429,code:'MODEL_DAILY_LIMIT'});
      if(cap&&(await usageTotals({start:day})).days.get(day)?.totalTokens>=cap){
        throw Object.assign(new Error('全工作台今日模型用量已达上限，UTC 午夜重置'),{status:429,code:'MODEL_DAILY_LIMIT'});
      }
      const usage={...blank(),cachedTokens:null};
      usage.calls=1;
      usage.unreportedCalls=1;
      try {
        const result=await operation(value=>{
          if(!value)return;
          usage.promptTokens=count(value.promptTokens);
          usage.completionTokens=count(value.completionTokens);
          usage.totalTokens=count(value.totalTokens)||usage.promptTokens+usage.completionTokens;
          usage.cachedTokens=Number.isSafeInteger(value.cachedTokens)&&value.cachedTokens>=0&&
            value.cachedTokens<=usage.promptTokens?value.cachedTokens:null;
          if(usage.totalTokens)usage.unreportedCalls=0;
        });
        return result;
      } finally {
        const group=row.sources[source]||blank();
        for(const field of fields){
          row[field]=count(row[field])+usage[field];
          group[field]=count(group[field])+usage[field];
        }
        const bill=estimate(model,usage,prices);
        // Previously recorded calls have no price. Account for them once.
        row.cost??={pricedCalls:0,unpricedCalls:Math.max(0,row.calls-1),nanoByCurrency:{}};
        addBill(row.cost,bill?{pricedCalls:1,nanoByCurrency:{[bill.currency]:bill.n}}:{unpricedCalls:1});
        row.sources[source]=group;
        ledger.days[day]=row;
        const keep=Object.keys(ledger.days).sort().slice(-30);
        await atomic(filename(scope),{days:Object.fromEntries(keep.map(key=>[key,ledger.days[key]]))});
        onUsage?.(usage);
      }
    });
    return cap?withScope('workspace-cap',call):call();
  }};
}

export function withModelScope(scope,operation,onUsage) {
  return modelMeter.run(meterFor(()=>scope,onUsage),operation);
}

export async function modelUsage(scope) {
  const {days}=await read(scope);
  const day=date();
  const today=days[day]||{...blank(),sources:{}};
  return {day,limit:budget(),today,days:Object.keys(days).sort().reverse().map(day=>({day,...days[day]}))};
}

async function usageTotals({start,includeLabels=false}) {
  const projects=await listProjectDocuments({includeArchived:true});
  const labels=new Map(projects.map(p=>[p.project.id,p.project.name]));
  const prior=new Map(projects.map(p=>[p.project.id,p.usage||{}]));
  if(includeLabels){
    for(const idea of await listIdeas({includeArchived:true}))labels.set(idea.id,idea.name);
  }
  const filenames=await readdir(ledgerDir).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
  const ids=new Set([...projects.map(p=>p.project.id),'workspace',...filenames.filter(name=>name.endsWith('.json')).map(name=>name.slice(0,-5)).filter(validScope)]);
  const days=new Map(),scopes=[];
  const add=(target,row)=>{
    for(const field of fields)target[field]+=count(row[field]);
    addBill(target.cost??={},row.cost||{unpricedCalls:row.calls});
    if(row.sources?.previous?.totalTokens)target.legacyTokens=(target.legacyTokens||0)+count(row.sources.previous.totalTokens);
  };
  const list=[...ids];
  for(let i=0;i<list.length;i+=12){
    for(const [scope,ledger] of await Promise.all(list.slice(i,i+12).map(async scope=>[scope,await read(scope,prior.get(scope)||{})]))){
      const total=blank();
      for(const [key,row] of Object.entries(ledger.days)){
        if(key<start||!/^\d{4}-\d\d-\d\d$/.test(key))continue;
        if(!days.has(key))days.set(key,blank());
        add(days.get(key),row);add(total,row);
      }
      if(total.totalTokens||total.calls)scopes.push({scope,name:scope==='workspace'?'未归类调用':labels.get(scope)||'已移除的项目或想法',
        available:labels.has(scope),...total});
    }
  }
  return {days,scopes};
}

export async function workspaceModelUsage(length=30) {
  const day=date();
  const calendar=Array.from({length},(_,i)=>new Date(Date.parse(day)-i*86400000).toISOString().slice(0,10));
  const {days,scopes}=await usageTotals({start:calendar.at(-1),includeLabels:true});
  scopes.sort((a,b)=>b.totalTokens-a.totalTokens||b.calls-a.calls||a.scope.localeCompare(b.scope));
  return {day,length,limit:workspaceLimit(),pricingConfigured:Boolean(rates()),scopeCount:scopes.length,
    days:calendar.map(day=>({day,...(days.get(day)||blank())})),scopes:scopes.slice(0,100)};
}
