'use strict';
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');

const AUDIT_MAX_BYTES=512*1024;
const AUDIT_KEEP_LINES=500;

function auditLogPath(customPath){
  if(customPath)return customPath;
  const base=process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local');
  return path.join(base,'GeminiTabs','queue-audit.jsonl');
}

function cleanText(value){
  return String(value??'').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim();
}

function normalizeText(value){
  return String(value??'').replace(/\r\n?/g,'\n').replace(/[ \t]+/g,' ').trim();
}

function textHash(value){
  const norm=normalizeText(value);
  if(!norm)return '';
  return createHash('sha256').update(norm,'utf8').digest('hex').slice(0,16);
}

function audit(entry,customPath){
  try{
    if(!entry||typeof entry!=='object')return false;
    const file=auditLogPath(customPath);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    const norm=normalizeText(entry.text||'');
    const row={
      at:entry.at||new Date().toISOString(),
      event:String(entry.event||'unknown').slice(0,40),
      sessionId:typeof entry.sessionId==='string'?entry.sessionId.slice(0,80):'',
      messageId:typeof entry.messageId==='string'?entry.messageId.slice(0,80):'',
      reason:typeof entry.reason==='string'?cleanText(entry.reason).slice(0,160):'',
      textHash:entry.textHash||textHash(norm),
      length:Number.isFinite(entry.length)?entry.length:norm.length,
      preview:typeof entry.preview==='string'?cleanText(entry.preview).slice(0,80):cleanText(norm).slice(0,80)
    };
    fs.appendFileSync(file,JSON.stringify(row)+'\n','utf8');
    try{
      const st=fs.statSync(file);
      if(st.size>AUDIT_MAX_BYTES){
        const lines=fs.readFileSync(file,'utf8').split(/\r?\n/).filter(Boolean);
        const keep=lines.slice(-AUDIT_KEEP_LINES).join('\n')+'\n';
        const tmp=file+'.'+process.pid+'.tmp';
        fs.writeFileSync(tmp,keep,'utf8');
        fs.renameSync(tmp,file);
      }
    }catch{/* Best-effort rotation. */}
    return true;
  }catch{return false;}
}

function readAudit(customPath,limit=300){
  try{
    const file=auditLogPath(customPath);
    if(!fs.existsSync(file))return [];
    const lines=fs.readFileSync(file,'utf8').split(/\r?\n/).filter(Boolean);
    const out=[];
    for(const line of lines.slice(-limit)){
      try{
        const obj=JSON.parse(line);
        if(obj&&typeof obj==='object'&&obj.event)out.push(obj);
      }catch{/* Ignore partial lines. */}
    }
    return out;
  }catch{return [];}
}

function reconcileAudit(records,receivedBySession=new Map(),activeQueueIds=new Set()){
  const items=new Map(),order=[];
  for(let i=0;i<records.length;i++){
    const r=records[i];
    if(!r||!r.sessionId)continue;
    const key=r.messageId?`${r.sessionId}:${r.messageId}`:`${r.sessionId}:h:${r.textHash||i}`;
    let item=items.get(key);
    if(!item){
      item={
        key,
        sessionId:r.sessionId,
        messageId:r.messageId||'',
        textHash:r.textHash||'',
        preview:r.preview||'',
        length:r.length||0,
        firstAt:r.at||'',
        lastAt:r.at||'',
        lastEvent:r.event,
        lastReason:r.reason||'',
        events:[]
      };
      items.set(key,item);
      order.push(item);
    }
    item.lastAt=r.at||item.lastAt;
    item.lastEvent=r.event;
    if(r.reason)item.lastReason=r.reason;
    if(!item.textHash&&r.textHash)item.textHash=r.textHash;
    if(!item.preview&&r.preview)item.preview=r.preview;
    if(!item.length&&r.length)item.length=r.length;
    item.events.push(r.event);
  }
  const remainingCounts=new Map();
  for(const [sid,texts] of receivedBySession instanceof Map?receivedBySession.entries():Object.entries(receivedBySession||{})){
    const counts=new Map();
    for(const raw of texts||[]){
      const h=textHash(raw);
      if(h)counts.set(h,(counts.get(h)||0)+1);
    }
    remainingCounts.set(sid,counts);
  }
  const received=[],queued=[],removed=[],missing=[];
  for(const item of order){
    const counts=remainingCounts.get(item.sessionId);
    const hasReceipt=item.textHash&&counts&&(counts.get(item.textHash)||0)>0;
    if(item.events.includes('sent')||hasReceipt){
      if(hasReceipt)counts.set(item.textHash,counts.get(item.textHash)-1);
      received.push({...item,state:'received'});
    }else if(item.messageId&&activeQueueIds.has(item.messageId)){
      queued.push({...item,state:'queued'});
    }else if(item.lastEvent==='removed'){
      removed.push({...item,state:'removed'});
    }else{
      missing.push({...item,state:'missing'});
    }
  }
  return {received,queued,removed,missing};
}

module.exports={auditLogPath,normalizeText,textHash,audit,readAudit,reconcileAudit};
