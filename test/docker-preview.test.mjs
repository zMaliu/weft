import assert from 'node:assert/strict';
import {join} from 'node:path';
import test from 'node:test';
import {mkdir,writeFile,symlink,mkdtemp,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {startServer} from '../server/index.mjs';
import {createProject,updateProject} from '../src/v2/store.mjs';
import {runSnapshot} from '../src/v2/checks.mjs';
import {startWorkspacePreview,stopWorkspacePreview} from '../src/v2/preview.mjs';
test('Docker 真机检查和 Web 预览通过隔离转发', {skip:process.env.DOCKER_TEST!=='1'}, async()=>{
  const root=process.env.LOOM_WORKSPACE_DIR;
  const {project}=await createProject({idea:'临时 Web 预览、代理与检查测试'});
  const id=project.id;
  await updateProject(id,doc=>{doc.workspace.enabled=true;});
  const dir=join(root,id);
  await mkdir(dir);
  const stub='placeholder-for-filter-test';
  await writeFile(join(dir,'package.json'),JSON.stringify({name:'weft-smoke',version:'1.0.0',scripts:{start:'node index.mjs',test:'node check.mjs',postinstall:'node -e "process.exit(1)"'}}));
  await writeFile(join(dir,'index.mjs'),"import {createServer} from 'node:http';createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/html','Set-Cookie':'fixture=1'});res.end('<h1>Weft test Web page</h1>');}).listen(Number(process.env.PORT),process.env.HOST);");
  await writeFile(join(dir,'check.mjs'),"import assert from 'node:assert/strict';import {existsSync} from 'node:fs';assert.equal(existsSync('.env.fixture'),false);assert.equal(existsSync('link'),false);console.log('candidate checked');");
  await writeFile(join(dir,'.env.fixture'),stub);
  await symlink(join(dir,'.env.fixture'),join(dir,'link'));
  const check=await runSnapshot(dir,{branch:'main',command:'npm test'});
  assert.equal(check.status,'passed');
  assert.match(check.outputTail,/candidate checked/);
  process.env.PORT='0';
  const server=startServer();
  await once(server,'listening');
  try{
    const running=await startWorkspacePreview(id);
    assert.equal(running.running,true);
    const base='http://127.0.0.1:'+server.address().port;
    const page=await fetch(base+running.url);
    assert.equal(page.status,200);
    assert.equal(page.headers.has('set-cookie'),false);
    assert.match(page.headers.get('content-security-policy'),/sandbox allow-scripts/);
    assert.match(await page.text(),/Weft test Web page/);
    for(const method of ['POST','PUT','PATCH','DELETE']){
      assert.equal((await fetch(base+running.url,{method})).status,405);
      assert.equal((await fetch(base+running.url.replace('/p/','/api/v2/project/workspace/preview/'),{method})).status,405);
    }
    assert.equal((await fetch(base+running.url,{method:'HEAD'})).status,200);
    assert.equal((await fetch(base+running.url,{method:'OPTIONS'})).status,204);
  }finally{
    await stopWorkspacePreview(id);
    server.closeAllConnections();await new Promise(r=>server.close(r));
  }
});

test('更新 Git 分支后重启 Docker 预览，提交号与页面同时更新',{skip:process.env.DOCKER_TEST!=='1'},async()=>{
  const root=await mkdtemp(join(tmpdir(),'weft-preview-git-'));
  const {project}=await createProject({idea:'测试 Web 预览同步分支的实际提交'});
  const remote=join(root,'remote');
  const checkout=join(process.env.LOOM_WORKSPACE_DIR,project.id);
  const git=(...args)=>execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  let server;
  const savedToken=process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN='test-local-checkout';
  try{
    await mkdir(remote);
    git('-C',remote,'init','--initial-branch=main');
    await writeFile(join(remote,'package.json'),JSON.stringify({name:'fixture',scripts:{start:'node app.mjs'}}));
    async function commit(label){
      await writeFile(join(remote,'app.mjs'),"import {createServer} from 'node:http';createServer((req,res)=>res.end("+JSON.stringify(label)+")).listen(Number(process.env.PORT),process.env.HOST);");
      git('-C',remote,'add','.');
      git('-C',remote,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m',label);
      return git('-C',remote,'rev-parse','HEAD');
    }
    const first=await commit('First revision');
    git('clone','--no-local',remote,checkout);
    process.env.PORT='0';
    server=startServer();
    await once(server,'listening');
    const base='http://127.0.0.1:'+server.address().port;
    await updateProject(project.id,doc=>{doc.workspace.enabled=true;doc.workspace.branch='main';});
    const previewPath='/api/v2/project/workspace/preview';
    async function start(options={}){
      const response=await fetch(base+previewPath,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({project:project.id,...options})});
      assert.equal(response.status,200);
      return (await response.json()).preview;
    }
    const preview=await start();
    assert.equal(preview.commit,first);
    assert.equal(await fetch(base+preview.url).then(r=>r.text()),'First revision');
    const latest=await commit('Second revision');
    assert.equal(await fetch(base+preview.url).then(r=>r.text()),'First revision');
    const updated=await start({replace:true});
    assert.equal(updated.commit,latest);
    assert.equal(await fetch(base+updated.url).then(r=>r.text()),'Second revision');
    assert.equal((await fetch(base+preview.url)).status,403);
    assert.equal((await fetch(base+'/api/v2/project/archive',{method:'POST',body:JSON.stringify({id:project.id})})).status,200);
    assert.equal((await fetch(base+updated.url)).status,404);
  }finally{
    if(savedToken===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=savedToken;
    await stopWorkspacePreview(project.id);
    if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
    await rm(root,{recursive:true,force:true});
  }
});
