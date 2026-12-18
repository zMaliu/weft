import {api,esc,skeleton} from './lib.js';

const kinds={project:'项目',requirement:'需求',module:'模块',interface:'接口',decision:'决策',scenario:'使用场景',task:'工作项',plan:'交付计划',idea:'想法'};

export function searchHTML({query='',kind='',project='',result,loading,error}={}){
  const rows=result?.items||[];
  return '<section class="view collab-view search-view"><header class="collab-header"><span class="eyebrow">工作台</span><h1>全局搜索</h1>'+
    '<p>在有权查看的项目中查找需求、接口、工作项和交付计划。</p></header>'+
    '<section class="collab-panel"><form data-search-form role="search" class="search-form">'+
    '<label>关键词<input type="search" name="q" maxlength="120" required placeholder="例如 登录、/api/users 或任务编号" value="'+esc(query)+'"></label>'+
    '<label>内容类型<select name="kind"><option value="">所有内容</option>'+Object.entries(kinds).map(([key,label])=>
      '<option value="'+key+'"'+(key===kind?' selected':'')+'>'+label+'</option>').join('')+'</select></label>'+
    '<input type="hidden" name="project" value="'+esc(project)+'"><button class="btn btn--primary">搜索</button></form>'+
    (project?'<p><a href="#/search?'+esc(new URLSearchParams({q:query,kind}))+'">在所有项目中搜索</a></p>':'')+
    (error?'<p class="inline-error" role="alert">'+esc(error)+'</p>':'')+
    '<div data-search-results aria-live="polite">'+(loading?skeleton(3):result?
      '<p class="collab-empty">'+(result.total?'找到 '+Number(result.total)+' 条结果':'没有找到相关内容。试试项目名、接口路径或更短的关键词。')+'</p>'+
      (rows.length?'<ul class="collab-list">'+rows.map(item=>'<li><div class="collab-row-main"><a href="'+esc(safeHref(item.href))+'">'+esc(item.title)+'</a>'+
        '<p>'+esc([kinds[item.kind],item.project?.name].filter(Boolean).join(' · '))+'</p>'+
        (item.snippet?'<p class="search-snippet">'+esc(item.snippet)+'</p>':'')+'</div></li>').join('')+'</ul>':'')+
      (result.nextOffset!==null?'<button type="button" class="btn" data-search-more>加载更多</button>':''):
      '<p class="collab-empty">输入关键词开始查找。</p>')+'</div></section></section>';
}

function safeHref(value){return /^#\/(?:p\/p_|ideas\/i_)[0-9a-f]{8}(?:\?|$)/i.test(value)?value:'#/search';}

export async function mountSearch(root,ctx){
  const state={query:ctx.params.get('q')||'',kind:ctx.params.get('kind')||'',project:ctx.params.get('project')||''};
  function render(){
    root.innerHTML=searchHTML(state);
    const form=root.querySelector('[data-search-form]');
    form.onsubmit=event=>{
      event.preventDefault();
      const params=new URLSearchParams(new FormData(form));
      params.set('q',params.get('q').trim());
      for(const key of ['kind','project'])if(!params.get(key))params.delete(key);
      if(location.hash==='#/search?'+params)void search();
      else ctx.navigate('#/search?'+params);
    };
    root.querySelector('[data-search-more]')?.addEventListener('click',async event=>{
      const button=event.target;
      button.disabled=true;
      await search(state.result.nextOffset);
    });
  }
  async function search(offset=0){
    if(!state.query.trim()||state.loading)return;
    state.loading=!offset;state.error='';
    if(!offset)render();
    try{
      const result=await api('/api/v2/workspace/search',{method:'POST',
        body:{q:state.query,kind:state.kind,project:state.project,offset},signal:ctx.signal,timeout:12000});
      if(offset)result.items=[...state.result.items,...result.items];
      state.result=result;
    }catch(e){state.error=e.message;}
    finally{state.loading=false;if(!ctx.signal.aborted)render();}
  }
  render();
  if(state.query)await search();
}
