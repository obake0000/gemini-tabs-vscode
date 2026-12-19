'use strict';
const v=require('vscode');
const {randomUUID,randomBytes}=require('node:crypto');
const {Agent,folderKey,cli}=require('./agent');
const account=require('./account');
const auditMod=require('./audit');
const {TabFlow}=require('./flow');
const {ActivityLog}=require('./activity');
const {Attachments,isInput,summary,promptBlocks}=require('./attachments');
const type='obake.geminiChat', prefix='obake.gemini.';
const clean=t=>String(t||'').replace(/\s+/g,' ').trim().slice(0,110);
const stamp=t=>new Date(t||0).getTime()||0;

function activate(ctx) {
  const use=x=>(ctx.subscriptions.push(x),x);
  const media=v.Uri.joinPath(ctx.extensionUri,'media');
  const icon=v.Uri.joinPath(media,'spark.svg');
  const cwd=()=>v.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const changed=use(new v.EventEmitter());
  const active=new Set();
  let rows=[],seq=0,listing,queue,scheduled,pages=1,authChanging=false;
  let auth={kind:'unknown'},authEpoch=0,usage=[],usageFetched=0,usageSeq=0,lastEmail='';
  const accountBar=use(v.window.createStatusBarItem(v.StatusBarAlignment.Left,40));
  accountBar.command=prefix+'account';
  accountBar.name='Gemini のアカウント';
  accountBar.tooltip='Antigravity CLI の Google アカウントを確認・変更';
  const settings=require('./account-panel').register(v,ctx.subscriptions,{
    id:'obake.gemini.accountSettings',brand:'Gemini',
    run:action=>accountMenu(action),refresh:()=>accountRefresh(true)
  });
  function paintAccount(){
    settings.update({
      state:auth.kind==='signedIn'?'signedIn':auth.kind==='signedOut'?'signedOut':'unknown',
      email:auth.kind==='signedIn'?auth.email||'':'',
      usage:auth.kind==='signedIn'?usage:[]
    });
  }
  async function accountRefresh(force=false){
    const epoch=++authEpoch;
    const next=await account.status();
    if(epoch!==authEpoch)return;
    auth=next;
    const email=auth.kind==='signedIn'?auth.email||'':'';
    if(email!==lastEmail){usage=[];usageFetched=0;usageSeq++;lastEmail=email;}
    accountBar.text='$(account) Gemini '+(auth.kind==='signedIn'?account.mask(auth.email):auth.kind==='signedOut'?'未ログイン':'確認できません');
    accountBar.show();
    paintAccount();
    if(auth.kind==='signedIn'&&typeof account.usage==='function'&&(force||settings.visible||!usageFetched)&&(force||Date.now()-usageFetched>60000)){
      const ticket=++usageSeq;
      usageFetched=Date.now();
      void Promise.resolve(account.usage()).then(items=>{
        if(usageSeq===ticket&&lastEmail===email&&Array.isArray(items)){usage=items;paintAccount();}
      }).catch(()=>{if(usageSeq===ticket){usage=[];paintAccount();}});
    }
    return auth;
  }
  async function accountMenu(action){
    if(authChanging){v.window.showInformationMessage('アカウント変更を処理中です。');return;}
    const displayed={...auth};
    const current=await accountRefresh();
    if(!current||authChanging)return;
    if(action==='refresh')return current;
    if(action&&(displayed.kind==='unknown'||displayed.kind!==current.kind||
      (displayed.kind==='signedIn'&&displayed.email!==current.email))){
      v.window.showWarningMessage('表示中のアカウントと現在のアカウントが変わりました。更新してからもう一度選んでください。');
      return;
    }
    const items=[{label:'表示を更新',action:'refresh'}];
    if(current.kind==='signedOut')items.push({label:'ログイン',action:'login'});
    if(current.kind==='signedIn')items.push({label:'別のアカウントに切り替え',action:'switch'},
      {label:'ログアウト',action:'logout'});
    const who=current.kind==='signedIn'?current.email:current.kind==='signedOut'?'未ログイン':'現在のアカウントを確認できません';
    const pick=action?items.find(item=>item.action===action):await v.window.showQuickPick(items,{title:'Gemini 設定  ·  アカウント  ·  '+who,
      placeHolder:'Gemini の Google アカウントを管理'});
    if(!pick)return;
    if(pick.action==='refresh'){await accountRefresh();return;}
    if(authChanging)return;
    if(account.hasWork(active)){v.window.showWarningMessage('回答中・接続中・許可待ち・順番待ちがあります。停止し、待ち一覧を空にしてから変更してください。');return;}
    authChanging=true;
    try{
      const ok=await v.window.showWarningMessage('Gemini  ·  '+pick.label+'を行いますか？',{modal:true,
        detail:'現在  '+who+'\n同じ認証の Antigravity App・CLI・IDE と全 Gemini タブに影響します。'+
          (pick.action==='login'?'':'ログアウトすると、このPCの保存済み認証情報と認証キャッシュを消去します。')+
          (pick.action==='switch'?'その後、別のアカウントでログインしてください。':'')+
          '\n開いている会話は変更後に送信できません。未送信の内容は手元で控え、新しい会話から始めてください。'},pick.label);
      if(ok!==pick.label)return;
      const check=await account.status();
      if(current.kind!==check.kind || current.email!==check.email){
        v.window.showWarningMessage('ログイン状態が変わりました。もう一度選び直してください。');return;
      }
      if(account.hasWork(active)){v.window.showWarningMessage('処理が始まったため変更を中止しました。');return;}
      clearTimeout(scheduled);listing?.close();
      if(queue)await queue;
      if(account.hasWork(active))return;
      for(const tab of active){tab.authInvalid=true;tab.state.accountChanged=true;tab.paint?.();tab.agent?.close();}
      rows=[];changed.fire();
      if(pick.action==='logout'||pick.action==='switch'){
        const result=await account.run(['logout']);
        if(result.code!==0 || (await account.status()).kind!=='signedOut'){v.window.showErrorMessage('ログアウトを確認できませんでした。アカウント表示を更新して確認してください。');return;}
      }
      if(pick.action!=='logout'){
        await new Promise(resolve=>{
          const terminal=v.window.createTerminal({name:'Gemini アカウントのログイン',shellPath:cli(),shellArgs:['login'],isTransient:true});
          const listener=v.window.onDidCloseTerminal(t=>{if(t===terminal){listener.dispose();resolve();}});
          terminal.show();
          v.window.showInformationMessage('正規CLIで本人がログインしてください。終了後、このログイン用ターミナルを閉じるとアカウント表示を再取得します。');
        });
      }
      const after=await accountRefresh();
      if(pick.action==='logout' && after?.kind==='signedOut')v.window.showInformationMessage('Geminiからログアウトしました。');
      if(pick.action!=='logout' && after?.kind!=='signedIn')v.window.showWarningMessage('ログインを確認できませんでした。人物アイコンから状態をご確認ください。');
      else if(pick.action==='switch' && after?.email===current.email)v.window.showWarningMessage('同じアカウントでログインしています。');
    }catch{v.window.showErrorMessage('Geminiのアカウント操作を確認できませんでした。');}
    finally{authChanging=false;await accountRefresh();}
  }
  const byId=id=>id && [...active].find(t=>t.state.sessionId===id||t.state.draftId===id);
  function entries(){
    const map=new Map(rows.map(r=>[r.sessionId,r]));
    for(const tab of active) {
      const id=tab.state.messages.some(m=>m.role==='user')&&tab.state.sessionId||tab.state.draftId;
      map.set(id,{sessionId:id,title:tab.title,updatedAt:tab.time,opened:true,busy:tab.state.busy,permission:tab.state.permission,danger:tab.state.danger});
    }
    const all=[...map.values()].sort((a,b)=>stamp(b.updatedAt)-stamp(a.updatedAt));
    const nodes=all.slice(0,100*pages).map(r=>{
      const node=new v.TreeItem(clean(r.title)||'新しい会話');
      node.id=r.sessionId;
      node.iconPath=new v.ThemeIcon(r.permission?'question':r.danger?'zap':r.busy?'sync~spin':r.opened?'circle-filled':'comment');
      const time=new Date(r.updatedAt);
      node.description=time.toDateString()===new Date().toDateString()?
        time.toLocaleTimeString('ja-JP',{hour:'2-digit',minute:'2-digit'}):
        time.toLocaleDateString('ja-JP',{month:'numeric',day:'numeric'});
      node.tooltip=node.label+'\n'+time.toLocaleString('ja-JP')+(r.opened?'　開いています':'');
      node.command={command:prefix+'open',title:'タブで開く',arguments:[r.sessionId]};
      return node;
    });
    if(all.length>nodes.length) nodes.push(Object.assign(new v.TreeItem('以前の会話を表示'),
      {command:{command:prefix+'more',title:'続きを表示'}}));
    if(v.extensions.getExtension('google.geminicodeassist')) nodes.push(Object.assign(
      new v.TreeItem('旧 Code Assist の履歴'),{iconPath:new v.ThemeIcon('archive'),
      command:{command:prefix+'legacy',title:'旧拡張で会話を選択'}}));
    return nodes;
  }
  const tree=use(v.window.createTreeView(prefix+'sessions',{treeDataProvider:{
    onDidChangeTreeData:changed.event,getTreeItem:x=>x,getChildren:()=>entries()}}));
  async function refresh(){
    if(authChanging)return;
    if(queue) return queue;
    if(!cwd()){tree.message='作業フォルダーを開いてください。';return;}
    // Do not overwrite a streamed rename with an older in-flight list response.
    const titleVersions=new Map([...active].map(tab=>[tab,tab.titleVersion]));
    queue=(async()=>{
      try{
        listing=new Agent(cwd());
        rows=await listing.list();
        for(const tab of active){
          const row=rows.find(r=>r.sessionId===tab.state.sessionId);
          if(row&&clean(row.title)&&titleVersions.get(tab)===tab.titleVersion)tab.setTitle(row.title);
        }
        tree.message=undefined;
      }catch(e){tree.message='一覧を取得できませんでした。'+e.message;}
      finally {listing?.close();listing=null;changed.fire();}
    })();
    try {await queue;} finally {queue=null;}
  }
  function schedule(){
    changed.fire();
    clearTimeout(scheduled);
    // Completed conversations can be renamed without a metadata event.
    // Reconcile open tabs even while the history sidebar is hidden.
    if(tree.visible||[...active].some(tab=>tab.state.sessionId&&tab.state.messages.some(m=>m.role==='user')))
      scheduled=setTimeout(refresh,850);
  }
  use(tree.onDidChangeVisibility(e=>{if(e.visible) refresh();}));
  use({dispose(){clearTimeout(scheduled);listing?.close();
      for(const t of active){t.attachments?.dispose();t.agent?.close();}}});
  function create({panel,id='',title='',draftId='',time,savedQueue,accountChanged=false}={}){
    if(authChanging){v.window.showWarningMessage('アカウント変更中です。完了後に新しい会話を開いてください。');return;}
    const folder=cwd();
    if(!folder){v.window.showWarningMessage('Gemini を使う作業フォルダーを開いてください。');return;}
    const existing=byId(id||draftId);
    if(existing){panel?.dispose();existing.panel.reveal(existing.panel.viewColumn);return existing;}
    let name=title;
    if(!name)do {name='新しい会話 '+(++seq);} while([...active].some(t=>t.title===name));
    panel??=v.window.createWebviewPanel(type,'Gemini',v.ViewColumn.Active,
      {enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[media]});
    const web=panel.webview;
    web.options={enableScripts:true,localResourceRoots:[media]};
    panel.iconPath=icon;
    const state={type:'state',version:require('./package.json').version,sessionId:id,draftId:draftId||randomUUID(),folder,messages:[],
      status:'',busy:false,models:[],model:''};
    const tab={panel,state,title:name,titleVersion:0,time:time||new Date().toISOString(),agent:null};
    tab.authInvalid=accountChanged;state.accountChanged=accountChanged;
    active.add(tab);
    let closed=false,ready=false,loading=false;
    let paintTimer,releaseTimer;
    const paint=()=>{
      clearTimeout(paintTimer);paintTimer=null;
      if(!ready||closed)return;
      const queue=state.queue.map(({id,text,files})=>({id,text,displayText:(files?.length?'添付'+files.length+'件 · ':'')+text,hasFiles:!!files?.length}));
      void web.postMessage({...state,queue});
    };
    tab.paint=paint;
    const attachments=new Attachments(v,state,paint,()=>!closed&&flow.turn?.sent&&!flow.turn.cancelled?flow.turn:null);
    tab.attachments=attachments;
    if(Array.isArray(savedQueue)&&savedQueue.some(q=>q?.hasFiles))
      state.attachError='未送信の添付は保存されません。もう一度ファイルを選んで送信してください。';
    const stream=()=>{if(!paintTimer)paintTimer=setTimeout(paint,55);};
    const caption=()=>{
      const mark=state.danger?'⚡ ':state.permission?'? ':'';
      const suffix=state.queue?.length?'  +'+state.queue.length:'';
      panel.title=mark+'Gemini · '+tab.title.slice(0,32)+suffix;
    };
    const titleTo=tab.setTitle=s=>{
      const next=clean(s);if(!next)return;
      if(tab.title!==next)tab.titleVersion++;
      state.title=tab.title=next;caption();
      changed.fire();stream();
    };
    titleTo(name);
    const remember=()=>{
      if(!state.sessionId || !state.messages.some(m=>m.role==='user'))return;
      rows=rows.filter(r=>r.sessionId!==state.sessionId);
      rows.unshift({sessionId:state.sessionId,title:tab.title,updatedAt:tab.time,cwd:folder});
    };
    let log=new ActivityLog(state.messages);
    function update(u){
      if(!u||closed)return;
      // Session metadata remains authoritative even while a turn is stopping.
      if(u.sessionUpdate==='session_info_update' && typeof u.title==='string'&&clean(u.title)){titleTo(u.title);remember();}
      if(flow.turn?.cancelled)return;
      if(log.update(u)){stream();return;}
      const role=({user_message_chunk:'user',agent_message_chunk:'assistant'})[u.sessionUpdate];
      if(!role || u.content?.type!=='text'||(!loading&&role==='user'))return;
      const last=state.messages.at(-1);
      if(last?.role===role)last.text+=u.content.text;
      else state.messages.push({role,text:u.content.text});
      stream();
    }
    let persisted=!!id;
    function release(){
      if(state.busy || closed)return;
      tab.agent?.close();
      if(!persisted){state.sessionId='';paint();}
    }
    async function connect(){
      if(authChanging||tab.authInvalid)throw new Error('アカウントを変更しました。新しい会話を開いてください。');
      if(tab.agent&&!tab.agent.dead&&tab.agent.link===attachments.link)return;
      tab.agent?.close();
      if(!persisted)state.sessionId='';
      const agent=tab.agent=new Agent(folder,u=>{if(tab.agent===agent&&!agent.dead)update(u);},params=>flow.ask(agent,params));
      agent.link=attachments.link;
      const old=state.messages;
      const chosen=state.model;
      loading=!!state.sessionId;
      if(loading)state.messages=[];
      log=new ActivityLog(state.messages,loading);
      try {
        const models=await agent.start(state.sessionId,agent.link?[agent.link.config]:[]);
        if(closed)return;
        state.sessionId=agent.id;
        state.models=(models.availableModels||[]).filter(m=>m.modelId?.startsWith('gemini'));
        state.model=models.currentModelId||'';
        const target=state.models.find(m=>m.modelId===chosen)||
          state.models.find(m=>m.modelId===state.model)||state.models[0];
        if(!target)throw new Error('このアカウントで選択可能な Gemini モデルがありません。');
        if(target.modelId!==state.model)await agent.model(target.modelId);
        state.model=target.modelId;
        if(!tab.title||tab.title===name&&!title&&loading) {
          const prompt=state.messages.find(m=>m.role==='user');if(prompt)titleTo(prompt.text);
        }
      }catch(e){agent.close();state.messages=old;log=new ActivityLog(old);throw e;}
      finally{log.finish();loading=false;}
    }
    const flow=new TabFlow(state,{savedQueue,audit:entry=>{
      auditMod.audit({...entry,sessionId:state.sessionId||state.draftId});
    },notify(){
      if(closed)return;
      if(!flow.turn||flow.turn.cancelled)attachments.finish(false);
      caption();
      paint();changed.fire();
    },execute:async turn=>{
      clearTimeout(releaseTimer);
      const msg=turn.job;
      try{
        await connect();
        if(closed||turn.cancelled)return;
        turn.agent=tab.agent;
        if(msg.type==='model'&&state.models.some(m=>m.modelId===msg.id)){
          await tab.agent.model(msg.id);state.model=msg.id;
        }
        if(msg.type==='send'){
          if(!persisted&&tab.title===name&&!state.messages.some(m=>m.role==='user'))titleTo(msg.text);
          tab.time=new Date().toISOString();
          state.messages.push({role:'user',text:msg.text,at:tab.time,files:msg.files?.map(summary)});
          state.status='Gemini が回答中…';
          remember();flow.change();
          turn.sent=true;
          persisted=true;
          try{return await turn.agent.prompt(promptBlocks(msg,!!attachments.link));}
          finally{log.finish(turn.cancelled);}
        }
      }finally{
        if(!closed){
          remember();schedule();
          releaseTimer=setTimeout(release,persisted?5*60*1000:30000);
        }
      }
    }});
    function onMessage(msg){
      if((authChanging||tab.authInvalid)&&['send','interrupt','resume','model','load'].includes(msg?.type)){
        if((msg?.type==='send'||msg?.type==='interrupt')&&typeof msg.text==='string'&&msg.text.trim()){
          auditMod.audit({event:'rejected',sessionId:state.sessionId||state.draftId,text:msg.text,reason:'account-changed'});
          void web.postMessage({type:'restoreDraft',text:msg.text,reason:'アカウント変更後は新しい会話を開いてください。入力を復元しました。'});
        }
        v.window.showWarningMessage('アカウント変更後は新しい会話を開いてください。未送信の内容はコピーして控えてください。');return;
      }
      if(isInput(msg?.type))return attachments.handle(msg);
      if(msg?.type==='send'||msg?.type==='interrupt'){
        const job=attachments.take({type:msg.type,text:msg.text,attachmentIds:msg.attachmentIds});
        if(job)return flow.handle(job);
        if(typeof msg.text==='string'&&msg.text.trim()){
          auditMod.audit({event:'rejected',sessionId:state.sessionId||state.draftId,text:msg.text,reason:'attachment-pending'});
          void web.postMessage({type:'restoreDraft',text:msg.text,reason:'添付の準備中のため送信できませんでした。入力を復元しました。'});
        }
        return;
      }
      switch(msg?.type){
        case 'ready':
          ready=true;paint();
          // The tab starts connecting before webview readiness.
          break;
        case 'new':create();break;
        case 'history':return v.commands.executeCommand(prefix+'history');
        case 'settings':return v.commands.executeCommand(prefix+'settings');
        case 'load':return;
        default:return flow.handle(msg);
      }
    }
    panel.onDidDispose(()=>{
      closed=true;attachments.dispose();flow.dispose();
      clearTimeout(releaseTimer);clearTimeout(paintTimer);
      active.delete(tab);tab.agent?.close();schedule();
    });
    panel.onDidChangeViewState(()=>{
      if(!panel.visible&&!state.busy&&!persisted){
        clearTimeout(releaseTimer);releaseTimer=setTimeout(release,12000);
      }
    });
    web.onDidReceiveMessage(onMessage);
    const url=name=>web.asWebviewUri(v.Uri.joinPath(media,name));
    const nonce=randomBytes(18).toString('base64');
    web.html='<!doctype html><html lang="ja"><head><meta charset="UTF-8">'+
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src '+web.cspSource+
      '; img-src data:; script-src \'nonce-'+nonce+'\';"><link rel="stylesheet" href="'+url('chat.css')+'"></head>'+
      '<body><div id="app" data-draft-id="'+encodeURIComponent(state.draftId)+'"></div><script nonce="'+nonce+'" src="'+url('format.js')+'"></script>'+
      '<script nonce="'+nonce+'" src="'+url('chat.js')+'"></script></body></html>';
    // Overlap CLI initialization with webview loading; this does not send a prompt.
    if(!accountChanged)void flow.handle({type:'load'});
    if(ctx.extensionMode===v.ExtensionMode.Test){tab.onMessage=onMessage;tab.flow=flow;}
    return tab;
  }
  function register(command,fn){use(v.commands.registerCommand(prefix+command,fn));}
  register('account',accountMenu);
  register('settings',()=>v.commands.executeCommand('obake.gemini.accountSettings.focus'));
  use(v.window.onDidChangeWindowState(e=>{if(e.focused&&!authChanging)void accountRefresh();}));
  void accountRefresh();
  register('new',()=>{create();});register('add',()=>{create();});
  register('history',async()=>{await v.commands.executeCommand(prefix+'sessions.focus');await refresh();});
  register('refresh',refresh);
  register('auditQueue',async()=>{
    const records=auditMod.readAudit(undefined,300);
    if(!records.length){
      await v.window.showInformationMessage('追加入力の記録はまだありません。次回の追加入力から自動で記録・照合されます。');
      return;
    }
    const receivedBySession=new Map();
    const activeQueueIds=new Set();
    for(const tab of active){
      const userTexts=tab.state.messages.filter(m=>m?.role==='user'&&typeof m.text==='string').map(m=>m.text);
      for(const sid of [tab.state.sessionId,tab.state.draftId].filter(Boolean)){
        receivedBySession.set(sid,[...(receivedBySession.get(sid)||[]),...userTexts]);
      }
      for(const q of tab.state.queue||[])if(q?.id)activeQueueIds.add(q.id);
    }
    const res=auditMod.reconcileAudit(records,receivedBySession,activeQueueIds);
    if(!res.missing.length){
      await v.window.showInformationMessage(`未着の追加入力はありません（受信済みで重複除外 ${res.received.length} 件 / 順番待ち ${res.queued.length} 件 / 削除 ${res.removed.length} 件）。`);
      return;
    }
    const items=res.missing.slice().reverse().map(m=>({
      label:`$(warning) ${m.preview||'(本文記録なし)'}`,
      description:`${m.lastEvent}${m.lastReason?' · '+m.lastReason:''}`,
      detail:`時刻: ${m.lastAt} · 会話ID: ${m.sessionId.slice(0,8)}…（自動再送はしません）`,
      entry:m
    }));
    const pick=await v.window.showQuickPick(items,{
      title:`未着候補 ${res.missing.length} 件（受信済み重複除外 ${res.received.length} 件）`,
      placeHolder:'選ぶとプレビューをコピーします（自動送信はしません）'
    });
    if(pick?.entry){
      const summary=`[未着候補] ${pick.entry.preview}\n時刻: ${pick.entry.lastAt}\n状態: ${pick.entry.lastEvent} (${pick.entry.lastReason||'理由記録なし'})\n会話ID: ${pick.entry.sessionId}`;
      if(v.env?.clipboard?.writeText)await v.env.clipboard.writeText(summary);
      await v.window.showInformationMessage('未着候補の内容をコピーしました。会話を確認してから必要な文だけ手動で送ってください。');
    }
  });
  register('more',()=>{pages++;changed.fire();});
  register('legacy',async()=>{await v.commands.executeCommand('cloudcode.gemini.chatView.focus');
    await v.commands.executeCommand('geminicodeassist.chat.resume');});
  register('open',id=>{
    const found=byId(id);
    if(found){found.panel.reveal(found.panel.viewColumn);return;}
    const record=rows.find(r=>r.sessionId===id);
    if(record && folderKey(record.cwd)===folderKey(cwd()))create({id,title:record.title,time:record.updatedAt});
  });
  use(v.window.registerWebviewPanelSerializer(type,{
    async deserializeWebviewPanel(panel,saved){
      const id=typeof saved?.sessionId==='string'?saved.sessionId:'';
      const draftId=typeof saved?.draftId==='string'?saved.draftId:'';
      if(id){
        await refresh();
        const s=rows.find(r=>r.sessionId===id);
        if(s){create({panel,id,draftId,title:s.title,time:s.updatedAt,savedQueue:saved?.queue,accountChanged:!!saved?.accountChanged});return;}
      }
      create({panel,draftId,savedQueue:saved?.queue,accountChanged:!!saved?.accountChanged});
    }
  }));
  if(tree.visible)void refresh();
  if(ctx.extensionMode===v.ExtensionMode.Test)return {active,entries,refresh};
}
module.exports={activate};
