'use strict';
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const path = require('node:path');
const fs = require('node:fs');

function cli() {
  const local = process.env.LOCALAPPDATA;
  const home = require('node:os').homedir();
  const bin = [local && path.join(local,'GeminiTabs','bin','agy.exe'),
    path.join(home,'.local','bin','agy.exe')].find(x => x && fs.existsSync(x));
  if (!bin) throw new Error('Google Antigravity CLI が見つかりません。');
  return bin;
}
function folderKey(dir) {
  // ACP returns URI paths, whereas VS Code supplies a native filesystem path.
  // Decode URI segments once. A literal "%20" in a native folder stays literal.
  if (/^\/[a-z]:\//i.test(dir)) {
    const segments=dir.slice(1).split('/');
    try {
      dir=segments.map(part=>{
        const decoded=decodeURIComponent(part);
        if (/[\\/\0]/.test(decoded)||decoded==='..'||decoded==='.')throw Error('invalid segment');
        return decoded;
      }).join('\\');
    } catch {return null;}
  }
  return path.win32.resolve(dir).toLowerCase();
}
class Agent {
  constructor(cwd, update, ask) {
    this.pending = new Map();
    this.n = 0;
    this.cwd = cwd;
    this.update = update;
    this.ask = ask;
    this.proc = spawn(cli(), ['acp','--sandbox','--disable-telemetry'], {
      cwd, windowsHide:true, shell:false, stdio:['pipe','pipe','ignore']
    });
    this.proc.on('error',e=>this.end(e));
    this.proc.stdin.on('error',e=>this.end(e));
    this.proc.on('exit',()=>this.end(new Error('Gemini との接続が切れました。もう一度送信してください。')));
    this.lines = createInterface({input:this.proc.stdout, crlfDelay:Infinity});
    this.lines.on('line',line=>{
      let a;
      try { a=JSON.parse(line); } catch {return;}
      if (a.method && a.id!=null) {
        this.respond(a).catch(()=>this.close());
      } else if (a.method==='session/update') {
        if (this.id && a.params.sessionId===this.id) this.update?.(a.params.update);
      } else if (this.pending.has(a.id)) {
        const {resolve,reject,timer} = this.pending.get(a.id);
        this.pending.delete(a.id); clearTimeout(timer);
        if (a.error) reject(new Error(String(a.error.message||'Gemini に接続できませんでした。').slice(0,500)));
        else resolve(a.result);
      }
    });
    this.ready = this.call('initialize',{protocolVersion:1, clientCapabilities:{},
      clientInfo:{name:'obake-gemini-tabs',version:require('./package.json').version}});
  }
  send(obj) {
    if (this.dead) throw new Error('接続が終了しました。');
    this.proc.stdin.write(JSON.stringify({jsonrpc:'2.0',...obj})+'\n');
  }
  async respond({method,id,params}) {
    if (method!=='session/request_permission' || !this.id || params.sessionId!==this.id) {
      this.send({id,error:{code:-32601,message:'Unsupported method'}});
      return;
    }
    const choice=await this.ask?.(params).catch(()=>null);
    const outcome=choice?{outcome:'selected',optionId:choice}:{outcome:'cancelled'};
    if(!this.dead) this.send({id,result:{outcome}});
  }
  call(method,params,ms=45000) {
    return new Promise((resolve,reject)=>{
      if (this.dead) return reject(new Error('接続をやり直してください。'));
      const id=++this.n;
      const timer=ms?setTimeout(()=>{
        this.pending.delete(id);
        reject(new Error('Gemini の応答がタイムアウトしました。'));
        this.close();
      },ms):null;
      this.pending.set(id,{resolve,reject,timer});
      this.send({id,method,params});
    });
  }
  async list() {
    await this.ready;
    const rows=new Map(),seen=new Set();
    let cursor;
    do {
      const result=await this.call('session/list',{cwd:this.cwd,cursor});
      for(const s of result.sessions||[]) {
        if(s.cwd && folderKey(s.cwd)===folderKey(this.cwd) && s.sessionId && s.title?.trim())
          rows.set(s.sessionId,s);
      }
      cursor=result.nextCursor;
      if(!cursor || seen.has(cursor)) break;
      seen.add(cursor);
    } while(true);
    return Array.from(rows.values());
  }
  async start(id,mcpServers=[]) {
    await this.ready;
    this.id=id;
    const result=await this.call(id?'session/load':'session/new',{sessionId:id||undefined,cwd:this.cwd,mcpServers});
    this.id=result.sessionId||id;
    if(!this.id) throw new Error('会話を開始できませんでした。');
    if(result.modes?.currentModeId && result.modes.currentModeId!=='default')
      await this.call('session/set_mode',{sessionId:this.id,modeId:'default'});
    return result.models||{};
  }
  model(modelId){return this.call('session/set_model',{sessionId:this.id,modelId});}
  prompt(text){return this.call('session/prompt',{sessionId:this.id,prompt:Array.isArray(text)?text:[{type:'text',text}]},0);}
  stop(){if(this.id&&!this.dead)this.send({method:'session/cancel',params:{sessionId:this.id}});}
  end(error) {
    this.dead=true;
    for (const item of this.pending.values()) { clearTimeout(item.timer);item.reject(error); }
    this.pending.clear();
  }
  close(){
    if(this.dead) return;
    this.end(new Error('接続を閉じました。'));
    this.proc.stdin.end();
    const p=this.proc;
    const timer=setTimeout(()=>{if (p.exitCode===null&&!p.killed) p.kill();},2500);
    timer.unref();
    p.once('exit',()=>clearTimeout(timer));
  }
}
module.exports={Agent,folderKey,cli};
