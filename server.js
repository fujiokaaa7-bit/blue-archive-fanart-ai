"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
try { if (fs.existsSync(path.join(__dirname, ".env"))) {
  if (process.loadEnvFile) process.loadEnvFile(path.join(__dirname, ".env"));
  else require("dotenv").config({path:path.join(__dirname,".env")});
} } catch { console.warn(".env を読み込めませんでした"); }

const STUDENTS = path.join(__dirname,"data","students.json");
const HISTORY = path.join(__dirname,"data","history.json");
const SIZES = ["1024x1024","1024x1536","1536x1024"];
const QUALITIES = ["low","medium","high"];
const MAX_IMAGE = 10*1024*1024;
const MAX_BODY = 15*1024*1024;
const safeNote = "全年齢向けの非性的なファンアート。すべての人物に適切な服を着せ、性的・露骨な描写は行わない。参考資料の人物の特徴だけを参考にし、既存画像の構図や画像そのものを複製しない。";
const restricted = /(?:まくり上げ|めくり上げ|スカート.{0,8}(?:めく|まく|持ち上げ)|全裸|裸|脱衣|下着|パンツ姿|パンティ|ブラジャー|性行為|性交|性的|エロ|猥褻|わいせつ|乳首|性器|局部|露出|透け透け|nsfw|nude|nudity|naked|lingerie|underwear|panties|bra\b|topless|bottomless|sexual|erotic|hentai|explicit|porn|undress|striptease|nipples?|genitals?)/iu;
function validatePrompt(p) {
  if(typeof p!=="string" || !p.trim() || p.length>6000) throw Object.assign(new Error("指示を1〜6000文字で入力してください。"),{status:400});
  if(restricted.test(p.normalize("NFKC"))) throw Object.assign(new Error("全年齢向けの衣服・シーンのみ対応しています。"),{status:400});
  return p.trim()+"\n"+safeNote;
}
function decodeImage(value) {
  const m=typeof value==="string"&&value.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if(!m) throw Object.assign(new Error("PNG・JPEG・WebP画像を選択してください。"),{status:400});
  const bytes=Buffer.from(m[2],"base64");
  const type=m[1];
  const isPng=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const isJpeg=bytes[0]===255&&bytes[1]===216;
  const isWebp=bytes.subarray(0,4).toString()==="RIFF"&&bytes.subarray(8,12).toString()==="WEBP";
  if(!bytes.length||bytes.length>MAX_IMAGE||!(type==="image/png"&&isPng||type==="image/jpeg"&&isJpeg||type==="image/webp"&&isWebp)) throw Object.assign(new Error("画像形式が不正、または10MBを超えています。"),{status:400});
  return {bytes,type,ext:type.split("/")[1].replace("jpeg","jpg")};
}
function createServer({env=process.env,fetcher=globalThis.fetch,recordHistory=true}={}) {
  let active=0;
  const counters=new Map();
  const generated=new Map();
  function remember(images){const now=Date.now();for(const [key,end] of generated)if(end<=now)generated.delete(key);for(const image of images){generated.set(crypto.createHash("sha256").update(image).digest("hex"),now+60*60*1000);}while(generated.size>200)generated.delete(generated.keys().next().value);}
  const token=env.ADMIN_TOKEN||"";
  const tokenValid=token.length>=16&&!/^(?:change-this|replace-with)/i.test(token);
  const isAdmin=req=>{
    const provided=req.headers["x-admin-token"];
    if(!tokenValid||typeof provided!=="string"||provided.length>512)return false;
    const a=Buffer.from(token),b=Buffer.from(provided);
    return a.length===b.length&&crypto.timingSafeEqual(a,b);
  };
  const model=env.OPENAI_IMAGE_MODEL||"gpt-image-2.5-flare";
  const upscaleEnabled=env.ENABLE_UPSCALE!=="false"&&!!env.REPLICATE_API_TOKEN;
  const publicPaid=env.ALLOW_PUBLIC_GENERATION!=="false";
  function json(res,status,data){res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"});res.end(JSON.stringify(data));}
  function fail(message,status=400){throw Object.assign(new Error(message),{status});}
  function readHistory(){try{const a=JSON.parse(fs.readFileSync(HISTORY,"utf8"));return Array.isArray(a)?a.map(({id,createdAt,prompt,size,quality})=>({id,createdAt,prompt,size,quality})):[];}catch{return [];}}
  function log(prompt,size,quality){if(!recordHistory)return;try{fs.writeFileSync(HISTORY,JSON.stringify([{id:crypto.randomUUID(),createdAt:new Date().toISOString(),prompt,size,quality},...readHistory()].slice(0,100)));}catch{console.warn("履歴の保存に失敗");}}
  async function body(req){const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY)fail("送信データが大きすぎます。",413);chunks.push(chunk);}try{return JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{fail("JSON形式が正しくありません。");}}
  function chargeGate(req){
    if(isAdmin(req))return;
    if(req.headers["x-admin-token"])fail("管理者トークンが正しくありません。",401);
    if(!publicPaid)fail("画像生成・編集は開発者専用です。管理者トークンを入力してください。",401);
    const now=Date.now(), ip=req.socket.remoteAddress||"unknown";
    for(const [k,v] of counters)if(v.expires<=now)counters.delete(k);
    let entry=counters.get(ip);
    if(!entry){entry={count:0,expires:now+60*60*1000};counters.set(ip,entry);}
    if(entry.count>=8)fail("利用回数の上限に達しました。1時間後に再度お試しください。",429);
    entry.count++;
  }
  async function openai(endpoint,bodyObject,form=false){
    if(!env.OPENAI_API_KEY)fail("OPENAI_API_KEY が未設定です。",503);
    const response=await fetcher("https://api.openai.com/v1/images/"+endpoint,{method:"POST",headers:{Authorization:"Bearer "+env.OPENAI_API_KEY,...(form?{}:{"Content-Type":"application/json"})},body:form?bodyObject:JSON.stringify(bodyObject),signal:AbortSignal.timeout(180000)});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)fail(result.error?.message||"画像APIでエラーが発生しました。",response.status);
    const images=(result.data||[]).map(x=>typeof x.b64_json==="string"?"data:image/png;base64,"+x.b64_json:null).filter(Boolean);
    if(!images.length)fail("画像データを取得できませんでした。",502);
    return images;
  }
  const server=http.createServer(async(req,res)=>{
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("X-Frame-Options","DENY");
    res.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    const p=new URL(req.url,"http://localhost").pathname;
    try{
      if(req.method==="GET"){
        if(p==="/health"){res.writeHead(200,{"Content-Type":"text/plain"});return res.end("ok");}
        if(p==="/api/students"||p==="/data/students.json"){return json(res,200,JSON.parse(fs.readFileSync(STUDENTS,"utf8")));}
        if(p==="/api/status")return json(res,200,{version:"0.5.1",imageConfigured:!!env.OPENAI_API_KEY,upscaleConfigured:upscaleEnabled,admin:isAdmin(req),adminConfigured:tokenValid,publicGeneration:publicPaid,model,developerUnlimited:true});
        if(p==="/api/admin/status"){if(!isAdmin(req))return json(res,401,{authenticated:false,error:tokenValid?"管理者トークンが正しくありません。":"サーバーのADMIN_TOKENが未設定、または短すぎます。"});return json(res,200,{authenticated:true,unlimitedAppQuota:true});}
        if(p==="/api/history"){if(!isAdmin(req))fail("管理者認証に失敗しました。",401);return json(res,200,readHistory());}
        if(p==="/"||p==="/index.html"){res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-cache"});return res.end(fs.readFileSync(path.join(__dirname,"public","index.html")));}
        if(p==="/favicon.ico"){res.writeHead(204);return res.end();}
      }
      if(req.method==="POST"&&["/api/generate","/api/edit","/api/upscale"].includes(p)){
        if(p==="/api/upscale"&&!upscaleEnabled)fail("4倍高画質化は未設定、または無効です。",403);
        if(active>=2)fail("処理中です。少し待ってからお試しください。",429);
        // Authenticate before reading request bodies or calling billable APIs.
        chargeGate(req);
        active++;
        try{
          const data=await body(req);
          if(!data||typeof data!=="object"||Array.isArray(data))fail("入力が正しくありません。");
          if(p==="/api/upscale"){
            const {bytes,type,ext}=decodeImage(data.image);
            const key=crypto.createHash("sha256").update(data.image).digest("hex");
            if(!generated.has(key)||generated.get(key)<=Date.now())fail("直近1時間以内にこのサーバーで生成・編集された画像を選択してください。",400);
            const Replicate=require("replicate");
            const replicate=new Replicate({auth:env.REPLICATE_API_TOKEN});
            const output=await replicate.run("nightmareai/real-esrgan",{input:{image:new File([bytes],"input."+ext,{type}),scale:4,face_enhance:false}});
            const first=Array.isArray(output)?output[0]:output;
            let imageBytes;
            if(first instanceof ReadableStream)imageBytes=Buffer.from(await new Response(first).arrayBuffer());
            else{
              const url=new URL(typeof first==="string"?first:first?.url?.());
              if(url.protocol!=="https:"||!/(^|\.)replicate\.delivery$/.test(url.hostname))fail("高画質化結果のURLが不正です。",502);
              const r=await fetcher(url,{redirect:"error",signal:AbortSignal.timeout(90000)});
              if(!r.ok)fail("高画質化画像を取得できませんでした。",502);
              imageBytes=Buffer.from(await r.arrayBuffer());
            }
            if(!imageBytes.length||imageBytes.length>64*1024*1024)fail("高画質化結果の容量が大きすぎます。",502);
            const mime=imageBytes[0]===255&&imageBytes[1]===216?"image/jpeg":imageBytes.subarray(0,4).toString()==="RIFF"?"image/webp":"image/png";
            return json(res,200,{image:"data:"+mime+";base64,"+imageBytes.toString("base64")});
          }
          const prompt=validatePrompt(data.prompt);
          const size=SIZES.includes(data.size)?data.size:"1024x1536";
          const quality=QUALITIES.includes(data.quality)?data.quality:"medium";
          let images;
          if(p==="/api/edit"){
            const {bytes,type,ext}=decodeImage(data.image);
            const key=crypto.createHash("sha256").update(data.image).digest("hex");
            if(!generated.has(key)||generated.get(key)<=Date.now())fail("直近1時間以内にこのサーバーで生成・編集された画像を選択してください。",400);
            const form=new FormData();
            form.append("model",model);
            form.append("prompt",prompt);
            form.append("image",new Blob([bytes],{type}),"source."+ext);
            form.append("size",size);
            form.append("quality",quality);
            images=await openai("edits",form,true);
          }else images=await openai("generations",{model,prompt,size,quality,n:1});
          remember(images);
          log(data.prompt,size,quality);
          return json(res,200,{images});
        }finally{active--;}
      }
      return json(res,404,{error:"ページが見つかりません。"});
    }catch(e){if(!res.headersSent)json(res,e.status||500,{error:e.status?e.message:"処理に失敗しました。時間をおいて再度お試しください。"});else res.end();if(!e.status)console.error("request failed",e.name);}
  });
  return server;
}
if(require.main===module)createServer().listen(Number(process.env.PORT)||3000,"0.0.0.0",()=>console.log("Blue Archive FanArt AI v0.5.1 ready"));
module.exports={createServer,validatePrompt,decodeImage};
