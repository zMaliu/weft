import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {modelMeter} from '../src/ai/meter.mjs';
import {atomic} from '../src/v2/history.mjs';
import {AGENT_DIR,readProject} from '../src/v2/store.mjs';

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

function filename(scope) {
  if(!validScope(scope))throw new Error('无效的模型用量范围');
  return join(ledgerDir,scope+'.json');
}
async function read(scope) {
  try {
    return JSON.parse(await readFile(filename(scope),'utf8'));
  } catch(error) {
    if(error.code!=='ENOENT')throw error;
    const prior=scope.startsWith('p_')?(await readProject(scope))?.usage:null;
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
  return {onUsage,async call(operation,{signal,source='generation'}={}) {
    const scope=getScope();
    if(!validScope(scope))throw new Error('无效的模型用量范围');
    return withScope(scope,async()=>{
      signal?.throwIfAborted();
      const day=date(),ledger=await read(scope);
      const row=ledger.days[day]||{...blank(),sources:{}};
      if(row.totalTokens>=budget())throw Object.assign(new Error('今日模型用量已达上限，UTC 午夜重置'),{status:429,code:'MODEL_DAILY_LIMIT'});
      const usage=blank();
      usage.calls=1;
      usage.unreportedCalls=1;
      try {
        const result=await operation(value=>{
          if(!value)return;
          usage.promptTokens=count(value.promptTokens);
          usage.completionTokens=count(value.completionTokens);
          usage.totalTokens=count(value.totalTokens)||usage.promptTokens+usage.completionTokens;
          if(usage.totalTokens)usage.unreportedCalls=0;
        });
        return result;
      } finally {
        const group=row.sources[source]||blank();
        for(const field of fields){
          row[field]=count(row[field])+usage[field];
          group[field]=count(group[field])+usage[field];
        }
        row.sources[source]=group;
        ledger.days[day]=row;
        const keep=Object.keys(ledger.days).sort().slice(-30);
        await atomic(filename(scope),{days:Object.fromEntries(keep.map(key=>[key,ledger.days[key]]))});
        onUsage?.(usage);
      }
    });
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
