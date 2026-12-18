import {deepseekConfig,normalizeUsage} from '../../src/ai/client.mjs';
import {meteredModel} from '../../src/ai/meter.mjs';

export async function* decodeSSE(stream){
  let rest='',data=[];
  const decoder=new TextDecoder();
  for await(const chunk of stream){
    rest+=decoder.decode(chunk,{stream:true});
    if(rest.length>2_000_000) throw new Error('模型流超出大小上限');
    let end;
    while((end=rest.indexOf('\n'))>=0){
      const line=rest.slice(0,end).replace(/\r$/,''); rest=rest.slice(end+1);
      if(line.startsWith('data:'))data.push(line.slice(5).trimStart());
      if(!line&&data.length){yield data.join('\n'); data=[];}
    }
  }
  if(rest.trim()||data.length)throw new Error('模型流提前关闭');
}

export async function agentModel(options){
  const cfg=deepseekConfig();
  if(!cfg.configured)throw Object.assign(new Error('未配置 AI 模型'),{status:503});
  return meteredModel(report=>streamModel(options,cfg,report),{signal:options.signal,source:'conversation'});
}

async function streamModel({messages,tools,signal,delta},cfg,report){
  const res=await fetch(cfg.base+'/chat/completions',{method:'POST',
    headers:{Authorization:'Bearer '+cfg.key,'Content-Type':'application/json'},
    signal:AbortSignal.any([signal,AbortSignal.timeout(180000)]),
    body:JSON.stringify({model:cfg.model,messages,tools,stream:true,stream_options:{include_usage:true},max_tokens:8000})});
  if(!res.ok||!res.body)throw Object.assign(new Error('模型服务暂不可用'),{status:502});
  const calls=new Map(); let text='',reasoning='',usage={},done=false,finish;
  for await(const raw of decodeSSE(res.body)){
    if(raw==='[DONE]'){done=true;break;}
    const frame=JSON.parse(raw);
    if(frame.usage){usage=normalizeUsage(frame.usage);report(usage);}
    const choice=frame.choices?.[0]; const d=choice?.delta||{};
    if(choice?.finish_reason)finish=choice.finish_reason;
    if(d.content){text+=d.content;delta?.(d.content);}
    if(d.reasoning_content)reasoning+=d.reasoning_content;
    for(const c of d.tool_calls||[]){
      const item=calls.get(c.index)||{id:'',type:'function',function:{name:'',arguments:''}};
      item.id+=c.id||''; item.function.name+=c.function?.name||''; item.function.arguments+=c.function?.arguments||'';
      if(item.function.arguments.length>65536)throw new Error('工具参数过长');
      calls.set(c.index,item);
    }
  }
  if(!done||finish==='length')throw new Error('模型输出未完成');
  const tool_calls=[...calls.values()];
  return {message:{role:'assistant',content:text||null,...(reasoning?{reasoning_content:reasoning}:{}),...(tool_calls.length?{tool_calls}:{})},usage};
}
