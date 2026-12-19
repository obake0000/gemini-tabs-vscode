'use strict';
const {prepare}=require('./media-input');
const {native,WindowLink}=require('./desktop');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const kinds=['jpg','jpeg','png','mp4','mov','m4v','webm','mkv','avi','mp3','wav','m4a','aac','ogg','flac','opus'];
const summary=({id,name,detail,preview})=>({id,name,detail,preview});
const size=f=>f.blocks.reduce((n,b)=>n+(b.data?.length||0),0);
const isInput=type=>['pickFiles','screenshot','pasteFiles','paste','desktop','detach','desktopAnswer','dismissAttachError'].includes(type);
class Attachments {
  constructor(v,state,paint,active){
    Object.assign(this,{v,state,paint,active,items:[],pending:Promise.resolve(),count:0});
    Object.assign(state,{attachments:[],attaching:false,attachError:'',desktop:'',desktopRequest:null});
  }
  async choose(placeholder){
    const windows=await native({cmd:'list'});
    const item=await this.v.window.showQuickPick(windows.map(w=>({
      label:w.title,description:w.width+' × '+w.height,win:w
    })),{placeHolder:placeholder,matchOnDescription:true});
    return item?.win;
  }
  async add(input){
    if(this.items.length>=6)throw Error('添付は1回6件までです。');
    if(input.data&&input.data.length>17*1024*1024)throw Error('大きなファイルは「ファイルを添付」で選択してください。');
    if(input.path&&!/^[a-z]:[\\/]/i.test(input.path))throw Error('ローカルファイルを選んでください。');
    const item=await prepare(input);
    if(this.closed)return;
    if([...this.items,item].reduce((n,f)=>n+size(f),0)>24*1024*1024)throw Error('変換後の添付容量が大きすぎます。分けて送ってください。');
    this.items.push(item);this.sync();
  }
  sync(){
    this.state.attachments=this.items.map(summary);
    this.paint();
  }
  async read(msg){
    if(this.closed)return;
    if(msg.type==='desktop'){
      if(this.state.busy)throw Error('マウス接続は回答が終わってから開始してください。');
      const target=await this.choose('操作する窓を選択。スクショ送信、マウス操作は毎回プレビューで確認します。');
      if(!target||this.closed)return;
      if(this.state.busy)throw Error('回答が終わってから接続してください。');
      const link=new WindowLink(target,(...a)=>this.approve(...a),this.active);
      try{await link.open();}catch(e){link.close();throw e;}
      if(this.closed){link.close();return;}
      this.link=link;this.state.desktop=target.title;return;
    }
    if(msg.type==='screenshot'){
      const target=await this.choose('添付する窓を選択。範囲指定は Win+Shift+S → Ctrl+V');
      if(!target||this.closed)return;
      const shot=await native({cmd:'capture',target});
      return this.add({name:'スクリーンショット.jpg',mime:'image/jpeg',data:shot.data});
    }
    if(msg.type==='paste'){
      if(typeof msg.data!=='string'||!msg.data)throw Error('貼り付けたデータを取得できませんでした。');
      return this.add({name:path.basename(String(msg.name||'画像.png')),mime:String(msg.mime||''),data:msg.data});
    }
    let paths;
    if(msg.type==='pasteFiles'){
      const paste=await native({cmd:'paste'});
      if(paste.data)return this.add({name:'クリップボード.png',mime:'image/png',data:paste.data});
      paths=paste.paths;
    }else{
      const selected=await this.v.window.showOpenDialog({canSelectFiles:true,canSelectFolders:false,canSelectMany:true,
        title:'画像・動画・音声を添付',filters:{'メディア':kinds}});
      paths=selected?.map(uri=>uri.fsPath);
    }
    for(const file of paths||[]){
      if(this.closed)return;
      await this.add({name:path.basename(file),path:file});
    }
  }
  handle(m){
    if(m.type==='desktopAnswer'){
      if(this.state.desktopRequest?.id===m.id)this.finish(m.allow===true);
      return;
    }
    if(m.type==='dismissAttachError'){this.state.attachError='';this.paint();return;}
    if(m.type==='detach'){this.items=this.items.filter(f=>f.id!==m.id);this.sync();return;}
    if(m.type==='desktop'&&this.link){
      this.finish(false);this.link.close();this.link=null;this.state.desktop='';this.paint();return;
    }
    this.count++;this.state.attaching=true;this.state.attachError='';this.paint();
    return this.pending=this.pending.then(()=>this.read(m)).catch(e=>{this.state.attachError=e.message;})
      .finally(()=>{this.state.attaching=--this.count>0;if(!this.closed)this.paint();});
  }
  take(m){
    const ids=new Set(Array.isArray(m.attachmentIds)?m.attachmentIds:[]);
    if(!ids.size)return m;
    const files=this.items.filter(f=>ids.has(f.id));
    if(files.length!==ids.size){this.state.attachError='添付を選び直してください。';this.paint();return null;}
    this.items=this.items.filter(f=>!ids.has(f.id));
    this.state.attachments=this.items.map(summary);
    return {type:m.type,text:String(m.text||'').trim()||'添付した内容を確認してください。',files};
  }
  approve(title,detail,preview){
    if(this.closed||this.answer||!this.active())return Promise.resolve(false);
    return new Promise(resolve=>{
      this.answer=resolve;
      this.state.desktopRequest={id:randomUUID(),title,detail,preview};
      this.watch=setTimeout(()=>this.finish(false),90000);
      this.paint();
    });
  }
  finish(ok){
    if(!this.answer)return;
    const answer=this.answer;this.answer=null;clearTimeout(this.watch);
    this.state.desktopRequest=null;answer(ok);if(!this.closed)this.paint();
  }
  dispose(){this.closed=true;this.finish(false);this.link?.close();this.items=[];}
}
function promptBlocks(job,connected){
  const blocks=[];
  if(connected)blocks.push({type:'text',text:'選択した窓の画面確認は window_snapshot、マウス操作は window_mouse のみ使用。拒否されたら止めてください。'});
  for(const f of job.files||[]){
    blocks.push({type:'text',text:'添付ファイル '+JSON.stringify(f.name)+' ('+f.detail+')'},...f.blocks);
  }
  blocks.push({type:'text',text:job.text});
  return blocks;
}
module.exports={Attachments,isInput,summary,promptBlocks};
