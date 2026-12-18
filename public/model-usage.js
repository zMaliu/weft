import {esc} from './lib.js';

const amount=v=>Number(v||0).toLocaleString();
const money=(n,currency)=>currency+' '+(Number(n)/1e9).toLocaleString(undefined,{maximumFractionDigits:6});
const costOf=cost=>{
  const priced=Object.entries(cost?.nanoByCurrency||{}).map(([currency,n])=>money(n,currency)).join(' · ');
  return esc(priced||'—')+(cost?.unpricedCalls?' <small>'+amount(cost.unpricedCalls)+' 次未计价</small>':'');
};
export function modelUsageOverview(data){
  const today=data.days[0];
  const total=data.days.reduce((sum,day)=>sum+day.totalTokens,0);
  const max=Math.max(1,...data.days.map(d=>d.totalTokens));
  const scopeLink=row=>{
    if(!row.available)return esc(row.name);
    const page=/^p_[a-f0-9]{8}$/.test(row.scope)?'p':/^i_[a-f0-9]{8}$/.test(row.scope)?'ideas':'';
    return page?'<a href="#/'+page+'/'+encodeURIComponent(row.scope)+'">'+esc(row.name)+'</a>':esc(row.name);
  };
  return '<div class="board-metrics"><span>今天 <strong>'+amount(today.totalTokens)+' Token</strong></span><span>最近 '+data.length+
    ' 天 <strong>'+amount(total)+' Token</strong></span><span>全站每日上限 <strong>'+(data.limit?amount(data.limit)+' Token':'未设置')+
    '</strong></span><span>今日估算 <strong>'+costOf(today.cost)+'</strong></span></div>'+
    '<p class="settings-note">'+(data.pricingConfigured?'费用按调用时配置的价格估算。':'当前未配置价格，历史已计价记录仍会保留。')+
    ' 未收到完整用量、缺少适用价格或升级前的调用可能未计价。估算仅供管理参考。</p>'+
    (total?'<details><summary>每日用量（UTC）</summary><ol class="board-history">'+data.days.slice().reverse().map(day=>
      '<li><time datetime="'+esc(day.day)+'">'+esc(day.day)+'</time><progress aria-label="'+esc(day.day)+' Token 用量" max="'+max+'" value="'+day.totalTokens+'"></progress>'+
      '<span>'+amount(day.totalTokens)+' Token</span></li>').join('')+'</ol></details>':'')+
    (data.scopes.length?'<div class="usage-table"><table><caption>按项目和想法汇总</caption><thead><tr><th scope="col">来源</th><th scope="col">Token</th><th scope="col">调用</th><th scope="col">估算费用</th></tr></thead><tbody>'+
      data.scopes.map(row=>'<tr><th scope="row">'+scopeLink(row)+'</th><td>'+amount(row.totalTokens)+'</td><td>'+amount(row.calls)+
      (row.unreportedCalls?' <small>含 '+amount(row.unreportedCalls)+' 次未报告</small>':'')+
      '</td><td>'+costOf(row.cost)+(row.legacyTokens?' <small>含旧版汇总</small>':'')+'</td></tr>').join('')+
      '</tbody></table></div>'+(data.scopeCount>data.scopes.length?'<p>显示 Token 用量最高的 '+data.scopes.length+' 个来源。</p>':''):
      '<p>所选日期内暂无模型调用记录。</p>');
}
