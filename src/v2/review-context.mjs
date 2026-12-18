import {safeText} from './redact.mjs';
import {isSensitivePreviewPath} from './preview.mjs';

export function reviewContext(files,limit) {
  const filenames=[];
  let diff='',partial=false;
  for(const file of files) {
    const {filename}=file;
    const patch=typeof file.patch==='string'?file.patch.trim():'';
    if(!filename||!patch||isSensitivePreviewPath(filename)||safeText(filename)!==filename||
      /[\x00-\x1f\x7f]/.test(filename)||!['added','removed','modified','renamed','copied','changed','unchanged'].includes(file.status)) {
      partial=true;
      continue;
    }
    const header='### '+filename+' ('+file.status+', +'+Number(file.additions||0)+' -'+Number(file.deletions||0)+')\n';
    const remaining=limit-diff.length-header.length-(diff?2:0);
    if(remaining<1){partial=true;break;}
    const redacted=safeText(patch,50000);
    const clip=redacted.slice(0,remaining);
    if(!clip.trim()){partial=true;break;}
    diff+=(diff?'\n\n':'')+header+clip;
    filenames.push(filename);
    if(file.truncated||clip!==patch)partial=true;
  }
  return {filenames,diff,partial};
}
