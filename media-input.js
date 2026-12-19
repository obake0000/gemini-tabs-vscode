'use strict';

const {randomUUID}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');

const MAX_INPUT=512*1024*1024;
const MAX_AUDIO_SECONDS=120;
const EXTENSIONS=new Set(['.jpg','.jpeg','.png','.mp4','.mov','.m4v','.webm','.mkv','.avi','.mp3','.wav','.m4a','.aac','.ogg','.flac','.opus']);

function binaries(){
  const roots=[path.join(process.env.LOCALAPPDATA||'', 'Microsoft','WinGet','Packages')];
  for(const root of roots){
    let dirs=[]; try{dirs=fs.readdirSync(root,{withFileTypes:true}).filter(d=>d.isDirectory()&&/^Gyan\.FFmpeg_/i.test(d.name)).map(d=>path.join(root,d.name));}catch{}
    for(const d of dirs){
      let subs=[];try{subs=fs.readdirSync(d,{withFileTypes:true}).filter(x=>x.isDirectory()).map(x=>path.join(d,x.name));}catch{}
      for(const s of subs){const bin=path.join(s,'bin'),ff=path.join(bin,'ffmpeg.exe'),fp=path.join(bin,'ffprobe.exe');if(fs.existsSync(ff)&&fs.existsSync(fp))return {ff,fp};}
    }
  }
  throw Error('winget 版 Gyan FFmpeg の実行ファイルが見つかりません。');
}
function run(exe,args,{timeout=30000,maxOutput=8*1024*1024}={}){
  return new Promise((resolve,reject)=>{
    const child=spawn(exe,args,{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});let out=[],err=[],size=0,done=false;
    const finish=(e,v)=>{if(done)return;done=true;clearTimeout(timer);e?reject(e):resolve(v);};
    child.stdout.on('data',b=>{size+=b.length;if(size>maxOutput){child.kill();finish(Error('変換結果が上限を超えました。'));}else out.push(b);});
    child.stderr.on('data',b=>{if(Buffer.concat(err).length<65536)err.push(b);});
    child.on('error',e=>finish(e));child.on('close',code=>code===0?finish(null,Buffer.concat(out)):finish(Error(Buffer.concat(err).toString('utf8').slice(-1400)||`FFmpeg 終了コード ${code}`)));
    const timer=setTimeout(()=>{child.kill();finish(Error('メディア処理が時間上限を超えました。'));},timeout);timer.unref?.();
  });
}
function seconds(n){return `${Number(n.toFixed(1))}秒`;}
function demuxer(ext){return ({'.jpg':'image2','.jpeg':'image2','.png':'image2','.mp4':'mov','.mov':'mov','.m4v':'mov','.m4a':'mov','.webm':'matroska','.mkv':'matroska','.avi':'avi','.mp3':'mp3','.wav':'wav','.aac':'aac','.ogg':'ogg','.opus':'ogg','.flac':'flac'})[ext];}
function inputArgs(ext,source){const fmt=demuxer(ext);return ['-protocol_whitelist','file,pipe','-f',fmt,...(fmt==='image2'?['-pattern_type','none']:[]),'-i',source];}
async function prepare({path:inputPath,data,name,mime}={}){
  if(typeof name!=='string'||!name.trim())throw Error('ファイル名 name を指定してください。');
  let ext=path.extname(name).toLowerCase();
  if(!EXTENSIONS.has(ext))throw Error('対応していない拡張子です。');
  if(mime&&!/^(image|audio|video)\//i.test(mime))throw Error('画像・動画・音声を選択してください。');
  if((inputPath==null)===(data==null))throw Error('path または data のどちらか一方を指定してください。');
  let source;
  if(inputPath!=null){
    if(typeof inputPath!=='string'||!path.isAbsolute(inputPath)||/^https?:\/\//i.test(inputPath))throw Error('path にはローカルの絶対パスを指定してください。');
    source=inputPath;const st=await fs.promises.stat(source);if(!st.isFile())throw Error('通常ファイルを指定してください。');if(st.size>MAX_INPUT)throw Error('入力ファイルは512MB以下にしてください。');
  }else{
    if(typeof data!=='string'||data.length>Math.ceil(MAX_INPUT*4/3)+16||data.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(data))throw Error('data は上限内の base64 文字列にしてください。');
  }
  const temp=await fs.promises.mkdtemp(path.join(os.tmpdir(),'codex-media-'));
  try{
    if(!source){source=path.join(temp,'input'+ext);const buf=Buffer.from(data,'base64');if(!buf.length||buf.length>MAX_INPUT)throw Error('入力データが空か512MBを超えています。');await fs.promises.writeFile(source,buf,{flag:'wx'});}
    const {ff,fp}=binaries();
    const probe=await run(fp,['-v','error',...inputArgs(ext,source),'-show_entries','format=duration:stream=codec_type,width,height,duration,nb_frames,r_frame_rate','-of','json'],{timeout:20000,maxOutput:256*1024});
    let info;try{info=JSON.parse(probe.toString('utf8'));}catch{throw Error('ファイルの形式を読み取れません。');}
    const streams=info.streams||[], isImage=/^\.(?:jpg|jpeg|png)$/.test(ext), isVideo=/^\.(?:mp4|mov|m4v|webm|mkv|avi)$/.test(ext), video=isVideo&&streams.find(s=>s.codec_type==='video'),audio=streams.some(s=>s.codec_type==='audio');
    const duration=Number(info.format?.duration||Math.max(0,...streams.map(s=>Number(s.duration)||0))||0);
    if(isImage&&!streams.some(s=>s.codec_type==='video'))throw Error('画像を読み取れません。');
    if(ext.match(/^\.(?:mp4|mov|m4v|webm|mkv|avi)$/)&&!video)throw Error('動画を読み取れません。');
    if(ext.match(/^\.(?:mp3|wav|m4a|aac|ogg|flac|opus)$/)&&!audio)throw Error('音声を読み取れません。');
    const blocks=[],detail=[];
    const audioLength=Number(streams.find(s=>s.codec_type==='audio')?.duration)||duration;
    const jpeg=async(args)=>await run(ff,['-nostdin','-v','error','-threads','1',...args,'-frames:v','1','-f','image2pipe','-vcodec','mjpeg','-pix_fmt','yuvj420p','pipe:1'],{timeout:30000,maxOutput:12*1024*1024});
    let preview;
    if(video){
      if(!(duration>0))throw Error('動画の長さを確認できません。');
      const [num,den]=String(video.r_frame_rate||'').split('/').map(Number);
      const step=num>0&&den>0?den/num:0.08;
      const end=Math.max(0,(Number(video.duration)||duration)-step);
      const count=Math.min(Number(video.nb_frames)||Infinity,duration<0.25?1:Math.min(6,Math.max(3,Math.ceil(duration/12))));
      const times=count===1?[0]:Array.from({length:count},(_,i)=>Math.min(end,(Number(video.duration)||duration)*i/(count-1)));
      for(let i=0;i<times.length;i++){
        const t=times[i];
        const frame=async second=>jpeg(['-ss',String(second),...inputArgs(ext,source),'-vf',"scale='min(1920,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease"]);
        let jpg=await frame(t),actual=t;
        if(!jpg.length){actual=Math.max(times[i-1]||0,t-Math.max(step,0.2));jpg=await frame(actual);}
        if(!jpg.length)throw Error('代表画像を切り出せませんでした。');
        times[i]=actual;
        if(i===0)preview=await jpeg(['-ss',String(actual),...inputArgs(ext,source),'-vf','scale=640:640:force_original_aspect_ratio=decrease']);
        blocks.push({type:'text',text:`動画 ${seconds(actual)} のフレーム`},{type:'image',mimeType:'image/jpeg',data:jpg.toString('base64')});
      }
      detail.push(`${times.length}枚の代表フレーム（${times.map(seconds).join('・')}）`);
      if(audio){const capped=Math.min(audioLength,MAX_AUDIO_SECONDS);const wav=await run(ff,['-nostdin','-v','error','-threads','1',...inputArgs(ext,source),'-t',String(capped),'-vn','-ac','1','-ar','16000','-c:a','pcm_s16le','-f','wav','pipe:1'],{timeout:60000,maxOutput:8*1024*1024});blocks.push({type:'audio',mimeType:'audio/wav',data:wav.toString('base64')});detail.push(capped<audioLength?`音声は先頭${seconds(capped)}のみ（全体${seconds(audioLength)}、120秒上限）`:`音声全体${seconds(capped)}`);}
      else detail.push('音声なし');
    }else if(audio){
      const capped=Math.min(audioLength,MAX_AUDIO_SECONDS);if(!(capped>0))throw Error('音声の長さを確認できません。');
      const wav=await run(ff,['-nostdin','-v','error','-threads','1',...inputArgs(ext,source),'-t',String(capped),'-vn','-ac','1','-ar','16000','-c:a','pcm_s16le','-f','wav','pipe:1'],{timeout:60000,maxOutput:8*1024*1024});
      blocks.push({type:'audio',mimeType:'audio/wav',data:wav.toString('base64')});detail.push(capped<audioLength?`音声は先頭${seconds(capped)}のみ（全体${seconds(audioLength)}、120秒上限）`:`音声全体${seconds(capped)}`);
      preview=await jpeg(['-f','lavfi','-i','color=c=white:s=320x240','-vf','drawtext=text=Audio:fontcolor=black:fontsize=32:x=(w-text_w)/2:y=(h-text_h)/2']);
    }else if(isImage){
      const jpg=await jpeg(inputArgs(ext,source).concat(['-vf',"scale='min(3000,iw)':'min(3000,ih)':force_original_aspect_ratio=decrease"]));
      preview=await jpeg(inputArgs(ext,source).concat(['-vf',"scale='min(990,iw)':'min(990,ih)':force_original_aspect_ratio=decrease"]));
      blocks.push({type:'image',mimeType:'image/jpeg',data:jpg.toString('base64')});detail.push('画像（JPEG）');
    }
    return {id:randomUUID(),name:name.trim(),preview:'data:image/jpeg;base64,'+preview.toString('base64'),detail:detail.join('。'),blocks};
  }finally{await fs.promises.rm(temp,{recursive:true,force:true});}
}
module.exports={prepare};
