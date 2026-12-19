(() => {
  'use strict';
  const vscode=acquireVsCodeApi();
  // Only restore Webview state owned by this tab. A new panel gets a fresh UUID.
  const previous=vscode.getState()||{};
  const owner=document.getElementById('app').dataset.draftId;
  const saved=owner && encodeURIComponent(previous.draftId||'')!==owner ? {} : previous;
  let state={messages:[],models:[],queue:Array.isArray(saved.queue)?saved.queue:[],draftId:saved.draftId||'',
    sessionId:saved.sessionId||'',attachments:[],attaching:false,attachError:'',desktop:'',desktopRequest:null,busy:false,paused:false,permission:null,status:'',danger:false};
  let composing=false,queueKey='',modelKey='',requestId=null,desktopRequestKey='',sending=false,localReading=0,localAttachError='';
  let historyIndex=-1,historyDraft='',historyRows=[];
  const pendingAttachmentIds=new Set();
  const send=(type,values={})=>vscode.postMessage({type,...values});
  const app=document.getElementById('app');
  function el(tag,cls='',text){
    const n=document.createElement(tag);n.className=cls;
    if(text!=null)n.textContent=text;
    return n;
  }
  const paths={
    copy:'M8 8h12v13H8zM15 5V3H4v13h1',
    check:'m4 13 5 5L20 6',
    history:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 6v6l4 2',
    new:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12h8m-4-4v8',
    settings:'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7ZM19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-1.8 1.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5v.2h-2.6v-.2a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1-1.8-1.8.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H6.3v-2.6h.2a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1 1.8-1.8.1.1a1.7 1.7 0 0 0 1.9.3 1.7 1.7 0 0 0 1-1.5v-.2H15v.2a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1 1.8 1.8-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.5 1h.2v2.6h-.2a1.7 1.7 0 0 0-1.5 1Z',
    bolt:'M13 2 4 14h7l-1 8 10-13h-8l1-7Z',
    arrow:'M12 20V4m-7 7 7-7 7 7',
    down:'M12 4v16m-7-7 7 7 7-7',
    stop:'M6 6h12v12H6z',
    interrupt:'M20 18v-5a4 4 0 0 0-4-4H4m5-5L4 9l5 5',
    queue:'M3 6h17M3 12h10M3 18h7m8-4v8m-4-4h8',
    close:'M6 6l12 12M18 6 6 18',
    plus:'M12 5v14M5 12h14',
    chevron:'m9 5 7 7-7 7'
  };
  function icon(key){
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),p=document.createElementNS(ns,'path');
    svg.setAttribute('aria-hidden','true');svg.setAttribute('viewBox','0 0 24 24');p.setAttribute('d',paths[key]);
    if(key==='stop')p.setAttribute('fill','currentColor');
    svg.append(p);return svg;
  }
  function label(n,title){
    n.title=title;n.setAttribute('aria-label',title);return n;
  }
  function button(text,cls,action,key){
    const b=label(el('button',cls),text);b.type='button';
    b.append(key?icon(key):document.createTextNode(text));b.addEventListener('click',action);return b;
  }
  const header=el('header'),title=el('h1','','新しい会話');
  const settingsButton=button('Gemini 設定','settings',()=>send('settings'),'settings');
  settingsButton.append(el('span','','Gemini 設定'));
  const version=el('small','version');
  header.append(title,version,settingsButton,button('会話一覧','icon',()=>send('history'),'history'),
    button('新しいタブを開く (Ctrl+Shift+A)','icon',()=>send('new'),'new'));
  const feed=label(el('main','feed'),'会話');
  const messages=el('div','messages'),request=el('div','request'),status=el('div','status');
  status.setAttribute('role','status');
  const desktopRequest=el('div','request desktop-request');
  feed.append(messages,request,desktopRequest,status);
  const jump=button('最新のメッセージへ','jump',()=>bottom(),'down');jump.hidden=true;
  const footer=el('footer'),queue=el('div','queue'),form=el('form','composer');
  const input=label(el('textarea'),'メッセージ。Enter で送信、Ctrl+Enter で割り込み、Shift+Enter で改行');
  input.rows=1;input.placeholder='';
  input.value=typeof saved.draft==='string'?saved.draft:'';
  const controls=el('div','controls'),model=label(el('select','model'),'モデルを選択');
  const danger=el('div','danger');danger.hidden=true;
  const modeName=el('span');
  function toggleWarning(show){
    danger.hidden=!show;
    mode.setAttribute('aria-expanded',String(show));
  }
  const mode=button('操作の許可設定','mode',()=>{
    if(state.danger)send('danger',{enabled:false});
    else toggleWarning(danger.hidden);
  },'bolt');
  mode.append(modeName);
  danger.append(el('strong','','デンジャラスモード'),
    el('p','','このタブで待機中の操作も含め、削除やコマンド実行を確認なしで許可します。'),
    button('このタブで自動許可','warn',()=>{toggleWarning(false);send('danger',{enabled:true});}),
    button('キャンセル','',()=>toggleWarning(false)));
  const submitKey=button('送信 (Enter)','submit',()=>submit(false),'arrow');
  const stop=button('停止して待ち行列を一時停止','icon stop',()=>send('stop'),'stop');
  const interrupt=button('今すぐ割り込み (Ctrl+Enter)','icon',()=>submit(true),'interrupt');
  const attachMenu=el('div','attach-menu');attachMenu.hidden=true;
  const plus=button('添付と画面操作','icon',()=>{attachMenu.hidden=!attachMenu.hidden;plus.setAttribute('aria-expanded',String(!attachMenu.hidden));},'plus');
  plus.setAttribute('aria-expanded','false');
  function attachAction(type){attachMenu.hidden=true;plus.setAttribute('aria-expanded','false');send(type);}
  attachMenu.append(button('ファイルを添付','',()=>attachAction('pickFiles')),
    button('クリップボードから添付','',()=>attachAction('pasteFiles')),
    button('スクリーンショット','',()=>attachAction('screenshot')));
  const desktopToggle=button('マウス操作を接続','',()=>attachAction('desktop'));attachMenu.append(desktopToggle);
  const attachTray=el('div','attach-tray'),attachStatus=el('div','attach-status'),desktopName=el('div','desktop-name');
  attachStatus.setAttribute('role','status');
  controls.append(plus,model,el('span','spacer'),mode,stop,interrupt,submitKey);
  form.append(attachTray,attachStatus,desktopName,input,attachMenu,controls);footer.append(queue,danger,form);
  const anchor=el('div','jump-anchor');anchor.append(jump);
  app.append(header,feed,anchor,footer);

  function persist(){
    vscode.setState({draft:historyIndex>=0?historyDraft:input.value,accountChanged:state.accountChanged,queue:state.queue,sessionId:state.sessionId,draftId:state.draftId});
  }
  // A narrower editor, taller composer or delayed output can move the end
  // without the reader scrolling. Only an upward move cancels following.
  let following=true,lastTop=0;
  function bottom(){
    following=true;jump.hidden=true;
    if(!feed.clientHeight)return;
    feed.scrollTop=feed.scrollHeight;
    lastTop=feed.scrollTop;
  }
  function trackScroll(){
    if(!feed.clientHeight)return;
    const top=feed.scrollTop;
    if(feed.scrollHeight-feed.clientHeight-top<=2)following=true;
    else if(top<lastTop-0.5)following=false;
    lastTop=top;
    jump.hidden=following;
  }
  function followEnd(){
    if(!feed.clientHeight)return;
    // Check again in case the user scrolled after render but before paint.
    trackScroll();
    if(following)bottom();
  }
  const layout=new ResizeObserver(followEnd);
  for(const node of [feed,messages,request,desktopRequest,status])layout.observe(node);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)followEnd();});
  function buttons(){
    const filled=!!input.value.trim()||state.attachments.some(a=>!pendingAttachmentIds.has(a.id));
    const waiting=state.busy||state.paused||!!state.editingQueueId;
    stop.hidden=!state.busy;
    interrupt.hidden=!filled||!waiting;
    submitKey.hidden=state.busy&&!filled;
    submitKey.disabled=!!state.accountChanged||!filled||sending||state.attaching||localReading>0;
    interrupt.disabled=sending||state.attaching||localReading>0;
    const key=waiting?'queue':'arrow';
    if(submitKey.dataset.icon!==key){
      submitKey.dataset.icon=key;submitKey.replaceChildren(icon(key));
      label(submitKey,waiting?'順番待ちに追加 (Enter)':'送信 (Enter)');
    }
  }
  function submit(priority){
    if(state.accountChanged)return;
    const text=input.value.trim(),attachmentIds=state.attachments.filter(a=>!pendingAttachmentIds.has(a.id)).map(a=>a.id);
    if((!text&&!attachmentIds.length)||composing||sending||state.attaching||localReading>0)return;
    sending=attachmentIds.length>0;attachmentIds.forEach(id=>pendingAttachmentIds.add(id));
    historyIndex=-1;historyDraft='';historyRows=[];input.value='';
    status.textContent=priority?'割り込みを受け付けました…':state.busy||state.paused?'順番待ちに追加しました…':'送信を受け付けました…';
    send(priority?'interrupt':'send',{text,attachmentIds});persist();buttons();bottom();input.focus();
  }
  input.addEventListener('input',()=>{historyIndex=-1;historyDraft='';historyRows=[];persist();buttons();});
  input.addEventListener('compositionstart',()=>{composing=true;});
  input.addEventListener('compositionend',()=>{composing=false;});
  input.addEventListener('keydown',e=>{
    if(historyIndex>=0 && (input.selectionStart!==input.selectionEnd ||
        input.selectionStart!==input.value.length ||
        ['ArrowLeft','ArrowRight','Home','End'].includes(e.key))){
      historyIndex=-1;historyDraft='';historyRows=[];
    }
    if((e.key==='ArrowUp'||e.key==='ArrowDown')&&!e.repeat&&!e.shiftKey&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&
      !e.isComposing&&!composing&&e.keyCode!==229&&!state.accountChanged){
      // Navigating sent text is independent of the agent, queued work and file uploads.
      const rows=historyIndex>=0?historyRows:state.messages.filter(row=>row?.role==='user'&&typeof row.text==='string'&&row.text.trim());
      if(rows.length){
        const atStart=input.selectionStart===0&&input.selectionEnd===0;
        const canStart=e.key==='ArrowUp'&&(historyIndex>=0||!input.value||atStart);
        if(historyIndex>=0||canStart){
          e.preventDefault();
          if(historyIndex<0){historyDraft=input.value;historyRows=rows;historyIndex=rows.length;}
          if(e.key==='ArrowUp')historyIndex=Math.max(0,historyIndex-1);
          else if(historyIndex<rows.length)historyIndex++;
          if(historyIndex>=rows.length){historyIndex=-1;input.value=historyDraft;historyDraft='';historyRows=[];}
          else input.value=rows[historyIndex].text;
          if(input.setSelectionRange)input.setSelectionRange(input.value.length,input.value.length);
          persist();buttons();
        }
      }
    }
    if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&!composing&&e.keyCode!==229){
      e.preventDefault();if(!e.repeat)submit(e.ctrlKey);
    }
  });
  document.addEventListener('keydown',e=>{if(e.key==='Escape'){toggleWarning(false);attachMenu.hidden=true;plus.setAttribute('aria-expanded','false');}});
  document.addEventListener('click',e=>{if(!attachMenu.contains(e.target)&&!plus.contains(e.target)){attachMenu.hidden=true;plus.setAttribute('aria-expanded','false');}});
  async function readFiles(files){
    localReading++;renderAttachments();buttons();
    try{for(const file of files){
      if(!/^(image|audio|video)\//.test(file.type)){localAttachError='この種類は「＋ → ファイルを添付」から選んでください。';renderAttachments();continue;}
      if(file.size>12*1024*1024){localAttachError='12 MiB を超えるファイルは「＋ → ファイルを添付」から選んでください。';renderAttachments();continue;}
      try{
        const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('読込失敗'));reader.readAsDataURL(file);});
        send('paste',{name:file.name||'貼り付け画像',mime:file.type,data:String(data).split(',')[1]});
      }catch{localAttachError='添付を読み込めませんでした。「＋ → ファイルを添付」から選んでください。';renderAttachments();}
    }}finally{localReading--;renderAttachments();buttons();}
  }
  input.addEventListener('paste',e=>{const files=Array.from(e.clipboardData?.files||[]);if(files.length){e.preventDefault();void readFiles(files);}});
  form.addEventListener('dragover',e=>{if(Array.from(e.dataTransfer?.types||[]).includes('Files')){e.preventDefault();e.dataTransfer.dropEffect='copy';}});
  form.addEventListener('drop',e=>{const files=Array.from(e.dataTransfer?.files||[]);if(files.length){e.preventDefault();void readFiles(files);}});
  form.addEventListener('submit',e=>{e.preventDefault();submit(false);});
  model.addEventListener('change',()=>send('model',{id:model.value}));
  feed.addEventListener('scroll',trackScroll);

  function renderQueue(){
    const key=JSON.stringify([state.paused,state.queue,state.editingQueueId]);if(key===queueKey)return;
    const previous=queue.querySelector?.('.queue-edit-input');
    const previousId=previous?.dataset.id,previousText=previous?.value;
    queueKey=key;queue.hidden=!state.queue.length;queue.replaceChildren();
    if(queue.hidden)return;
    const head=el('div','queue-head',(state.paused?'一時停止中':state.editingQueueId?'編集を保存後に再開':'順番待ち')+' · '+state.queue.length+'件');
    if(state.paused&&state.pauseHint)head.append(el('span','pause-hint',state.pauseHint));
    if(state.paused)head.append(button('再開','primary',()=>send('resume')));
    const list=el('div','queue-list');
    for(const {id,text,displayText} of state.queue){
      const row=el('div','queue-row');const name=el('span','',displayText||text);name.title=displayText||text;
      if(state.editingQueueId===id){
        row.classList.add('queue-editor');
        const edit=label(el('textarea','queue-edit-input'),'待ち指示を編集');
        edit.dataset.id=id;edit.value=previousId===id?previousText:text;edit.rows=2;
        const save=button('変更を保存','primary',()=>{if(edit.value.trim())send('saveQueue',{id,text:edit.value});});
        save.disabled=!edit.value.trim();
        edit.addEventListener('input',()=>{save.disabled=!edit.value.trim();});
        row.append(edit,save,button('編集をやめる','',()=>send('cancelQueueEdit',{id})));
      }else row.append(name,button('待ち指示を編集','',()=>send('editQueue',{id})),button('今すぐ割り込み','icon',()=>send('promote',{id}),'interrupt'));
      row.append(
        button('待ち一覧から削除','icon',()=>send('remove',{id}),'close'));
      list.append(row);
    }
    queue.append(head,list);
    const activeEdit=list.querySelector?.('.queue-edit-input');
    if(activeEdit && previousId!==state.editingQueueId)activeEdit.focus({preventScroll:false});
  }
  function fileNode(file,removable){
    const row=el('div','attachment');
    if(typeof file.preview==='string'&&/^data:image\/jpeg;base64,/i.test(file.preview)){
      const img=el('img');img.src=file.preview;img.alt=file.name||'添付画像';
      const thumb=button('添付を拡大','thumb',()=>{
        const viewer=el('dialog','viewer'),large=img.cloneNode();
        viewer.append(button('閉じる','icon',()=>viewer.close(),'close'),large,el('div','',file.name));
        viewer.addEventListener('close',()=>viewer.remove());
        viewer.addEventListener('click',e=>{if(e.target===viewer)viewer.close();});
        document.body.append(viewer);viewer.showModal();
      });
      thumb.replaceChildren(img);row.append(thumb);
    }
    const text=el('div','attachment-text');text.append(el('span','attachment-name',file.name||'添付ファイル'));
    if(file.detail)text.append(el('span','attachment-detail',file.detail));row.append(text);
    if(removable)row.append(button('添付を外す','icon',()=>send('detach',{id:file.id}),'close'));return row;
  }
  function renderAttachments(){
    attachTray.replaceChildren();for(const a of state.attachments)if(!pendingAttachmentIds.has(a.id))attachTray.append(fileNode(a,true));
    attachTray.hidden=!attachTray.children.length;attachStatus.replaceChildren();
    const error=localAttachError||state.attachError;
    if(error){attachStatus.append(el('span','',error),button('エラーを閉じる','icon',()=>{localAttachError='';send('dismissAttachError');renderAttachments();},'close'));}
    else if(state.attaching||localReading>0)attachStatus.append(el('span','','添付を読み込み中…'));
    attachStatus.hidden=!error&&!state.attaching&&localReading===0;attachStatus.classList.toggle('error',!!error);
    desktopName.replaceChildren();desktopName.hidden=!state.desktop;
    if(state.desktop)desktopName.append(el('span','','接続中: '+state.desktop),button('マウス操作を切断','icon',()=>send('desktop'),'close'));
    desktopToggle.textContent=state.desktop?'マウス操作を切断':'マウス操作を接続';
  }
  function renderDesktopRequest(){
    const p=state.desktopRequest,key=JSON.stringify(p);if(key===desktopRequestKey)return;desktopRequestKey=key;desktopRequest.replaceChildren();if(!p)return;
    desktopRequest.append(el('strong','',p.title||'画面操作の許可'));
    if(p.detail)desktopRequest.append(el('p','',p.detail));
    if(typeof p.preview==='string'&&/^data:image\//i.test(p.preview)){const img=el('img','desktop-preview');img.src=p.preview;img.alt='操作対象の画面';desktopRequest.append(img);}
    const answer=allow=>{for(const b of desktopRequest.querySelectorAll('button'))b.disabled=true;send('desktopAnswer',{id:p.id,allow});};
    desktopRequest.append(button('許可','primary',()=>answer(true)),button('拒否','',()=>answer(false)));
  }
  function renderPermission(){
    const p=state.permission;
    if(requestId===(p?.id||null))return;
    requestId=p?.id||null;request.replaceChildren();
    if(!p)return;
    request.append(el('strong','',p.title||'操作の許可が必要です'));
    if(p.detail){
      const more=el('details');
      more.append(el('summary','','操作の詳細'),el('pre','',p.detail));request.append(more);
    }
    function answer(allow){
      for(const b of request.querySelectorAll('button'))b.disabled=true;
      send('permission',{id:p.id,allow});
    }
    request.append(button('今回だけ許可','primary',()=>answer(true)),button('拒否','',()=>answer(false)));
  }
  function messageNode(m){
    const n=el('article',m.role),body=el('div','body');
    if(m.role==='user'){
      n.setAttribute('aria-label','あなた');
      if(m.at&&Number.isFinite(Date.parse(m.at))){
        const date=new Date(m.at);
        const time=el('time','',date.toLocaleTimeString('ja-JP',{hour:'2-digit',minute:'2-digit'}));
        time.title=date.toLocaleString('ja-JP');n.append(time);
      }
      body.textContent=m.text;
    }else if(m.role==='assistant'){
      n.setAttribute('aria-label','Gemini');window.renderGeminiText(body,m.text);
    }else body.textContent=m.text;
    n.append(body);
    if(m.role==='assistant'){
      const copy=button('回答をコピー','copy-reply',async()=>{
        try{
          await navigator.clipboard.writeText(m.text);
          copy.replaceChildren(icon('check'));label(copy,'コピーしました');
          setTimeout(()=>{copy.replaceChildren(icon('copy'));label(copy,'回答をコピー');},1500);
        }catch{label(copy,'コピーできません。本文を選択して Ctrl+C を押してください。');}
      },'copy');
      n.append(copy);
    }
    if(Array.isArray(m.files)&&m.files.length){const files=el('div','message-files');for(const file of m.files)files.append(fileNode(file,false));n.append(files);}
    return n;
  }
  const activityOpen=new Map(),previewOpen=new Set();
  const measure=new ResizeObserver(entries=>{
    for(const {target:pre} of entries){
      const button=pre.nextElementSibling;
      if(button)button.hidden=!pre.parentElement.classList.contains('expanded')&&pre.scrollHeight<=pre.clientHeight+1;
    }
  });
  function readable(value){
    if(value==null)return '';
    if(typeof value==='string')return value;
    try{return JSON.stringify(value,null,2);}catch{return String(value);}
  }
  function executionNode(m,rowId){
    const thinking=m.role==='thinking';
    const statuses={pending:'待機中',in_progress:'実行中',completed:'完了',failed:'失敗',cancelled:'中止',unknown:'状態不明'};
    const statusName=thinking?(m.active?'in_progress':'completed'):(Object.hasOwn(statuses,m.status)?m.status:'unknown');
    const node=el('details',thinking?'thinking':'activity');
    node.dataset.status=statusName;
    node.open=activityOpen.has(rowId)?activityOpen.get(rowId):!thinking;
    node.addEventListener('toggle',()=>{if(node.isConnected)activityOpen.set(rowId,node.open);});
    const summary=el('summary'),dot=el('span','activity-dot');
    dot.setAttribute('aria-hidden','true');
    const heading=el('div','activity-heading');
    if(thinking){
      const seconds=typeof m.seconds==='number'&&Number.isFinite(m.seconds)&&m.seconds>=0?Math.round(m.seconds):null;
      heading.append(el('span','thinking-title',m.active?'思考中…':'思考'+(seconds===null?'':' '+seconds+'秒')));
    }else{
      heading.append(el('strong','',m.name||'操作'));
      if(m.text)heading.append(label(el('span','activity-title',readable(m.text)),m.text));
      heading.append(el('span','activity-status',statuses[statusName]));
    }
    summary.append(dot,heading,icon('chevron'));node.append(summary);
    summary.title=thinking?'Gemini の思考要約を表示・非表示':(m.name+' '+m.text).trim();
    if(thinking){node.append(el('div','thinking-body',readable(m.text)||'表示用の思考要約を待っています。'));return node;}
    const io=el('div','activity-io');
    for(const [field,labelText] of [['input','IN'],['output','OUT']]){
      const text=readable(m[field]);
      const section=el('section','activity-section'),head=el('div','activity-io-head');
      head.append(el('span','',labelText));
      const pre=el('pre','',text||(field==='output'&&statusName==='in_progress'?'実行中…':'—'));
      const key=rowId+':'+field;
      section.classList.toggle('expanded',previewOpen.has(key));
      section.append(head,pre);
      if(text){
        const toggle=button(previewOpen.has(key)?'短く表示':'続きを表示','activity-expand',()=>{
          const expanded=!previewOpen.has(key);
          if(expanded)previewOpen.add(key);else previewOpen.delete(key);
          section.classList.toggle('expanded',expanded);toggle.textContent=expanded?'短く表示':'続きを表示';
          label(toggle,toggle.textContent);
          toggle.setAttribute('aria-expanded',String(expanded));
        });
        toggle.hidden=true;
        toggle.setAttribute('aria-expanded',String(previewOpen.has(key)));section.append(toggle);
        measure.observe(pre);
      }
      io.append(section);
    }
    node.append(io);return node;
  }
  function renderMessages(){
    const unobserve=node=>node.querySelectorAll('.activity-section pre').forEach(pre=>measure.unobserve(pre));
    // Stable activity IDs retain the reader's expansion choices during streamed updates.
    for(let i=0;i<state.messages.length;i++){
      const row=state.messages[i],prev=messages.children[i];
      const rowId=row.role+':'+(row.id||i);
      const key=JSON.stringify(row);
      if(prev?.rowKey===key)continue;
      const node=row.role==='activity'||row.role==='thinking'?executionNode(row,rowId):messageNode(row);
      node.rowKey=key;
      if(prev){unobserve(prev);prev.replaceWith(node);}else messages.append(node);
    }
    while(messages.children.length>state.messages.length){unobserve(messages.lastElementChild);messages.lastElementChild.remove();}
  }
  function render(next){

    if(historyIndex>=0 && (next.accountChanged ||
        (next.sessionId && state.sessionId && next.sessionId!==state.sessionId))){
      input.value=historyDraft;historyIndex=-1;historyRows=[];historyDraft='';
    }
    // A rapid shrink and regrowth can clamp scrollTop before the browser
    // emits scroll. Read the previous geometry before replacing any rows.
    if(following)trackScroll();
    state={...state,...next};
    version.textContent=state.version?'v'+state.version:'';
    if(!Array.isArray(state.attachments))state.attachments=[];
    if(next.type==='state'){sending=false;for(const id of pendingAttachmentIds)if(!state.attachments.some(a=>a.id===id))pendingAttachmentIds.delete(id);}
    persist();
    title.textContent=state.title||'新しい会話';
    title.title=[state.title,state.folder].filter(Boolean).join('\n');
    modeName.textContent=state.danger?'自動許可':'通常';
    mode.classList.toggle('on',!!state.danger);
    label(mode,state.danger?'デンジャラス ON · クリックで通常に戻す':'通常モード · デンジャラスの設定');
    if(state.danger)toggleWarning(false);
    const opts=JSON.stringify(state.models);
    if(opts!==modelKey){
      modelKey=opts;model.replaceChildren();
      for(const it of state.models){
        const opt=el('option','',it.name||it.modelId);
        opt.value=it.modelId;model.append(opt);
      }
    }
    model.hidden=!state.models.length;model.disabled=!!state.accountChanged||state.busy;
    model.value=state.model||model.options[0]?.value||'';
    model.title=model.selectedOptions[0]?.textContent||'モデルを選択';
    const working=state.busy&&!state.permission;
    status.classList.toggle('working',working);
    status.textContent=state.accountChanged?'アカウント変更後は新しい会話を開いてください。':working?(state.status==='Gemini が回答中…'?'回答中…':state.status||'処理中…'):'';
    renderMessages();renderPermission();renderDesktopRequest();renderAttachments();renderQueue();buttons();
    // Ignore a layout clamp, but still honor the next upward user scroll.
    if(following&&feed.clientHeight)lastTop=Math.min(lastTop,feed.scrollTop);
    requestAnimationFrame(followEnd);
  }
  window.addEventListener('message',e=>{
    if(e.data?.type==='state')render(e.data);
    else if(e.data?.type==='restoreDraft'&&typeof e.data.text==='string'){
      if(!input.value.trim()){input.value=e.data.text;persist();buttons();}
      if(e.data.reason)status.textContent=e.data.reason;
    }
  });
  window.addEventListener('pagehide',persist);
  render(state);send('ready');
})();
