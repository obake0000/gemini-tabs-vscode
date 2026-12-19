'use strict';
const {randomBytes}=require('node:crypto');

// No remote resources, HTML from the account, or persistent webview state.
function html(brand) {
  const nonce=randomBytes(18).toString('hex');
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;padding:6px 12px 10px;color:var(--vscode-foreground);background:var(--vscode-sideBar-background);font:var(--vscode-font-size,13px)/1.45 var(--vscode-font-family,sans-serif)}
[hidden]{display:none!important}.top,.pair{display:flex;align-items:center;justify-content:space-between;gap:5px}
.top{color:var(--vscode-descriptionForeground)}#status{font-size:.94em}#status[data-ready="true"]::before{content:"";display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--vscode-testing-iconPassed,#42ba95);margin-right:5px}
h3,p{margin:0}h3{font-size:1em;font-weight:500;color:var(--vscode-descriptionForeground)}
#email{font-weight:600;overflow-wrap:anywhere;user-select:text;-webkit-user-select:text;font-size:1.04em;unicode-bidi:plaintext}
#details{margin-top:2px;overflow-wrap:anywhere;color:var(--vscode-descriptionForeground)}
button{font:inherit;min-height:29px;border-radius:4px;border:1px solid var(--vscode-button-border,transparent);background:var(--vscode-button-secondaryBackground,#394650);color:var(--vscode-button-secondaryForeground,#fff);padding:4px 6px;cursor:pointer}
button:hover{background:var(--vscode-button-secondaryHoverBackground,#476171)}button:focus-visible{outline:2px solid var(--vscode-focusBorder,#44aaff);outline-offset:1px}button:disabled{opacity:.6;cursor:wait}
#refresh{background:none;color:var(--vscode-textLink-foreground,#3794ff);border:none;padding:0 2px;min-height:24px}#refresh:hover{text-decoration:underline}
#actions{display:flex;gap:6px;margin-top:9px;flex-wrap:wrap}#actions:empty{margin:0}
#actions button{flex:auto}#actions button[data-action="login"],#actions button[data-action="switch"]{background:var(--vscode-button-background,#0869aa);color:var(--vscode-button-foreground,#fff)}
#actions button[data-action="login"]:hover,#actions button[data-action="switch"]:hover{background:var(--vscode-button-hoverBackground,#1177bb)}
#usage{font-size:.94em}.meter{margin-top:7px}.meter-detail{margin-top:2px;font-size:.86em;color:var(--vscode-descriptionForeground)}.rail{height:5px;border-radius:5px;margin-top:3px;overflow:hidden;background:var(--vscode-progressBar-background,#568cbe);background:color-mix(in srgb,currentColor 15%,transparent)}.fill{height:100%;background:var(--vscode-progressBar-background,#3794ff)}
@media(max-width:209px){body{padding:4px 7px}#actions button{width:100%}}
</style></head><body>
<div class="top"><span id="status" role="status">確認中…</span><button id="refresh" data-action="refresh" title="アカウント情報を更新">↻ 更新</button></div>
<h3 id="label" hidden>メールアドレス</h3><p id="email" dir="auto"></p><p id="details" hidden></p>
<div id="actions" aria-label="${brand} のアカウント操作"></div><div id="usage"></div>
<script nonce="${nonce}">
const api=acquireVsCodeApi(), by=id=>document.getElementById(id);
let revision=-1;
function act(key,label){
  const b=document.createElement('button');b.dataset.action=key;b.textContent=label;by('actions').append(b);
}
function lock(busy){document.querySelectorAll('button').forEach(b=>b.disabled=!!busy)}
document.addEventListener('click',e=>{
  const action=e.target.dataset.action;
  if(action&&!e.target.disabled){lock(true);api.postMessage({action,revision})}
});
window.addEventListener('message',({data:d})=>{
  if(d?.type!=='account-view')return;
  revision=d.revision;
  const signed=d.state==='signedIn';
  by('status').dataset.ready=String(signed);
  by('status').textContent=({signedIn:'ログイン中',signedOut:'未ログイン',waiting:'ブラウザーで認証中',unknown:'確認できません'})[d.state]||'確認中…';
  by('label').hidden=!signed||!d.email;
  by('email').textContent=signed?d.email:'';
  by('details').hidden=!d.details;by('details').textContent=d.details;
  by('actions').replaceChildren();
  if(signed){
    if(d.canSwitch)act('switch','アカウントを切り替え');
    act('logout','ログアウト');
  }else if(d.state==='signedOut')act('login','ログイン');
  else if(d.state==='waiting')act('cancel','ログインを中止');
  by('usage').replaceChildren();
  if(signed)for(const u of d.usage){
    const box=document.createElement('div');box.className='meter';
    const row=document.createElement('div');row.className='pair';
    const label=document.createElement('span');label.textContent=u.label+'の使用量';
    const amount=document.createElement('span');amount.textContent=u.percent+'%';
    const rail=document.createElement('div'),fill=document.createElement('div');
    rail.className='rail';fill.className='fill';fill.style.width=u.percent+'%';
    rail.append(fill);row.append(label,amount);box.append(row,rail);
    if(u.detail){const sub=document.createElement('div');sub.className='meter-detail';sub.textContent=u.detail;box.append(sub);}
    by('usage').append(box);
  }
  lock(d.busy);
});
api.postMessage({action:'ready'});
</script></body></html>`;
}

function register(v,subscriptions,{id,brand,run,refresh}) {
  let current=null,revision=0,busy=false,disposed=false;
  let info={state:'loading',email:'',details:'',usage:[],canSwitch:false};
  function paint(){
    if(!disposed&&current?.visible)void Promise.resolve(current.webview.postMessage({
      ...info,type:'account-view',revision,busy
    })).catch(()=>{});
  }
  function update(d){
    const next={state:d.state,email:d.email||'',details:d.details||'',canSwitch:d.canSwitch!==false,
      usage:(d.usage||[]).filter(u=>Number.isFinite(u.percent)).map(u=>{
        const item={label:String(u.label),percent:Math.max(0,Math.min(100,Math.round(u.percent)))};
        if(typeof u.detail==='string'&&u.detail.trim())item.detail=u.detail.trim().slice(0,120);
        return item;
      })};
    if(next.state!==info.state||next.email!==info.email||next.details!==info.details||next.canSwitch!==info.canSwitch)revision++;
    info=next;paint();
  }
  const provider={resolveWebviewView(view){
    current=view;
    const w=view.webview;
    w.options={enableScripts:true,localResourceRoots:[]};
    const open=()=>{if(view===current&&view.visible){paint();if(!busy)void Promise.resolve(refresh()).catch(()=>update({state:'unknown'}));}};
    const events=[view.onDidChangeVisibility(open),w.onDidReceiveMessage(async message=>{
      if(disposed||current!==view||!view.visible)return;
      const action=message?.action;
      if(action==='ready'){open();return;}
      if(busy||message?.revision!==revision){paint();return;}
      const allowed={signedIn:info.canSwitch?['switch','logout']:['logout'],signedOut:['login'],waiting:['cancel']};
      if(action!=='refresh'&&!(allowed[info.state]||[]).includes(action)){paint();return;}
      busy=true;paint();
      try{if(action==='refresh')await refresh();else await run(action);}
      catch{void v.window.showWarningMessage(brand+' の設定を確認できません。更新を押してください。');}
      finally{busy=false;paint();}
    })];
    events.push(view.onDidDispose(()=>{if(current===view)current=null;events.forEach(e=>e.dispose());}));
    w.html=html(brand);
  }};
  subscriptions.push(v.window.registerWebviewViewProvider(id,provider),{dispose(){disposed=true;current=null;}});
  return {update,get visible(){return !!current?.visible;}};
}
module.exports={register,html};
