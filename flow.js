'use strict';
const {randomUUID}=require('node:crypto');

// One instance per editor. Only a settled turn may start the next prompt.
class TabFlow {
  constructor(state, {execute,notify,savedQueue,timeout=3500,audit}){
    this.state=state;
    this.execute=execute;
    this.notify=notify;
    this.timeout=timeout;
    this.audit=typeof audit==='function'?audit:null;
    this.pending=[];
    this.turn=null;
    this.closed=false;
    const queue=Array.isArray(savedQueue)?savedQueue.filter(q=>!q?.hasFiles&&typeof q?.text==='string'&&q.text.trim())
      .map(q=>({id:randomUUID(),text:q.text})): [];
    Object.assign(state,{danger:false,permission:null,busy:false,queue,paused:!!queue.length,pauseHint:queue.length?"復元した指示を確認してください":"",editingQueueId:null});
    for(const q of queue)this.record('restored',q,'saved-queue');
  }
  record(event,row,reason=''){
    if(!this.audit)return;
    try{this.audit({event,messageId:row?.id||'',text:row?.text||'',reason});}catch{}
  }
  change(){
    if(this.closed)return;
    this.state.permission=this.pending[0]?.card||null;
    this.notify();
  }
  clearPermissions(approve=false){
    for(const p of this.pending.splice(0))p.resolve(approve?p.allow:null);
    this.state.permission=null;
  }
  ask(agent,params){
    const turn=this.turn;
    const allow=params?.options?.find(o=>o.kind==='allow_once')?.optionId;
    if(this.closed||!turn||turn.agent!==agent||turn.cancelled||!turn.sent||
       agent.dead||!allow||!params.toolCall||params.sessionId!==agent.id)return Promise.resolve(null);
    if(this.state.danger)return Promise.resolve(allow);
    const tool=params.toolCall;
    const card={id:randomUUID(),title:String(tool.title||'ツールの実行'),
      detail:JSON.stringify(tool.rawInput??tool.locations??{},null,2)};
    const answer=new Promise(resolve=>this.pending.push({card,allow,resolve}));
    this.change();
    return answer;
  }
  cancel(){
    const t=this.turn;
    if(!t||t.cancelled)return;
    t.cancelled=true;
    this.state.status='停止中…';
    this.clearPermissions();
    if(t.sent){
      try{t.agent.stop();}catch{t.agent.close();}
      t.watch=setTimeout(()=>{
        if(this.turn===t)t.agent.close();
      },this.timeout);
    }
  }
  handle(msg){
    if(this.closed)return;
    const s=this.state,q=s.queue;
    switch(msg?.type){
      case 'danger':
        s.danger=msg.enabled===true;
        if(s.danger)this.clearPermissions(true);
        break;
      case 'permission': {
        const first=this.pending[0];
        if(!first||first.card.id!==msg.id)return;
        this.pending.shift();
        first.resolve(msg.allow===true?first.allow:null);
        break;
      }
      case 'load':case 'model':
        if(!this.turn)return this.start(msg);
        return;
      case 'stop':
        this.cancel();
        s.paused=q.length>0;
        s.pauseHint='停止を押しました';
        break;
      case 'resume':
        s.paused=false;break;
      case 'editQueue':
        if(s.editingQueueId&&s.editingQueueId!==msg.id)return;
        if(!q.some(r=>r.id===msg.id))return;
        s.editingQueueId=msg.id;
        break;
      case 'saveQueue': {
        const row=q.find(r=>r.id===msg.id);
        if(!row||s.editingQueueId!==msg.id||typeof msg.text!=='string'||!msg.text.trim())return;
        row.text=msg.text.trim();
        s.editingQueueId=null;
        this.record('edit',row,'queue-edited');
        break;
      }
      case 'cancelQueueEdit':
        if(s.editingQueueId!==msg.id)return;
        s.editingQueueId=null;
        break;
      case 'remove': {
        const i=q.findIndex(r=>r.id===msg.id);
        if(i<0)return;
        const [removed]=q.splice(i,1);
        this.record('removed',removed,'user-removed');
        if(s.editingQueueId===msg.id)s.editingQueueId=null;
        if(!q.length)s.paused=false;
        break;
      }
      case 'promote':case 'interrupt':case 'send': {
        let row;
        if(msg.type==='promote'){
          const i=q.findIndex(r=>r.id===msg.id);
          if(i<0)return;
          if(s.editingQueueId===msg.id)return;
          row=q.splice(i,1)[0];
        }else{
          if(typeof msg.text!=='string'||!msg.text.trim())return;
          row={id:randomUUID(),text:msg.text.trim(),files:msg.files};
          this.record('enqueue',row,msg.type==='interrupt'?'interrupt':'send');
        }
        if(msg.type==='send')q.push(row);
        else {
          q.unshift(row);
          s.editingQueueId=null;
          s.paused=false;
          if(this.turn?.job.type==='send')this.cancel();
        }
        break;
      }
      default:return;
    }
    return this.pump();
  }
  pump(){
    const s=this.state;
    if(this.closed)return;
    if(!this.turn&&s.queue.length&&!s.paused&&!s.editingQueueId)
      return this.start({...s.queue.shift(),type:'send'});
    this.change();
  }
  async start(job){
    const s=this.state;
    const turn=this.turn={job,sent:false,cancelled:false,agent:null};
    s.busy=true;
    s.status=job.type==='load'?'会話を読み込み中…':'Gemini に接続中…';
    this.change();
    let status='';
    try {
      if(job.type==='send')this.record('attempt',job,'dispatch');
      let result;
      try{result=await this.execute(turn);}
      catch(err){
        // A dropped connection during session load cannot have sent this job.
        // Never retry a prompt, an approval or a cancellation after dispatch.
        if(turn.sent||turn.cancelled||this.closed||s.paused||
           !(job.type==='send'||(job.type==='load'&&s.queue.length))||
           !/ECONNRESET|EPIPE|ETIMEDOUT|Gemini との接続が切れました|Gemini の応答がタイムアウト/.test(String(err?.code||err?.message)))throw err;
        if(job.type==='send')this.record('retry',job,String(err?.code||err?.message||'reconnect'));
        s.status='送信前に接続が切れたため、もう一度接続中…';this.change();
        if(turn.cancelled||this.closed||s.paused)return;
        result=await this.execute(turn);
      }
      if(job.type==='send'&&turn.sent)this.record('sent',job,turn.cancelled?'cancelled-after-send':'dispatched');
      if(turn.cancelled)status='停止しました。';
      else if(result?.stopReason && result.stopReason!=='end_turn'){
        s.paused=!!s.queue.length;
        s.pauseHint='回答が途中で終了しました';
        status='回答が途中で終了しました（'+result.stopReason+'）。';
        s.messages.push({role:'tool',text:status});
        if(job.type==='send')this.record('paused',job,String(result.stopReason));
      }
    }catch(e){
      if(!turn.cancelled&&!this.closed){
        if(job.type==='send'&&!turn.sent&&!s.queue.some(r=>r.id===job.id))s.queue.unshift({id:job.id,text:job.text,files:job.files});
        if(job.type==='send')this.record(turn.sent?'error-after-send':'error',job,String(e?.message||e));
        s.paused=!!s.queue.length;
        s.messages.push({role:'error',text:String(e.message||e)});
        s.pauseHint=turn.sent?'直前の送信結果を確認してください':'接続を確認してください';
        status='処理が止まりました。';
      }else status='停止しました。';
    }finally{
      clearTimeout(turn.watch);
      this.clearPermissions();
      if(!this.closed){
        if(turn.cancelled&&turn.sent)s.messages.push({role:'tool',text:'この指示の実行を停止しました。'});
        this.turn=null;
        s.busy=false;s.status=status;
        this.pump();
      }
    }
  }
  dispose(){
    this.closed=true;
    if(this.turn){this.turn.cancelled=true;clearTimeout(this.turn.watch);}
    this.clearPermissions();
    this.state.danger=false;
  }
}
module.exports={TabFlow};
