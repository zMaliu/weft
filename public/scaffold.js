const shaPattern=/^[a-f0-9]{40}$/;

export function openPullTarget(data,number,commit){
  const pr=data.github?.pulls?.find(row=>row.number===number&&row.state==='open');
  if(!pr?.head||!shaPattern.test(pr.headSha||'')||(commit&&commit!==pr.headSha))return null;
  return {pr:pr.number,branch:pr.head,commit:pr.headSha};
}

export function scaffoldDelivery(data){
  const scaffold=data.scaffold;
  if(!data.github||!Number.isSafeInteger(scaffold?.pr)||scaffold.pr<1)return null;
  const expectedUrl='https://github.com/'+data.github.fullName+'/pull/'+scaffold.pr;
  const sameRepository=!scaffold.prUrl||expectedUrl.toLowerCase()===scaffold.prUrl.toLowerCase();
  const target=scaffold.status==='pr_open'&&sameRepository?openPullTarget(data,scaffold.pr):null;
  return {number:scaffold.pr,status:scaffold.status,target,previousRepository:!sameRepository,url:sameRepository&&scaffold.prUrl?expectedUrl:''};
}
