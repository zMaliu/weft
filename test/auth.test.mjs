import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { githubSession, githubSessionCookie,requestIdentity,sessionStatus } from '../src/v2/auth.mjs';
import {createHmac,randomBytes} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {once} from 'node:events';
import {startServer} from '../server/index.mjs';
import {createProject,updateProject} from '../src/v2/store.mjs';

test('OAuth session 接受 GitHub 合法的数字与连字符登录名', () => {
  process.env.LOOM_GITHUB_OAUTH_CLIENT_ID = 'fixture-client';
  process.env.LOOM_GITHUB_OAUTH_CLIENT_SECRET = 'fixture-secret';
  const cookie = githubSessionCookie({ headers: {}, socket: {} }, { id: 42, login: '123-bot', name: 'Fixture' }).split(';')[0];
  assert.deepEqual(githubSession({ headers: { cookie } }), { id: 42, login: '123-bot', name: 'Fixture' });
  delete process.env.LOOM_GITHUB_OAUTH_CLIENT_ID;
  delete process.env.LOOM_GITHUB_OAUTH_CLIENT_SECRET;
});

test('双登录校验门户签名和有效期，并优先使用已登录的 GitHub 账号', async()=>{
  const file=join(process.env.LOOM_FS_ROOT,'portal-session-fixture');
  const key=randomBytes(32);
  await writeFile(file,key.toString('hex'),{mode:0o600});
  const env={LOOM_AUTH_MODE:'hybrid',LOOM_PORTAL_SESSION_KEY_FILE:file,LOOM_PORTAL_LOGIN:'portal-owner',
    LOOM_GITHUB_ADMIN_LOGIN:'repo-owner',LOOM_GITHUB_OAUTH_CLIENT_ID:'fixture-client',LOOM_GITHUB_OAUTH_CLIENT_SECRET:'fixture-secret'};
  Object.assign(process.env,env);
  const cookie=(name,at)=>{
    const value=Buffer.from(name+'|'+at);
    return 'mlserver_session='+value.toString('base64url')+'.'+createHmac('sha256',key).update(value).digest('hex');
  };
  try{
    const good=cookie('portal-owner',Math.floor(Date.now()/1000)+60);
    const request=value=>({headers:{cookie:value},socket:{}});
    assert.equal((await requestIdentity(request(good))).login,'repo-owner');
    assert.equal(await requestIdentity(request(good+'a')),null);
    assert.equal(await requestIdentity(request(cookie('wrong',Math.floor(Date.now()/1000)+60))),null);
    assert.equal(await requestIdentity(request(cookie('portal-owner',100))),null);
    assert.equal((await sessionStatus(request(''))).authenticated,false);
    const github=githubSessionCookie(request(''),{id:92,login:'member',name:'Member'}).split(';')[0];
    assert.equal((await requestIdentity(request(good+'; '+github))).login,'member');
  }finally{for(const k of Object.keys(env))delete process.env[k];}
});

