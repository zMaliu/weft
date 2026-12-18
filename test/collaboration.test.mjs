import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {startServer} from '../server/index.mjs';
import {createProject,updateProject,readProject} from '../src/v2/store.mjs';
import {githubSessionCookie} from '../src/v2/auth.mjs';
import {collaborationHTML} from '../public/collaboration.js';
import {roadmapHTML} from '../public/roadmap.js';
import {ensureThread,put} from '../server/agent/engine.mjs';

test('协作总览仅汇总可见项目，分工与收件箱按当前成员区分',async()=>{
  process.env.LOOM_GITHUB_ADMIN_LOGIN='owner-login';
  process.env.LOOM_GITHUB_OAUTH_CLIENT_ID='fixture-app';
  process.env.LOOM_GITHUB_OAUTH_CLIENT_SECRET='fixture-secret';
  process.env.PORT='0';
  const owner={id:101,login:'owner-login'};
  const member={id:102,login:'member-login'};
  const stranger={id:103,login:'other-login'};
  const when='2026-12-14T10:00:00Z';
  const after='2026-12-14T11:00:00Z';
  const create=async(name,canSee,archived=false)=>{
    const initial=await createProject({idea:'需要隔离验证跨项目协作总览',name,actor:owner});
    const id=initial.project.id;
    await updateProject(id,d=>{
      if(canSee)d.team.members.push({name:'成员甲',...member,githubId:member.id});
      d.project.archived=archived;
      d.framework.modules=[{id:'M1',name:'预览'}];
      d.framework.tasks=[
        {id:'T1',module:'M1',title:'分配给成员',status:'blocked',due:'2026-01-01',assignee:'成员甲',blocker:'待确认接口',dependsOn:['T2'],release:'web-1'},
        {id:'T2',module:'M1',title:'成员未分配',status:'todo',assignee:owner.login,release:'web-1'},
        {id:'T3',module:'M1',title:'已结束',status:'done',assignee:member.login},
      ];
    });
    await updateProject(id,d=>{d.board={activity:[
      {id:'older',task:'T1',at:when,actor:owner.login,text:'请查看验收标准',mentions:[member.login]},
      {id:'newer',task:'T1',at:after,actor:owner.login,text:'请先核对接口',mentions:[member.login]},
      {id:'hidden',task:'T2',at:after,actor:member.login,text:'这条只提醒负责人',mentions:[owner.login]},
    ],read:{},plans:[{kind:'release',name:'web-1',target:'2026-12-30',status:'active'}]};});
    return id;
  };
  const shared=await create('共同项目',true);
  const privateId=await create('负责人私有项目',false);
  await create('已归档项目',true,true);
  const thread=await ensureThread(await readProject(shared));
  const run={id:'r_12345678',threadId:thread.id,actor:owner,status:'waiting_approval',pending:{id:'ap_12345678'}};
  await put('runs',run);
  await put('pending',{id:run.pending.id,status:'pending',expiresAt:new Date(Date.now()+3600000).toISOString()});
  await put('threads',{...thread,activeRunId:run.id});
  const server=startServer();await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+'/api/v2/workspace/collaboration';
  const cookies=user=>user?{cookie:githubSessionCookie({headers:{},socket:{}},user).split(';')[0]}:{};
  const get=(u,query='')=>fetch(base+query,{headers:cookies(u)});
  const mark=(u,project,event)=>fetch(base+'/read',{method:'POST',headers:{...cookies(u),'Content-Type':'application/json'},
    body:JSON.stringify({project,event})});
  try{
    assert.equal((await get(null)).status,401);
    const data=await get(member).then(r=>r.json());
    assert.equal(data.personal,true);
    assert.deepEqual(data.projects.map(p=>p.id),[shared]);
    assert.deepEqual(data.work.map(t=>t.id),['T1']);
    assert.equal(data.work[0].dependencies,1);
    assert.deepEqual(data.mentions.map(m=>m.id),['newer','older']);
    assert.equal(data.totals.unread,2);
    assert.equal(data.totals.agent,0);
    assert.equal(data.totals.overdue,1);
    assert.equal(data.plans[0].total,2);
    assert.equal(data.totals.done,1);
    assert.ok(!JSON.stringify(data).includes('负责人私有项目'));
    assert.deepEqual((await get(member,'?project='+privateId).then(r=>r.json())).work,[]);
    assert.deepEqual((await get(stranger).then(r=>r.json())).projects,[]);
    assert.equal((await mark(member,privateId,'older')).status,403);
    assert.equal((await mark(member,shared,'hidden')).status,404);
    assert.equal((await mark(member,shared,'older')).status,200);
    const ready=await get(member).then(r=>r.json());
    assert.deepEqual(ready.mentions.map(m=>m.unread),[true,false]);
    assert.equal((await readProject(shared)).board.read[member.login],when);
    const manager=await get(owner).then(r=>r.json());
    assert.equal(manager.totals.unread,2);
    assert.deepEqual(manager.agent.map(({project,status})=>[project.id,status]),[[shared,'waiting_approval']]);
    assert.equal(manager.projects.length,2);
    assert.match(collaborationHTML(ready,'work'),/view=board&amp;task=T1/);
    assert.match(collaborationHTML(ready,'plans'),/view=board&amp;plan=/);
    const roadmap=collaborationHTML({...ready,day:'2026-12-18'},'roadmap');
    assert.match(roadmap,/交付路线图/);
    assert.match(roadmap,/web-1/);
    assert.doesNotMatch(roadmap,/负责人私有项目|已归档项目/);
    assert.match(collaborationHTML(ready,'mentions'),/读到此处/);
    assert.match(collaborationHTML(manager,'mentions'),/有操作待批准/);
    await put('runs',{...run,actor:member,status:'waiting_user'});
    const question=await get(member).then(r=>r.json());
    assert.equal(question.agent[0].status,'waiting_user');
  }finally{
    server.closeAllConnections();await new Promise(r=>server.close(r));
    for(const key of ['LOOM_GITHUB_ADMIN_LOGIN','LOOM_GITHUB_OAUTH_CLIENT_ID','LOOM_GITHUB_OAUTH_CLIENT_SECRET','PORT'])delete process.env[key];
  }
});

test('交付路线图按日期切换，覆盖跨月、单日截止和未排期计划',()=>{
  const plan={project:{id:'p_fixture',name:'示例团队'},kind:'milestone',label:'里程碑',total:3,done:1,status:'active'};
  const rows=[
    {...plan,name:'跨月交付',start:'2026-11-02',target:'2027-01-10'},
    {...plan,name:'已逾期计划',target:'2026-12-10',overdue:true},
    {...plan,name:'下个窗口',target:'2027-03-09'},
    {...plan,name:'未定排期'},
  ];
  const now=roadmapHTML(rows,'2026-12-18');
  assert.match(now,/2026\/12/);
  assert.match(now,/跨月交付/);
  assert.match(now,/roadmap-bar late/);
  assert.match(now,/未排期 1 项/);
  assert.doesNotMatch(now,/下个窗口/);
  const next=roadmapHTML(rows,'2026-12-18',1);
  assert.match(next,/2027\/3/);
  assert.match(next,/下个窗口/);
  assert.doesNotMatch(next,/跨月交付/);
});
