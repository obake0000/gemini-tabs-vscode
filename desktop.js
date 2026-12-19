'use strict';
const {spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const {randomUUID}=require('node:crypto');
const {createInterface}=require('node:readline');
const script=path.join(__dirname,'window_tools.py');
function python(){
  const base=path.join(process.env.LOCALAPPDATA,'Programs','Python');
  for(const ver of ['Python313','Python312','Python311','Python314']){
    const file=path.join(base,ver,'python.exe');if(fs.existsSync(file))return file;
  }
  throw Error('画面操作用の Python が見つかりません。');
}
function native(request){
  return new Promise((resolve,reject)=>{
    const proc=spawn(python(),['-E','-P','-X','utf8',script],{cwd:__dirname,windowsHide:true,shell:false});
    let buffer='',errors='';
    const timer=setTimeout(()=>proc.kill(),15000);
    proc.stdout.setEncoding('utf8');proc.stderr.setEncoding('utf8');
    proc.stdout.on('data',s=>{buffer+=s;if(buffer.length>24000000)proc.kill();});
    proc.stderr.on('data',s=>{errors=(errors+s).slice(-300);});
    proc.on('error',reject);proc.stdin.on('error',()=>{});
    proc.on('close',()=>{
      clearTimeout(timer);
      try{
        const data=JSON.parse(buffer);
        if(data.error)reject(Error(data.error));else resolve(data);
      }catch{reject(Error('窓の操作に失敗しました。'+errors.slice(-130)));}
    });
    proc.stdin.end(JSON.stringify(request));
  });
}
const actions={click:'クリック',double_click:'ダブルクリック',right_click:'右クリック',
  move:'カーソルの移動',scroll_up:'上にスクロール',scroll_down:'下にスクロール'};
const tools=[
  {name:'window_snapshot',description:'Read the one user-selected window with permission. Returns a screenshot with its pixel dimensions. Use before each pointer action.',
    inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'window_mouse',description:'Request one visible mouse action on the selected window using coordinates from the last window_snapshot. Origin is upper left. Re-capture after each action. On denial stop.',
    inputSchema:{type:'object',properties:{action:{type:'string',enum:Object.keys(actions)},x:{type:'integer',minimum:0},y:{type:'integer',minimum:0}},required:['x','y','action'],additionalProperties:false}}
];
const result=text=>({content:[{type:'text',text}]});
class WindowLink {
  constructor(target,approve,active){
    this.target=target;this.approve=approve;this.active=active;
    this.pipe='\\\\.\\pipe\\gemini-tabs-'+randomUUID();
    this.clients=new Set();
    this.config={name:'selected_window',command:python(),args:['-I','-X','utf8',script,'relay',this.pipe],env:[]};
  }
  async open(){
    this.server=net.createServer(socket=>{
      if(this.closed){socket.destroy();return;}
      this.clients.add(socket);socket.on('close',()=>this.clients.delete(socket));socket.on('error',()=>{});
      const lines=createInterface({input:socket,crlfDelay:Infinity});
      lines.on('error',()=>socket.destroy());
      lines.on('line',async line=>{
        let m;
        try{m=JSON.parse(line);}catch{socket.destroy();return;}
        if(m.id==null){socket.write('\n');return;}
        let response;
        try{response={result:await this.rpc(m.method,m.params||{})};}
        catch(e){response={result:{...result(e.message),isError:true}};}
        if(!socket.destroyed)socket.write(JSON.stringify({jsonrpc:'2.0',id:m.id,...response})+'\n');
      });
    });
    await new Promise((resolve,reject)=>{
      this.server.once('error',reject);this.server.listen(this.pipe,resolve);
    });
    return this;
  }
  async rpc(method,params){
    if(method==='initialize')return {protocolVersion:params.protocolVersion,
      serverInfo:{name:'selected_window',version:'1.0.0'},capabilities:{tools:{}}};
    if(method==='tools/list')return {tools};
    if(method!=='tools/call')return {};
    if(!this.active()||this.closed||this.locked)throw Error('接続されていないか、確認中です。');
    const token=this.active();
    const check=()=>{if(this.closed||!token||this.active()!==token)throw Error('この指示は終了しました。');};
    this.locked=true;
    try{
      const target=this.target;
      if(params.name==='window_snapshot'){
        const shot=await native({cmd:'capture',target});check();
        if(!await this.approve('この画面を Gemini に送信しますか？',target.title,shot.preview))throw Error('画面の送信は拒否されました。再試行せず停止してください。');
        check();this.last={width:shot.width,height:shot.height,token,at:Date.now()};
        return {content:[{type:'text',text:'Selected window: '+shot.width+' × '+shot.height+' pixels.'},
          {type:'image',mimeType:'image/jpeg',data:shot.data}]};
      }
      if(params.name!=='window_mouse')throw Error('不明な操作です。');
      const last=this.last;this.last=null;
      if(!last||last.token!==token||Date.now()-last.at>120000)throw Error('先に window_snapshot で画面を確認してください。');
      const {action,x,y}=params.arguments||{};
      if(!Object.hasOwn(actions,action)||!Number.isInteger(x)||!Number.isInteger(y))throw Error('無効な座標または操作です。');
      const req={target,action,x,y,width:last.width,height:last.height};
      const mark=await native({cmd:'mark',...req});check();
      if(!await this.approve('赤い印の位置で'+actions[action]+'しますか？',target.title+'  ('+x+', '+y+')',mark.preview))
        throw Error('マウス操作は拒否されました。再試行せず停止してください。');
      check();
      await native({cmd:'apply',...req,sample:mark.sample});
      return result('操作しました。最新の状態は window_snapshot で確認してください。');
    }finally{this.locked=false;}
  }
  close(){
    this.closed=true;this.last=null;
    for(const c of this.clients)c.destroy();
    this.server?.close();
  }
}
module.exports={native,WindowLink};
