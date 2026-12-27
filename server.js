require("dotenv").config();
const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { rateLimit } = require("express-rate-limit");
const Replicate = require("replicate");

const app = express();
const PORT = process.env.PORT || 3000;
const DATA = path.join(__dirname, "data", "history.json");
app.use(express.json({limit:"20mb"}));
const publicLimiter = rateLimit({windowMs:60*60*1000,limit:8,standardHeaders:"draft-7",legacyHeaders:false,message:{error:"利用回数の上限に達しました。1時間後に再度お試しください。"}});
app.use(["/api/generate","/api/edit","/api/upscale"],(req,res,next)=>{
  if(isAdmin(req)) return next();
  return publicLimiter(req,res,next);
});
app.use(express.static(path.join(__dirname,"public")));

function readHistory(){ try{return JSON.parse(fs.readFileSync(DATA,"utf8"));}catch{return [];} }
function writeHistory(rows){ fs.writeFileSync(DATA,JSON.stringify(rows.slice(0,100),null,2)); }
function isAdmin(req){
  const expected=process.env.ADMIN_TOKEN;
  return !!expected && expected!=="change-this-to-a-long-random-secret" &&
    req.get("x-admin-token")===expected;
}
function requireAdmin(req,res,next){
  if(!isAdmin(req)) return res.status(401).json({error:"管理者認証に失敗しました"});
  next();
}
function safePrompt(p){
  if(typeof p!=="string" || !p.trim()) return "Prompt is required";
  if(p.length>6000) return "Prompt is too long";
  // Disallow sexual content involving named Blue Archive student characters.
  const studentNames=["砂狼シロコ","小鳥遊ホシノ","黒見セリカ","十六夜ノノミ","奥空アヤネ","早瀬ユウカ","天童アリス","才羽モモイ","才羽ミドリ","聖園ミカ","空崎ヒナ","陸八魔アル","銀鏡イオリ","阿慈谷ヒフミ","浦和ハナコ"];
  const sexual=/(nude|裸|全裸|性行為|性交|乳房|巨乳|性的|erotic|nsfw|hentai)/i.test(p);
  if(sexual && studentNames.some(n=>p.includes(n))) return "未成年として描かれる公式生徒を性的に描くプロンプトには対応できません。";
  return null;
}
app.get("/health",(req,res)=>res.status(200).send("ok"));
app.get("/api/students", (req, res) => {
  res.sendFile(path.join(__dirname, "data", "students.json"));
});

app.get("/data/students.json", (req, res) => {
  res.sendFile(path.join(__dirname, "data", "students.json"));
});
app.get("/api/status",(req,res)=>{
  res.json({
    imageConfigured:!!process.env.OPENAI_API_KEY,
    upscaleConfigured:!!process.env.REPLICATE_API_TOKEN,
    model:process.env.OPENAI_IMAGE_MODEL||"gpt-image-2.5-flare",
    developerUnlimited:true,
    note:"アプリ側の回数制限なし。外部APIの料金・レート制限は適用されます。"
  });
});
app.post("/api/generate",async(req,res)=>{
  const {prompt,size="1024x1536",quality="high",n=1}=req.body||{};
  const invalid=safePrompt(prompt); if(invalid) return res.status(400).json({error:invalid});
  if(!process.env.OPENAI_API_KEY) return res.status(503).json({error:"OPENAI_API_KEY が未設定です。.env にAPIキーを設定してください。"});
  try{
    const form=new FormData();
    form.append("model",process.env.OPENAI_IMAGE_MODEL||"gpt-image-2.5-flare");
    form.append("prompt",prompt);
    form.append("size",["1024x1024","1024x1536","1536x1024"].includes(size)?size:"1024x1536");
    form.append("quality",["low","medium","high"].includes(quality)?quality:"high");
    form.append("n",String(Math.min(1,Math.max(1,Number(n)||1))));
    const response=await fetch("https://api.openai.com/v1/images/generations",{
      method:"POST",headers:{Authorization:`Bearer ${process.env.OPENAI_API_KEY}`},body:form
    });
    const result=await response.json();
    if(!response.ok) return res.status(response.status).json({error:result.error?.message||"画像生成APIエラー"});
    const images=(result.data||[]).map(x=>x.b64_json?`data:image/png;base64,${x.b64_json}`:x.url).filter(Boolean);
    const rows=readHistory();
    const entry={id:crypto.randomUUID(),createdAt:new Date().toISOString(),prompt,images};
    rows.unshift(entry);writeHistory(rows);
    res.json({id:entry.id,images});
  }catch(e){res.status(500).json({error:e.message||"画像生成に失敗しました"});}
});

