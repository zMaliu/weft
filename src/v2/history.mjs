import { mkdir, readFile, writeFile, rename, readdir, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ARTIFACTS } from './delivery.mjs';

export async function atomic(file, data) {
  await mkdir(dirname(file), {recursive:true, mode:0o700});
  const tmp=file+'.'+randomUUID();
  try {
    await writeFile(tmp,typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data)+'\n',{mode:0o600,flag:'wx'});
    await rename(tmp,file);
  } finally { await rm(tmp,{force:true}); }
}

export function design(doc) {
  return Object.fromEntries(Object.entries(ARTIFACTS).map(([key,read])=>[key,read(doc)]));
}

export async function snapshot(root, doc) {
  const rev=doc.delivery?.rev || 0;
  const dir=join(root,'history',doc.project.id);
  await atomic(join(dir,rev+'.json'),{rev,at:doc.project.updatedAt,values:design(doc)});
  const expired=(await readdir(dir)).filter(f=>/^\d+\.json$/.test(f)).sort((a,b)=>parseInt(b)-parseInt(a)).slice(100);
  await Promise.all(expired.map(f=>rm(join(dir,f),{force:true})));
}

export async function backup(root, doc, reason='daily') {
  const dir=join(root,'backups',doc.project.id);
  const day=new Date().toISOString().slice(0,10);
  const name=reason==='daily'?day+'.json':day+'-'+randomUUID()+'.json';
  await mkdir(dir,{recursive:true,mode:0o700});
  try { await writeFile(join(dir,name),JSON.stringify(doc),{mode:0o600,flag:'wx'}); }
  catch(e){ if(e.code!=='EEXIST') throw e; return; }
  const expired=(await readdir(dir)).filter(f=>/^\d{4}-\d\d-\d\d\.json$/.test(f)).sort().reverse().slice(14);
  await Promise.all(expired.map(f=>rm(join(dir,f),{force:true})));
}

export async function getSnapshot(root, doc, rev) {
  if(!Number.isSafeInteger(rev)||rev<0) return null;
  if(rev===(doc.delivery?.rev||0)) return {rev,at:doc.project.updatedAt,values:design(doc)};
  try { return JSON.parse(await readFile(join(root,'history',doc.project.id,rev+'.json'),'utf8')); }
  catch(e){ if(e.code==='ENOENT') return null; throw e; }
}
