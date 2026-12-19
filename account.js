'use strict';
const {execFile}=require('node:child_process');
const {cli}=require('./agent');

function parseStatus(code,out='') {
  if(code===1)return {kind:'signedOut'};
  if(code!==0)return {kind:'unknown'};
  const match=/^Signed in as ([^\s<>]+@[^\s<>]+) \(Google OAuth\)\.\s*$/.exec(out);
  return match?{kind:'signedIn',email:match[1]}:{kind:'unknown'};
}

function formatReset(raw) {
  if(!raw)return '';
  const ms=Date.parse(String(raw));
  if(!Number.isFinite(ms))return '';
  const d=new Date(ms);
  return `${d.getMonth()+1}/${d.getDate()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
}

function parseUsage(code,out='') {
  if(code!==0||!out)return [];
  let data;
  try{data=JSON.parse(out);}catch{return [];}
  if(data?.status!=='SUCCESS')return [];
  const groups=data?.command?.data?.groups;
  if(!Array.isArray(groups)||!groups.length)return [];
  const group=groups.find(g=>/gemini/i.test(String(g?.name||'')))||groups[0];
  const buckets=Array.isArray(group?.buckets)?group.buckets:[];
  const items=[];
  for(const b of buckets){
    const frac=Number(b?.remaining_fraction);
    if(!Number.isFinite(frac))continue;
    const clamped=Math.max(0,Math.min(1,frac));
    const remaining=Math.round(clamped*100);
    const used=Math.max(0,Math.min(100,100-remaining));
    const win=String(b?.window||'');
    const label=win==='weekly'?'週間':win==='5h'?'5時間':String(b?.name||win||'利用枠').slice(0,24);
    const reset=formatReset(b?.reset_time);
    const detail=`残り ${remaining}%`+(reset?` · リセット ${reset}`:'');
    items.push({label,percent:used,remaining,detail});
  }
  return items;
}

function mask(email){const [name,host]=email.split('@');return name.slice(0,2)+'…@'+host.slice(0,2)+'…';}
function run(args,invoke=execFile){return new Promise(resolve=>{
  try{invoke(cli(),args,{windowsHide:true,shell:false,timeout:20000,maxBuffer:65536},(error,stdout)=>{
    resolve({code:error?(typeof error.code==='number'?error.code:-1):0,out:stdout||''});
  });}catch{resolve({code:-1,out:''});}
});}
async function status(){const r=await run(['login','--status']);return parseStatus(r.code,r.out);}
async function usage(invoke=execFile){const r=await run(['usage','--json'],invoke);return parseUsage(r.code,r.out);}
function hasWork(tabs){return [...tabs].some(t=>t.state.busy||t.state.permission||t.state.queue?.length);}
module.exports={parseStatus,parseUsage,formatReset,mask,run,status,usage,hasWork};