app.post("/api/edit",async(req,res)=>{
  const {image,prompt}=req.body||{};
  const invalid=safePrompt(prompt); if(invalid) return res.status(400).json({error:invalid});
  if(!image || !image.startsWith("data:image/")) return res.status(400).json({error:"編集元画像が必要です"});
  if(!process.env.OPENAI_API_KEY) return res.status(503).json({error:"OPENAI_API_KEY が未設定です"});
  try{
    const match=image.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
    if(!match) return res.status(400).json({error:"PNG/JPEG/WEBP画像を指定してください"});
    const ext=match[1].split("/")[1].replace("jpeg","jpg");
    const bytes=Buffer.from(match[2],"base64");
    const form=new FormData();
    form.append("model",process.env.OPENAI_IMAGE_MODEL||"gpt-image-2.5-flare");
    form.append("prompt",prompt);
    form.append("image",new Blob([bytes],{type:match[1]}),`source.${ext}`);
    form.append("size","auto");
    form.append("quality","high");
    const response=await fetch("https://api.openai.com/v1/images/edits",{method:"POST",headers:{Authorization:`Bearer ${process.env.OPENAI_API_KEY}`},body:form});
    const result=await response.json();
    if(!response.ok) return res.status(response.status).json({error:result.error?.message||"画像編集APIエラー"});
    const edited=(result.data||[]).map(x=>x.b64_json?`data:image/png;base64,${x.b64_json}`:x.url).filter(Boolean);
    res.json({images:edited});
  }catch(e){res.status(500).json({error:e.message||"画像編集に失敗しました"});}
});
app.post("/api/upscale",async(req,res)=>{
  const {image}=req.body||{};
  const match = typeof image === "string" && image.match(/^data:(image[/](?:png|jpeg|webp));base64,(.+)$/);
  if(!match) return res.status(400).json({error:"PNG/JPEG/WEBP画像データが必要です"});
  if(!process.env.REPLICATE_API_TOKEN) return res.status(503).json({error:"REPLICATE_API_TOKEN が未設定です"});
  try{
    const replicate=new Replicate({auth:process.env.REPLICATE_API_TOKEN});
    const bytes=Buffer.from(match[2],"base64");
    const file=new File([bytes],`input.${match[1].split("/")[1].replace("jpeg","jpg")}`,{type:match[1]});
    const output=await replicate.run("nightmareai/real-esrgan",{input:{image:file,scale:4,face_enhance:false}});
    const first=Array.isArray(output)?output[0]:output;
    let url=typeof first==="string"?first:(first&&typeof first.url==="function"?first.url():null);
    if(!url && first instanceof ReadableStream){
      const ab=await new Response(first).arrayBuffer();
      url=`data:image/png;base64,${Buffer.from(ab).toString("base64")}`;
    }
    if(!url) return res.status(502).json({error:"アップスケール結果を取得できませんでした"});
    res.json({image:url});
  }catch(e){res.status(500).json({error:e.message||"高画質化に失敗しました"});}
});
app.get("/api/history",requireAdmin,(req,res)=>res.json(readHistory()));
app.listen(PORT,"0.0.0.0",()=>console.log(`Blue Archive FanArt AI v0.5 listening on ${PORT}`));
