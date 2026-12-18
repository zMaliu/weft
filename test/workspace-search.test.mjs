import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {startServer} from '../server/index.mjs';
import {createIdea,createProject,updateProject} from '../src/v2/store.mjs';
import {githubSessionCookie} from '../src/v2/auth.mjs';
import {searchHTML} from '../public/search.js';
import {searchWorkspace} from '../src/v2/search.mjs';

test('跨项目搜索按协作者隔离，结果可按产物筛选并定位工作项',async()=>{
  Object.assign(process.env,{PORT:'0',LOOM_GITHUB_ADMIN_LOGIN:'owner-search',LOOM_GITHUB_OAUTH_CLIENT_ID:'fixture-app',LOOM_GITHUB_OAUTH_CLIENT_SECRET:'fixture-secret'});
  const owner={id:51,login:'owner-search'},member={id:52,login:'member-search'};
  const create=async(name,shared,archived)=>{
    const {project}=await createProject({idea:'验证上线期间的全文搜索隔离',name,actor:owner,step:'progress'});
    return updateProject(project.id,d=>{
      if(shared)d.team.members.push({githubId:member.id,login:member.login,name:'测试成员'});
      if(archived)d.project.archived=true;
      d.clarify.summary={goal:'搜索雷达',inScope:['支持中文查询']};
      d.framework.modules=[{id:'M1',name:'查询模块',responsibility:'聚合索引'}];
      d.framework.tasks=[{id:'T1',module:'M1',title:'修复搜索雷达',note:'联调结果页',acceptance:['支持中文查询']}];
      d.framework.interfaces=[{id:'I1',module:'M1',name:'索引查询',path:'/api/lookup',method:'GET'}];
      d.architecture.decisions=[{question:'怎么更新索引',choice:'读取最新产物'}];
    });
  };
  const shared=await create('共享搜索项目',true,false);
  const privateDoc=await create('负责人专属',false,false);
  await create('已归档的搜索项目',true,true);
  await createIdea({idea:'验证搜索雷达能否找到想法',name:'想法雷达'});
  const server=startServer();
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+'/api/v2/workspace/search';
  const get=(actor,params)=>fetch(base,{method:'POST',headers:{'Content-Type':'application/json',
    ...(actor?{cookie:githubSessionCookie({headers:{},socket:{}},actor).split(';')[0]}:{})},body:JSON.stringify(params)});
  try{
    assert.equal((await get(null,{q:'雷达'})).status,401);
    const data=await get(member,{q:'雷达'}).then(r=>r.json());
    assert.equal(data.total,2);
    assert.ok(data.items.every(x=>x.project.id===shared.project.id));
    assert.match(searchHTML({query:'雷达',result:data}),/view=board&amp;task=T1/);
    assert.doesNotMatch(JSON.stringify(data),/负责人专属|已归档|想法雷达/);
    const ownerData=await get(owner,{q:'雷达'}).then(r=>r.json());
    assert.equal(ownerData.total,5);
    assert.ok(ownerData.items.some(x=>x.kind==='idea'&&x.href.startsWith('#/ideas/')));
    const exact=await get(member,{q:'ＧＥＴ /api/LOOKUP',kind:'interface',project:shared.project.id}).then(r=>r.json());
    assert.equal(exact.total,1);
    assert.equal(exact.items[0].href,'#/p/'+shared.project.id+'?step=architecture');
    assert.equal((await get(member,{q:'雷达',project:privateDoc.project.id})).status,403);
    assert.equal((await get(member,{q:'x'.repeat(121)})).status,422);
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});

test('搜索分页、默认排序和结果展示一致',()=>{
  const ideas=Array.from({length:31},(_,i)=>({id:'i_'+i.toString(16).padStart(8,'0'),name:'查询 '+i,idea:'查询工作台'}));
  const first=searchWorkspace([],ideas,{query:'查询',offset:0});
  assert.equal(first.total,31);
  assert.equal(first.items.length,24);
  const second=searchWorkspace([],ideas,{query:'查询',offset:first.nextOffset});
  assert.equal(second.items.length,7);
  assert.equal(second.nextOffset,null);
  assert.equal(new Set([...first.items,...second.items].map(x=>x.href)).size,31);
  assert.match(searchHTML({query:'<input>',result:{items:[{kind:'task',title:'<word>',href:'#/p/p_12345678'}],nextOffset:null,total:1}}),/&lt;word&gt;/);
});
