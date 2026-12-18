import {lstat,mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {isSensitivePreviewPath} from './preview.mjs';
import {githubError} from './github.mjs';

const forbidden=/^\.(?:git|github|gitmodules|npmrc|yarnrc(?:\.yml)?|ssh|netrc|pypirc|env.*)$/i;
export function assertCandidatePath(path){
  if(typeof path!=='string'||!path||path.length>500||/[\\:\0]/.test(path)||
    path.split('/').some(p=>!p||p==='.'||p==='..'||forbidden.test(p)||p==='node_modules')||isSensitivePreviewPath(path))
    throw githubError(422,'生成文件包含不允许的路径');
}
export async function applyCandidate(root,files){
  for(const file of files){
    assertCandidatePath(file.path);
    const segments=file.path.split('/');
    let target=root;
    for(let i=0;i<segments.length;i++){
      target=join(target,segments[i]);
      const info=await lstat(target).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
      const last=i===segments.length-1;
      if(info&&(info.isSymbolicLink()||(last?!info.isFile()||info.nlink>1:!info.isDirectory())))throw githubError(422,'生成文件不能覆盖链接或特殊文件');
      if(!last&&!info)await mkdir(target);
    }
    await writeFile(target,file.content,'utf8');
  }
  return files;
}