test('双登录 HTTP：门户管理员可读自己的项目，GitHub 成员仍按项目授权',async()=>{
  const file=join(process.env.LOOM_FS_ROOT,'portal-http-fixture');
  const key=randomBytes(32);
  await writeFile(file,key.toString('hex'),{mode:0o600});
  const settings={PORT:'0',LOOM_AUTH_MODE:'hybrid',LOOM_PORTAL_SESSION_KEY_FILE:file,LOOM_PORTAL_LOGIN:'portal-owner',
    LOOM_GITHUB_ADMIN_LOGIN:'repo-owner',LOOM_GITHUB_OAUTH_CLIENT_ID:'fixture-client',LOOM_GITHUB_OAUTH_CLIENT_SECRET:'fixture-secret'};
  const prior=Object.fromEntries(Object.keys(settings).map(k=>[k,process.env[k]]));
  const original=globalThis.fetch;
  Object.assign(process.env,settings);
  const doc=await createProject({idea:'用合成测试验证同一个项目授权',actor:{id:17,login:'repo-owner'}});
  const other=await createProject({idea:'另一个独立的项目不向成员开放',actor:{id:17,login:'repo-owner'}});
  const project=doc.project.id;
  await updateProject(project,d=>{
    d.framework.modules=[{id:'M1',name:'团队开发'}];
    d.framework.tasks=[{id:'T1',title:'项目交付',module:'M1'}];
    d.team.members.push({name:'成员',login:'member',githubId:21,editTasks:['M1']});
  });
  const value=Buffer.from('portal-owner|'+(Math.floor(Date.now()/1000)+60));
  const portal='mlserver_session='+value.toString('base64url')+'.'+createHmac('sha256',key).update(value).digest('hex');
  globalThis.fetch=(url,opts)=>{
    if(String(url)==='https://github.com/login/oauth/access_token')return Promise.resolve(Response.json({access_token:'mock-only'}));
    if(String(url)==='https://api.github.com/user')return Promise.resolve(Response.json({id:21,login:'member',name:'成员'}));
    return original(url,opts);
  };
  const server=startServer();await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const api=(path,{cookie,body,method=body?'PATCH':'GET',...extra}={})=>fetch(base+path,{method,redirect:'manual',
    headers:{...(cookie?{cookie}:{}),...(body?{'Content-Type':'application/json'}:{}),...extra},...(body?{body:JSON.stringify(body)}:{})});
  try{
    const home='/api/v2/home',status='/api/v2/auth/status',board='/api/v2/project/board';
    assert.equal((await api(home,{'X-Forwarded-User':'repo-owner'})).status,401);
    assert.equal((await api(home,{cookie:portal+'a'})).status,401);
    const portalStatus=await api(status,{cookie:portal}).then(r=>r.json());
    assert.equal(portalStatus.user.provider,'portal');
    assert.equal(portalStatus.workspaceAdmin,true);
    assert.ok(portalStatus.portalLogout.endsWith('/logout'));
    assert.equal((await api(home,{cookie:portal}).then(r=>r.json())).projects.length,2);
    assert.equal((await api('/api/v2/project?id='+project,{cookie:portal}).then(r=>r.json())).access.role,'owner');
    const start=await api('/api/v2/auth/github/start?next=%23%2F');
    const state=new URL(start.headers.get('location')).searchParams.get('state');
    const stateCookie=start.headers.get('set-cookie').split(';')[0];
    const cb='/api/v2/auth/github/callback?code=fixture&state=';
    assert.equal((await api(cb+'bad',{cookie:stateCookie})).headers.get('location'),'/?login_error=state');
    const authenticated=await api(cb+encodeURIComponent(state),{cookie:stateCookie});
    assert.equal(authenticated.headers.get('location'),'/#/');
    const github=authenticated.headers.getSetCookie().find(c=>c.startsWith('weft_github_session=')).split(';')[0];
    const cookie=portal+'; '+github;
    assert.equal((await api(status,{cookie}).then(r=>r.json())).user.provider,'github');
    assert.equal((await api(home,{cookie}).then(r=>r.json())).projects.length,1);
    assert.equal((await api(board+'?project='+other.project.id,{cookie})).status,403);
    assert.equal((await api('/api/v2/agent/threads/t_'+other.project.id.slice(2),{cookie})).status,403);
    assert.equal((await api('/api/v2/settings/model-usage',{cookie})).status,403);
    assert.equal((await api('/api/v2/settings/model-usage',{cookie:portal})).status,200);
    const usageOverview='/api/v2/settings/model-usage/overview?days=7';
    assert.equal((await api(usageOverview)).status,401);
    assert.equal((await api(usageOverview,{cookie})).status,403);
    const report=await api(usageOverview,{cookie:portal});
    assert.equal(report.status,200);
    assert.equal((await report.json()).days.length,7);
    assert.equal((await api('/api/v2/settings/model-usage/overview?days=1000',{cookie:portal})).status,422);
    assert.equal((await api('/api/v2/agent/threads/t_'+project.slice(2),{cookie}).then(r=>r.json())).modelUsage.today.totalTokens,0);
    const saved=await api(board+'?project='+project,{cookie}).then(r=>r.json());
    assert.equal((await api(board,{cookie,body:{project,expectedRev:saved.rev,items:[{id:'T1',title:'成员修改'}]}})).status,200);
    assert.equal((await api(board,{cookie,body:{project,expectedRev:saved.rev+1,expectedBoardRev:0,plan:{kind:'sprint',name:'迭代'}}})).status,403);
    const ended=await api('/api/v2/auth/logout',{cookie,method:'POST'});
    assert.equal(ended.status,204);
    assert.ok(ended.headers.getSetCookie().some(c=>c.startsWith('weft_github_session=;')));
  }finally{
    globalThis.fetch=original;
    for(const [k,v] of Object.entries(prior)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
    server.closeAllConnections();await new Promise(r=>server.close(r));
  }
});
