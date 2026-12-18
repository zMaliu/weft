// Preview only ordinary reply text. If a possible credential starts, wait
// for the complete reply and its existing redaction before displaying more.
// Keep partial markers across chunks so a split key cannot leak by streaming.
const markers=['sk-','ghp_','gho_','ghu_','ghs_','ghr_','github_pat_','akia','bearer',
  'authorization','password','api_key','api-key','apikey','token','-----begin'];
const limit=12000;

export function replyPreview(emit){
  let suffix='',queued='',size=0,timer,stopped=false;
  const flush=()=>{
    timer=undefined;
    if(queued){const text=queued;queued='';emit(text);}
  };
  return {push(chunk){
    if(stopped||!chunk||size>=limit)return;
    const next=suffix+chunk;
    const lower=next.replace(/[A-Z]/g,c=>c.toLowerCase());
    const first=markers.reduce((end,marker)=>{
      const pos=lower.indexOf(marker);
      return pos<0?end:Math.min(pos,end);
    },next.length);
    let through=first;
    if(first<next.length){stopped=true;suffix='';}
    else{
      for(const marker of markers){
        for(let n=Math.min(next.length,marker.length-1);n>0;n--){
          if(lower.endsWith(marker.slice(0,n))){through=Math.min(through,next.length-n);break;}
        }
      }
      suffix=next.slice(through);
    }
    const text=next.slice(0,Math.min(through,limit-size));
    if(text){queued+=text;size+=text.length;timer??=setTimeout(flush,70);}
  },close(){
    clearTimeout(timer);
    queued='';suffix='';stopped=true;
  }};
}
