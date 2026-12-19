'use strict';
const {randomUUID}=require('node:crypto');

// Keep a bounded, text-only projection of ACP events in the webview.
const limit=32768;
function clip(text){
  return text.length<=limit?text:text.slice(0,limit*3/4)+'\n… 長い出力を一部省略 …\n'+text.slice(-limit/4);
}
function display(value){
  if(value==null)return '';
  if(typeof value==='string')return value;
  return JSON.stringify(value,(key,v)=>{
    if(/^(data|blob|base64|image_data)$/i.test(key)&&typeof v==='string'&&v.length>256)return '[添付データ]';
    return v;
  },2);
}
function output(u){
  const blocks=Array.isArray(u.content)?u.content:[];
  const text=blocks.map(block=>{
    if(block.type==='diff')return [block.path,block.oldText,block.newText].filter(Boolean).join('\n');
    const item=block.content||block;
    if(item.type==='text')return item.text;
    if(item.type==='image')return '[画像]';
    return '';
  }).filter(Boolean).join('\n');
  const raw=u.rawOutput;
  const streams=[raw?.stdout,raw?.stderr].filter(Boolean).join('\n');
  const result=text||display(raw?.output)||(streams||display(raw?.result??raw));
  return result.replace(/^Command exited with code 0\.\r?\n\s*Command output:\r?\n(?=[\s\S]*\S)/,'').trimEnd()||
    (raw?.exit_code!=null?'終了コード '+raw.exit_code:'');
}
const names=new Map(Object.entries({
  view_file:'Read',read_file:'Read',read:'Read',list_dir:'List',grep_search:'Grep',
  find_by_name:'Find',search:'Search',search_web:'Web',read_url_content:'Web',
  write_to_file:'Write',replace_file_content:'Edit',multi_replace_file_content:'Edit',
  edit:'Edit',delete:'Delete',move:'Move',fetch:'Web',manage_task:'Task',
  command_status:'Terminal',window_snapshot:'画面確認',window_mouse:'マウス'
}));
function commandName(cmd,shell){
  const executable=/^\s*(?:&\s*)?(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(cmd);
  const file=(executable?.slice(1).find(Boolean)||'').split(/[\\/]/).at(-1).toLowerCase().replace(/\.exe$/,'');
  if(/^python(?:\d+(?:\.\d+)?)?$|^py$/.test(file))return 'Python';
  if(file==='node')return 'Node.js';
  if(file==='cmd')return 'CMD';
  if(file==='pwsh'||file==='powershell')return 'PowerShell';
  if(/^(bash|sh|zsh|wsl)$/.test(file))return file==='bash'?'Bash':file;
  if(/bash/i.test(shell))return 'Bash';
  return 'PowerShell'; // Antigravity's default shell on this Windows installation.
}
function describe(u,row){
  const args=u.rawInput??u.args??{};
  const cmd=args.CommandLine??args.command??args.cmd??args.command_line;
  const title=String(u.title||'').trim();
  const key=String(u.name||'').replace(/^.*__window_(mouse|snapshot)$/,'window_$1');
  const isCommand=key==='run_command'||key==='bash'||!!cmd||(!key&&u.kind==='execute'&&!row.input);
  if(isCommand){
    const command=Array.isArray(cmd)?cmd.join(' '):cmd||row.input||title;
    row.name=commandName(command,args.shell||key);
    row.input=clip(display(command));
  }else{
    if(key||row.name==='操作')row.name=names.get(key)||key||names.get(u.kind)||row.name;
    if(typeof args==='string')row.input=clip(args);
    else{
      const {toolSummary,...input}=args;
      if(Object.keys(input).length)row.input=clip(display(input));
      else if(!row.input&&u.locations?.length)row.input=clip(display(u.locations));
    }
  }
  const label=args.toolSummary||args.description||row.text||
    (title!==row.input&&title!=='Run '+key?title:'')||(isCommand?'コマンドを実行':key==='manage_task'?'作業状況を更新':'');
  row.text=String(label).replace(/\s+/g,' ').trim().slice(0,160);
  if(u.status)row.status=u.status;
  const result=output(u);
  if(result)row.output=clip(result);
}

class ActivityLog {
  constructor(messages,replay=false){
    this.messages=messages;
    this.replay=replay;
    this.calls=new Map();
    this.thought=null;
  }
  finishThought(){
    if(!this.thought)return;
    this.thought.active=false;
    if(!this.replay)this.thought.seconds=Math.max(0,Math.round((Date.now()-this.started)/1000));
    this.thought=null;
  }
  update(u){
    const type=u.sessionUpdate;
    if(type==='agent_thought_chunk'){
      if(u.content?.type!=='text'||!u.content.text)return false;
      if(!this.thought){
        this.started=Date.now();
        this.thought={role:'thinking',id:randomUUID(),text:'',active:!this.replay};
        this.messages.push(this.thought);
      }
      this.thought.text=clip(this.thought.text+u.content.text);
      return true;
    }
    if(type==='agent_message_chunk'||type==='user_message_chunk')this.finishThought();
    if(type!=='tool_call'&&type!=='tool_call_update')return false;
    const id=u.toolCallId||randomUUID();
    let row=this.calls.get(id);
    if(!row){
      this.finishThought();
      row={role:'activity',id,name:'操作',text:'',input:'',output:'',status:'unknown'};
      this.calls.set(id,row);
      this.messages.push(row);
    }
    describe(u,row);
    return true;
  }
  finish(cancelled=false){
    this.finishThought();
    for(const row of this.calls.values()){
      if(['pending','in_progress'].includes(row.status))row.status=cancelled?'cancelled':'unknown';
    }
    this.calls.clear();
    this.replay=false;
  }
}
module.exports={ActivityLog};
