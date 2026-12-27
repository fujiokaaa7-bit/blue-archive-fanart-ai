"use strict";
const $=id=>document.getElementById(id), store=window.FanArtStorage;
const profileFields=["hair","eyes","halo","features","silhouette","palette","outfit"];
const clothingFields=["top","bottom","layers","shoes","fabric","accessories"];
const kindLabel={generated:"生成",edited:"編集",upscaled:"4倍",legacy:"旧版"};
const state={students:[],profiles:new Map(),selectedId:"",variantNotes:{},ref:null,refUrl:"",selectEpoch:0,authToken:"",authEpoch:0,busy:false,api:{},works:[],current:null,previewUrl:"",galleryUrls:[],page:0,storageReady:false};
const PAGE_SIZE=18;
function el(tag,cls,text){const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;}
function normalized(s){return String(s||"").normalize("NFKC").toLowerCase().trim();}
function text(s,max=250){return typeof s==="string"?s.trim().slice(0,max):""}
function newId(){return crypto.randomUUID?crypto.randomUUID():(Date.now().toString(36)+"-"+Math.random().toString(36).slice(2));}
function bytes(n){if(!Number.isFinite(n))return "不明";if(n>=1024**3)return (n/1024**3).toFixed(1)+" GB";if(n>=1024**2)return (n/1024**2).toFixed(1)+" MB";return Math.round(n/1024)+" KB";}
function message(id,value,type=""){const e=$(id);e.textContent=value;e.className=id==="status"?"notice "+type:"message "+type;}
function status(value,type=""){message("status",value,type);}
function setOptions(node,values,first,previous=""){
  node.replaceChildren();
  if(first!==undefined){const opt=el("option",null,first);opt.value="";node.append(opt);}
  for(const value of values){const opt=el("option",null,value);opt.value=value;node.append(opt);}
  if([...node.options].some(x=>x.value===previous))node.value=previous;
}
function assignSelect(node,value,fallback){
  if(value&&![...node.options].some(x=>x.value===value)){const option=el("option",null,value);option.value=value;node.append(option);}
  node.value=value||fallback||node.options[0]?.value||"";
}
function catalog(){
  const base=state.students.map(s=>({...s,...(state.profiles.get(s.id)?{...state.profiles.get(s.id),source:s.source,profileStatus:"saved"}:{})}));
  const ids=new Set(base.map(s=>s.id));
  for(const p of state.profiles.values())if(!ids.has(p.id))base.push({...p,profileStatus:"saved"});
  return base;
}
function hasProfile(s){return profileFields.some(k=>text(s?.profile?.[k],350));}
function refreshCatalogOptions(){
  const list=catalog(), old=$("schoolFilter").value;
  setOptions($("schoolFilter"),[...new Set(list.map(s=>s.school).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"ja")),"すべての学園",old);
  $("dbCount").textContent=list.length+"件／外見メモ "+list.filter(hasProfile).length+"件";
  $("dbInfo").textContent="暫定名簿。外見メモは編集用の出発点です。未登録の生徒も追加できます。";
}
function renderStudents(){
  const q=normalized($("dbSearch").value), school=$("schoolFilter").value, pf=$("profileFilter").value;
  const list=catalog().filter(s=>(!school||s.school===school)&&(!q||normalized([s.name,s.school,s.club,...(s.aliases||[])].join(" ")).includes(q))&&(!pf||(pf==="filled"?hasProfile(s):!hasProfile(s))));
  const box=$("studentGrid");box.replaceChildren();
  if(!list.length){box.append(el("p","empty-list","該当する生徒がいません。名前を追加できます。"));return;}
  const fragment=document.createDocumentFragment();
  for(const s of list){
    const b=el("button","student"+(state.selectedId===s.id?" selected":""));b.type="button";b.setAttribute("aria-pressed",String(state.selectedId===s.id));
    b.append(el("span","student-symbol",s.name.slice(-2)));
    const content=el("span","student-text");content.append(el("strong",null,s.name),el("small",null,[s.school,s.club].filter(Boolean).join(" · ")||"所属未入力"));
    b.append(content);if(hasProfile(s)){const dot=el("span","dot");dot.title="外見メモあり";b.append(dot);}
    b.addEventListener("click",()=>selectStudent(s.id));fragment.append(b);
  }
  box.append(fragment);
}
function sourceNote(s){
  $("sourceNote").replaceChildren();
  if(s?.source&&/^https:\/\/(?:bluearchive\.jp|bluearchive\.wikiru\.jp|sh-anime\.shochiku\.co\.jp)\//.test(s.source)){
    const link=el("a",null,"キャラクター名簿の参照先");link.href=s.source;link.target="_blank";link.rel="noopener noreferrer";$("sourceNote").append(link,document.createTextNode("（外見メモの全項目を公式確認したものではありません）"));
  }
}
function setProfileFields(p){for(const x of profileFields){const node=document.querySelector('[data-profile="'+x+'"]');node.value=text(p?.[x],node.maxLength||350);}}
function collectFields(attr,fields){return Object.fromEntries(fields.map(k=>[k,document.querySelector("["+attr+'="'+k+'"]').value.trim()]).filter(x=>x[1]));}
function setClothing(p){for(const x of clothingFields)document.querySelector('[data-clothing="'+x+'"]').value=text(p?.[x],180);}
function setReference(blob){
  if(state.refUrl){URL.revokeObjectURL(state.refUrl);state.refUrl="";}
  state.ref=blob instanceof Blob?blob:null;
  $("refPreview").replaceChildren();
  if(state.ref){state.refUrl=URL.createObjectURL(state.ref);const img=el("img");img.src=state.refUrl;img.alt="参考画像";$("refPreview").append(img);}
  else $("refPreview").append(el("span",null,"参考資料なし"));
  $("useRef").checked=false;$("useRef").disabled=!state.ref;$("refConsent").checked=false;$("refConsent").disabled=true;
  $("removeRef").disabled=!state.ref;
}
function syncVariant(variants,value=""){
  setOptions($("variant"),Array.isArray(variants)?variants.filter(x=>typeof x==="string"&&x.length<=80&&!/バニーガール/.test(x)):[],"通常・自由指定",value);
  $("variantNote").value=state.variantNotes[$("variant").value]||"";
}
async function selectStudent(id,{keepClothing=false}={}){
  const s=catalog().find(x=>x.id===id);if(!s)return;
  const epoch=++state.selectEpoch;
  state.selectedId=s.id;state.variantNotes={...(s.variantNotes||{})};
  $("character").value=s.name;$("school").value=s.school||"";$("club").value=s.club||"";
  $("selectedBadge").textContent=s.name;
  $("profileStatus").textContent=state.profiles.has(id)?"保存済み":hasProfile(s)?"初期メモ・確認推奨":"未入力";
  setProfileFields(s.profile);syncVariant(s.variants);
  if(!keepClothing)setClothing({});
  sourceNote(s);setReference(null);message("profileMessage","");
  renderStudents();
  if(state.storageReady){
    try{const ref=await store.getProfileRef(s.id);if(epoch===state.selectEpoch&&ref?.blob instanceof Blob)setReference(ref.blob);}
    catch(e){if(epoch===state.selectEpoch)message("profileMessage","参考画像を読み込めませんでした。","error");}
  }
}
function freeCharacter(name=""){
  ++state.selectEpoch;state.selectedId="";state.variantNotes={};$("character").value=name;$("school").value="";$("club").value="";
  $("selectedBadge").textContent=name||"未選択";$("profileStatus").textContent="未入力";
  setProfileFields({});syncVariant([]);setClothing({});setReference(null);sourceNote(null);renderStudents();
  message("profileMessage","名前と外見メモを入力し、プロフィールを保存するとこのブラウザの名簿に追加できます。");
}
function rememberVariant(){
  const key=$("variant").value;
  state.variantNotes[key]=text($("variantNote").value,250);
}
function studentForName(name){return catalog().find(s=>normalized(s.name)===normalized(name)||(s.aliases||[]).some(a=>normalized(a)===normalized(name)));}
async function saveProfile(){
  const name=text($("character").value,80);
  if(!name){message("profileMessage","キャラクター名を入力してください。","error");return;}
  if(!state.storageReady){message("profileMessage","このブラウザで保存領域が利用できません。","error");return;}
  rememberVariant();
  const existing=studentForName(name);
  const id=existing?.id||"custom-"+newId();
  const variants=existing?.variants||[...$("variant").options].map(x=>x.value).filter(Boolean);
  const record={id,name:existing?.name||name,school:text($("school").value,100),club:text($("club").value,100),aliases:existing?.aliases||[],variants,profile:collectFields("data-profile",profileFields),variantNotes:{...state.variantNotes},updatedAt:new Date().toISOString()};
  try{
    await store.saveProfile(record,state.ref);
    state.profiles.set(id,record);state.selectedId=id;$("profileStatus").textContent="保存済み";$("selectedBadge").textContent=record.name;
    refreshCatalogOptions();renderStudents();message("profileMessage","プロフィールをこのブラウザに保存しました。","success");
  }catch(e){message("profileMessage","保存できませんでした。端末の空き容量を確認してください。","error");}
}
function safeName(name){return text(name,80).replace(/[\\/:*?"<>|]/g,"_")||"fanart";}
function downloadBlob(blob,filename){
  const url=URL.createObjectURL(blob),a=el("a");a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
function extension(blob){return blob.type==="image/jpeg"?"jpg":blob.type==="image/webp"?"webp":"png";}
function exportProfiles(){
  const data={format:"ba-fanart-profile-v1",profiles:[...state.profiles.values()]};
  downloadBlob(new Blob([JSON.stringify(data,null,2)],{type:"application/json"}),"fanart-profiles.json");
}
async function importProfiles(file){
  if(!file||file.size>5*1024*1024)throw Error("5MB以下のJSONファイルを選択してください。");
  const data=JSON.parse(await file.text());
  if(data.format!=="ba-fanart-profile-v1"||!Array.isArray(data.profiles)||data.profiles.length>1500)throw Error("プロフィールのバックアップ形式が正しくありません。");
  const incoming=[],seen=new Set();
  for(const raw of data.profiles){
    const name=text(raw?.name,80);if(!name)continue;
    const existing=studentForName(name);
    const id=existing?.id||"custom-"+newId();
    if(seen.has(normalized(name)))continue;seen.add(normalized(name));
    const notes=Object.create(null);
    for(const [k,v] of Object.entries(raw?.variantNotes||{}))if(typeof k==="string"&&k.length<=80&&typeof v==="string"&&!["__proto__","constructor","prototype"].includes(k))notes[k]=text(v,250);
    incoming.push({id,name:existing?.name||name,school:text(raw.school,100),club:text(raw.club,100),aliases:(Array.isArray(raw.aliases)?raw.aliases:[]).slice(0,20).map(x=>text(x,80)).filter(Boolean),variants:(Array.isArray(raw.variants)?raw.variants:[]).slice(0,40).map(x=>text(x,80)).filter(Boolean),profile:Object.fromEntries(profileFields.map(k=>[k,text(raw.profile?.[k],350)]).filter(x=>x[1])),variantNotes:notes,updatedAt:new Date().toISOString()});
  }
  if(!incoming.length)throw Error("読み込めるプロフィールがありません。");
  if(!confirm(incoming.length+"件のプロフィールを読み込み、同じ生徒の既存メモを上書きしますか？ 参考画像は置き換えません。"))return;
  await store.importProfiles(incoming);
  for(const record of incoming)state.profiles.set(record.id,record);
  refreshCatalogOptions();renderStudents();message("profileMessage",incoming.length+"件を読み込みました。","success");
}
function collectRecipe(){
  const character=text($("character").value,80);
  if(!character)throw Error("キャラクターを選ぶか、名前を入力してください。");
  if($("useRef").checked&&(!$("refConsent").checked||!state.ref))throw Error("参考画像の利用に同意してください。");
  const r={character,characterId:state.selectedId,school:text($("school").value,100),club:text($("club").value,100),appearance:collectFields("data-profile",profileFields),variant:$("variant").value,variantNote:text($("variantNote").value,250),outfit:$("outfit").value,clothing:collectFields("data-clothing",clothingFields),face:$("face").value,pose:$("pose").value,poseCustom:text($("poseCustom").value,250),background:$("background").value,bgCustom:text($("bgCustom").value,250),style:$("style").value,size:$("size").value,quality:$("quality").value,extra:text($("extra").value,500),usesReference:!!$("useRef").checked};
  r.prompt=makePrompt(r);
  return r;
}
function makePrompt(r){
  const names={hair:"髪",eyes:"瞳・顔",halo:"ヘイロー",features:"特徴・小物",silhouette:"全体のシルエット",palette:"基調色",outfit:"通常衣装の特徴"};
  const clothes={top:"上半身の服",bottom:"下半身の服",layers:"衣服の重ね着",shoes:"靴・靴下",fabric:"色・素材",accessories:"装飾品"};
  const appearance=Object.entries(r.appearance||{}).filter(([k,v])=>names[k]&&v&&(k!=="outfit"||(!r.variant&&r.outfit==="通常衣装"))).map(([k,v])=>names[k]+"："+v);
  const clothing=Object.entries(r.clothing||{}).filter(([k,v])=>clothes[k]&&v).map(([k,v])=>clothes[k]+"："+v);
  return [
    r.character+"の全年齢向けのオリジナル構図によるファンアート",
    r.school?"学園："+r.school:"",r.club?"所属："+r.club:"",
    ...appearance,
    "衣装："+(r.variant||r.outfit),r.variantNote?"衣装の特徴："+r.variantNote:"",
    ...clothing,
    "表情："+r.face,"ポーズ・構図："+(r.pose==="自由指定"?r.poseCustom||"自然な姿勢":r.pose),
    "背景："+(r.background==="自由指定"?r.bgCustom||"明るい背景":r.background),
    "画風："+r.style,
    "髪型・瞳・ヘイロー・アクセサリーの特徴を一貫させる。服装は場面に適した健全な日常表現。手や全身のバランス、自然なライティングを丁寧に描く。",
    r.usesReference?"参考資料の外見の手掛かりを参考に、新しい構図で制作。":"",
    r.extra?"追加指示："+r.extra:""
  ].filter(Boolean).join("\n");
}
function syncCustom(){$("poseWrap").hidden=$("pose").value!=="自由指定";$("bgWrap").hidden=$("background").value!=="自由指定";}
function applyRecipe(r,reference){
  ++state.selectEpoch;state.selectedId=r.characterId||"";state.variantNotes={};$("character").value=r.character||"";$("school").value=r.school||"";$("club").value=r.club||"";
  $("selectedBadge").textContent=r.character||"未選択";$("profileStatus").textContent="作品の保存設定";
  setProfileFields(r.appearance||{});setClothing(r.clothing||{});
  const existing=catalog().find(s=>s.id===r.characterId)||studentForName(r.character);
  syncVariant([...(existing?.variants||[]),...((r.variant&&!existing?.variants?.includes(r.variant))?[r.variant]:[])],r.variant||"");
  $("variantNote").value=r.variantNote||"";state.variantNotes[r.variant||""]=r.variantNote||"";
  for(const key of ["outfit","face","pose","background","style","size","quality"])assignSelect($(key),r[key]);
  $("poseCustom").value=r.poseCustom||"";$("bgCustom").value=r.bgCustom||"";$("extra").value=r.extra||"";
  syncCustom();sourceNote(existing);setReference(reference||null);
  // Saved references are shown locally; explicit re-consent is needed before a new generation.
  message("profileMessage","作品の保存設定を読み込みました。","");
  renderStudents();
}
async function apiJson(url,options={}){
  const res=await fetch(url,{cache:"no-store",...options});
  const data=await res.json().catch(()=>({error:"サーバーの返答を確認できません。"}));
  if(!res.ok){const e=Error(data.error||"サーバーエラー");e.status=res.status;throw e;}
  return data;
}
function updateAuth(messageText){
  const yes=!!state.authToken;
  $("authShortcut").textContent=yes?"開発者モード：有効":"未認証";
  $("authShortcut").classList.toggle("active",yes);
  $("adminLogout").disabled=!yes&&!$("adminToken").value;
  $("adminNote").textContent=messageText||(yes?"認証済み。アプリ内回数制限なし。API料金と安全性制限は適用されます。":"管理者トークンを入力して認証してください。");
  updateActions();
}
function clearAuth(note){
  state.authEpoch++;state.authToken="";$("adminVerify").disabled=false;updateAuth(note);
}
async function verify(){
  const token=$("adminToken").value.trim();
  if(!token){updateAuth("管理者トークンを入力してください。");return;}
  state.authToken="";const epoch=++state.authEpoch;
  $("adminVerify").disabled=true;updateAuth("認証を確認しています…");
  try{
    const d=await apiJson("/api/admin/status",{headers:{"x-admin-token":token}});
    if(epoch!==state.authEpoch)return;
    if(!d.authenticated)throw Error("認証に失敗しました。");
    state.authToken=token;updateAuth();
  }catch(e){if(epoch===state.authEpoch)updateAuth("認証失敗："+e.message);}
  finally{if(epoch===state.authEpoch)$("adminVerify").disabled=false;}
}
async function paid(url,data){
  if(!state.authToken&&!state.api.publicGeneration)throw Error("開発者モードの認証が必要です。");
  const headers={"Content-Type":"application/json",...(state.authToken?{"x-admin-token":state.authToken}:{})};
  try{return await apiJson(url,{method:"POST",headers,body:JSON.stringify(data)});}
  catch(e){if(e.status===401&&state.authToken){clearAuth("認証が失効しました。もう一度認証してください。");}throw e;}
}
function updateActions(){
  const allowed=!!state.api.imageConfigured&&(!!state.authToken||!!state.api.publicGeneration);
  $("generate").disabled=state.busy||!allowed;
  $("build").disabled=state.busy;
  $("reset").disabled=state.busy;
  $("edit").disabled=state.busy||!allowed||!state.current;
  $("regenerate").disabled=state.busy||!allowed||!state.current?.recipe;
  $("download").disabled=!state.current?.blob;
  $("copyPrompt").disabled=!$("prompt").value;
  $("upscale").hidden=!state.api.upscaleConfigured;
  $("upscale").disabled=state.busy||!state.authToken||!state.current?.proof||state.current.kind==="upscaled"||state.current.blob.size>10*1024*1024;
  $("upscaleNote").textContent=state.api.upscaleConfigured?"4倍高画質化：有料のオプション。現在のv0.6画像から実行できます。":"4倍高画質化：無効（費用節約）";
}
async function loadStatus(){
  try{
    state.api=await apiJson("/api/status");
    $("apiStatus").textContent=state.api.imageConfigured?"画像生成API：設定済み · "+(state.api.publicGeneration?"一般8回/時＋開発者認証":"生成・編集は開発者専用"):"画像生成API：未設定";
  }catch{$("apiStatus").textContent="サーバー接続を確認してください。";}
  updateActions();
}
function showResult(item){
  state.current=item;
  if(state.previewUrl)URL.revokeObjectURL(state.previewUrl);
  $("preview").replaceChildren();$("preview").classList.toggle("with-image",!!item?.blob);
  if(item?.blob){state.previewUrl=URL.createObjectURL(item.blob);const image=el("img");image.src=state.previewUrl;image.alt=item.character+"のイラスト";$("preview").append(image);$("resultKind").textContent=kindLabel[item.kind]||"画像";}
  else{state.previewUrl="";const p=el("div","empty-image");p.append(el("span",null,"✦"),el("p",null,"生成した画像がここに表示されます"));$("preview").append(p);$("resultKind").textContent="未生成";}
  $("imageMeta").textContent=item?.blob?[item.width&&item.height?item.width+" × "+item.height+" px":"",bytes(item.blob.size),item.character].filter(Boolean).join(" · "):"";
  if(item?.prompt)$("prompt").value=item.prompt;
  updateActions();
}
async function saveResult({blob,proof,recipe,reference,kind,parentId,prompt,character}){
  const id=newId(),item={id,blob,proof:proof||null,recipe:recipe||null,reference:reference||null,kind,parentId:parentId||null,prompt:prompt||recipe?.prompt||"",character:character||recipe?.character||"作品",date:new Date().toISOString()};
  showResult(item);message("saveNotice","画像を表示しました。ギャラリーに保存しています…");
  try{
    const dims=await store.thumbnail(blob);
    item.width=dims.width;item.height=dims.height;showResult(item);
    if(!state.storageReady)throw Error("保存領域が利用できません");
    await store.saveWork({id,date:item.date,character:item.character,kind,parentId:item.parentId,prompt:item.prompt,recipe:item.recipe,bytes:blob.size,width:item.width,height:item.height,thumb:dims.thumb,favorite:false},{blob,proof:item.proof,reference:item.reference});
    message("saveNotice","ギャラリーに保存済み","success");await refreshGallery();
  }catch(e){message("saveNotice","画像は作成できましたが端末への自動保存に失敗しました。「画像を保存」で保存してください。","error");}
}
async function operation(label,fn){
  if(state.busy)return;
  state.busy=true;updateActions();status(label,"busy");message("saveNotice","");
  try{await fn();}
  catch(e){status(e.message||"処理に失敗しました。","error");}
  finally{state.busy=false;updateActions();}
}
async function generateRecipe(recipe,ref,parentId=null){
  if(recipe.usesReference&&!ref)throw Error("参考画像が見つかりません。設定から選び直してください。");
  const data={prompt:recipe.prompt,size:recipe.size,quality:recipe.quality,n:1};
  if(recipe.usesReference){data.reference=await store.toDataURL(ref);data.referenceConsent=true;}
  const result=await paid("/api/generate",data);
  const blob=store.dataToBlob(result.images?.[0]);
  await saveResult({blob,proof:result.proofs?.[0],recipe,reference:recipe.usesReference?ref:null,kind:"generated",parentId,character:recipe.character});
  status("画像生成が完了しました。","success");
}
async function generate(){
  let recipe;
  try{recipe=collectRecipe();}catch(e){status(e.message,"error");return;}
  $("prompt").value=recipe.prompt;updateActions();
  const ref=recipe.usesReference?state.ref:null;
  await operation("画像を生成中…",()=>generateRecipe(recipe,ref));
}
async function regenerate(){
  const item=state.current;if(!item?.recipe)return;
  if(item.recipe.usesReference&&!confirm("保存されている参考画像を再度使用して、新しく画像を生成しますか？"))return;
  await operation("同じ設定で再生成中…",()=>generateRecipe({...item.recipe},item.reference,item.id));
}
async function editImage(){
  const item=state.current;if(!item?.blob)return;
  const change=text($("editPrompt").value,500);
  if(!change){status("編集指示を入力してください。","error");return;}
  if(item.blob.size>10*1024*1024){status("編集元は10MB以下の通常画像を選んでください。高画質化前の画像はギャラリーに残っています。","error");return;}
  const appearance=item.recipe?.appearance||{};
  const keep=Object.values(appearance).filter(Boolean).slice(0,6).join("、");
  const prompt=[item.character+"の全年齢向けファンアートの編集","人物の識別特徴・自然な服装・構図を維持する。",keep?"外見の手掛かり："+keep:"","編集指示："+change].filter(Boolean).join("\n");
  await operation("画像を編集中…",async()=>{
    const data=await paid("/api/edit",{image:await store.toDataURL(item.blob),proof:item.proof,prompt,size:item.recipe?.size||$("size").value,quality:$("quality").value});
    await saveResult({blob:store.dataToBlob(data.images?.[0]),proof:data.proofs?.[0],recipe:item.recipe,reference:item.reference,kind:"edited",parentId:item.id,prompt,character:item.character});
    status("画像編集が完了しました。","success");
  });
}
async function upscale(){
  const item=state.current;if(!item?.blob||!state.api.upscaleConfigured||!item.proof)return;
  if(!confirm("4倍高画質化には別途API利用料金が発生します。実行しますか？"))return;
  await operation("4倍高画質化中…",async()=>{
    const d=await paid("/api/upscale",{image:await store.toDataURL(item.blob),proof:item.proof});
    await saveResult({blob:store.dataToBlob(d.image),proof:d.proof,recipe:item.recipe,reference:item.reference,kind:"upscaled",parentId:item.id,prompt:item.prompt,character:item.character});
    status("4倍高画質化が完了しました。","success");
  });
}
function downloadCurrent(){const item=state.current;if(item?.blob)downloadBlob(item.blob,safeName(item.character)+"-"+(kindLabel[item.kind]||"作品")+"-"+item.id.slice(0,8)+"."+extension(item.blob));}
function galleryFiltered(){
  const q=normalized($("gallerySearch").value),character=$("galleryCharacter").value,kind=$("galleryKind").value,fav=$("favoriteOnly").checked;
  return state.works.filter(item=>(!q||normalized(item.character+" "+item.prompt).includes(q))&&(!character||item.character===character)&&(!kind||item.kind===kind)&&(!fav||item.favorite));
}
function updateGalleryCharacter(){
  const options=[...new Set(state.works.map(w=>w.character).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"ja"));
  setOptions($("galleryCharacter"),options,"すべて",$("galleryCharacter").value);
}
async function selectWork(meta){
  if(state.busy)return;
  try{
    const image=await store.getImage(meta.id);
    if(!image?.blob)throw Error("保存画像を読み込めませんでした。");
    if(meta.recipe)applyRecipe(meta.recipe,image.reference);
    showResult({...meta,blob:image.blob,proof:image.proof,reference:image.reference});
    $("prompt").value=meta.prompt||"";
    status(meta.recipe?"保存作品と生成設定を読み込みました。":"旧版作品を読み込みました。再生成する場合は新しい設定を作成してください。","success");
    message("saveNotice","端末内ギャラリーから読み込み済み。");
    renderGallery();updateActions();$("preview").scrollIntoView({block:"nearest",behavior:"smooth"});
  }catch(e){status(e.message,"error");}
}
async function downloadWork(meta){
  try{const data=await store.getImage(meta.id);if(!data?.blob)throw Error("画像が見つかりません。");downloadBlob(data.blob,safeName(meta.character)+"-"+meta.id.slice(0,8)+"."+extension(data.blob));}
  catch(e){$("storageStatus").textContent=e.message;}
}
async function toggleFavorite(meta,btn){
  btn.disabled=true;
  try{const updated=await store.favorite(meta,!meta.favorite);state.works=state.works.map(w=>w.id===updated.id?updated:w);renderGallery();}
  catch{$("storageStatus").textContent="お気に入りを保存できませんでした。";btn.disabled=false;}
}
async function removeWork(meta){
  if(!confirm("この作品を端末のギャラリーから削除しますか？"))return;
  try{await store.removeWork(meta.id);await refreshGallery();}
  catch{$("storageStatus").textContent="作品を削除できませんでした。";}
}
function renderGallery(){
  for(const url of state.galleryUrls)URL.revokeObjectURL(url);state.galleryUrls=[];
  const rows=galleryFiltered(),maxPage=Math.max(1,Math.ceil(rows.length/PAGE_SIZE));
  state.page=Math.max(0,Math.min(state.page,maxPage-1));
  $("galleryCount").textContent=state.works.length+"件の作品 · "+rows.length+"件を表示";
  $("pageInfo").textContent=(state.page+1)+" / "+maxPage;
  $("pagePrev").disabled=state.page===0;$("pageNext").disabled=state.page>=maxPage-1;
  const grid=$("galleryGrid");grid.replaceChildren();
  if(!rows.length){grid.append(el("p","gallery-empty",state.works.length?"条件に合う作品はありません。":"生成した作品はここに自動保存されます。"));return;}
  const fragment=document.createDocumentFragment();
  for(const item of rows.slice(state.page*PAGE_SIZE,(state.page+1)*PAGE_SIZE)){
    const card=el("article","gallery-card"+(state.current?.id===item.id?" current":""));
    const thumbBtn=el("button","thumb-button");thumbBtn.type="button";thumbBtn.setAttribute("aria-label",item.character+"の作品を表示");
    if(item.thumb instanceof Blob){const url=URL.createObjectURL(item.thumb);state.galleryUrls.push(url);const img=el("img");img.loading="lazy";img.src=url;img.alt=item.character;thumbBtn.append(img);}
    else thumbBtn.append(el("span","empty-list","プレビューなし"));
    thumbBtn.onclick=()=>selectWork(item);
    const info=el("div","gallery-info");const name=el("strong",null,item.character||"作品");name.title=item.character||"作品";
    const date=Number.isFinite(Date.parse(item.date))?new Date(item.date).toLocaleDateString("ja-JP"):"";
    info.append(name,el("small",null,[kindLabel[item.kind]||"画像",date,bytes(item.bytes)].filter(Boolean).join(" · ")));
    if(item.parentId){
      const parent=state.works.find(x=>x.id===item.parentId);
      if(parent){const link=el("button","related-button","元作品を表示");link.type="button";link.onclick=()=>selectWork(parent);info.append(link);}
      else info.append(el("small",null,"元作品はギャラリー外"));
    }
    const controls=el("div","gallery-controls");
    const favorite=el("button",item.favorite?"fav":"",item.favorite?"★":"☆");favorite.type="button";favorite.title="お気に入り";favorite.setAttribute("aria-pressed",String(!!item.favorite));favorite.onclick=()=>toggleFavorite(item,favorite);
    const dl=el("button",null,"保存");dl.type="button";dl.onclick=()=>downloadWork(item);
    const del=el("button",null,"削除");del.type="button";del.onclick=()=>removeWork(item);
    controls.append(favorite,dl,del);info.append(controls);card.append(thumbBtn,info);fragment.append(card);
  }
  grid.append(fragment);
}
async function storageEstimate(){
  const total=state.works.reduce((n,x)=>n+(x.bytes||0),0);
  let usage="画像本体 "+bytes(total);
  try{if(navigator.storage?.estimate){const e=await navigator.storage.estimate();if(e.quota)usage+=" · このサイトの推定使用量 "+bytes(e.usage||0)+" / "+bytes(e.quota);}}
  catch{}
  $("storageUsage").textContent=usage;
}
async function refreshGallery(){
  if(!state.storageReady)return;
  state.works=(await store.listGallery()).sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  updateGalleryCharacter();renderGallery();await storageEstimate();
}
async function preserveStorage(){
  if(!navigator.storage?.persist){$("storageStatus").textContent="このブラウザは永続保存の申請に対応していません。";return;}
  try{const yes=await navigator.storage.persist();$("storageStatus").textContent=yes?"保存の保護が有効です。":"保護は許可されませんでした。大切な作品は個別に保存してください。";}
  catch{$("storageStatus").textContent="保存の保護を確認できませんでした。";}
}
async function clearGallery(){
  if(!state.storageReady||!confirm("このブラウザに保存されたギャラリー作品（旧版も含む）をすべて削除しますか？ プロフィールは残ります。"))return;
  try{await store.clearGallery();await store.putSetting("legacyImported",true);try{localStorage.removeItem("baGallery")}catch{};await refreshGallery();$("storageStatus").textContent="ギャラリーを削除しました。";}
  catch{$("storageStatus").textContent="ギャラリーの削除に失敗しました。";}
}
async function initStorage(){
  try{
    await store.open();state.storageReady=true;
    for(const p of await store.listProfiles())state.profiles.set(p.id,p);
    refreshCatalogOptions();renderStudents();
    await refreshGallery();
    const result=await store.migrateLegacy((i,total)=>{$("storageStatus").textContent="旧ギャラリーを移行中 "+i+"/"+total;});
    if(result.migrated||result.skipped){
      $("storageStatus").textContent=result.skipped?"一部の旧画像を移行できませんでした。旧データは保持しています。":result.migrated+"件の旧作品を移行しました。";
      await refreshGallery();
    }
  }catch(e){
    $("storageStatus").textContent="保存領域を利用できません。画像の個別保存は可能です。";
    $("galleryCount").textContent="端末保存を利用できません";
    if(!state.storageReady)renderGallery();
  }
}
async function initStudents(){
  try{
    const d=await apiJson("/api/students");
    if(!Array.isArray(d.students))throw Error("名簿形式が違います。");
    state.students=d.students.filter(s=>s&&typeof s.id==="string"&&typeof s.name==="string");
    refreshCatalogOptions();renderStudents();
  }catch(e){$("dbCount").textContent="読み込めませんでした";$("dbInfo").textContent="再読み込みしてください。名前を直接入力することもできます。";renderStudents();}
}
$("adminVerify").onclick=verify;
$("adminToken").oninput=()=>clearAuth("未認証。認証ボタンを押してください。");
$("adminLogout").onclick=()=>{$("adminToken").value="";clearAuth("ログアウトしました。");};
$("authShortcut").onclick=()=>{$("developer").scrollIntoView({behavior:"smooth"});$("adminToken").focus();};
$("dbSearch").oninput=renderStudents;$("schoolFilter").onchange=renderStudents;$("profileFilter").onchange=renderStudents;
$("addCharacter").onclick=()=>{freeCharacter();$("character").focus();};
$("character").onchange=()=>{const name=text($("character").value,80),s=studentForName(name);if(s&&s.id!==state.selectedId)selectStudent(s.id);else if(!s&&state.selectedId){state.selectedId="";$("selectedBadge").textContent=name||"未選択";state.variantNotes={};syncVariant([]);sourceNote(null);renderStudents();}$("selectedBadge").textContent=$("character").value||"未選択";};
$("variant").onchange=()=>{$("variantNote").value=state.variantNotes[$("variant").value]||"";};
$("variantNote").oninput=rememberVariant;
$("saveProfile").onclick=saveProfile;
$("resetProfile").onclick=async()=>{
  if(!confirm("現在のプロフィールの保存済みメモと参考画像を削除して、初期状態に戻しますか？"))return;
  const id=state.selectedId;
  try{if(id&&state.storageReady){await store.deleteProfile(id);state.profiles.delete(id);}const base=state.students.find(s=>s.id===id);if(base)await selectStudent(id);else freeCharacter($("character").value);refreshCatalogOptions();renderStudents();message("profileMessage","初期状態に戻しました。","success");}
  catch{message("profileMessage","初期化に失敗しました。","error");}
};
$("refFile").onchange=async()=>{
  const file=$("refFile").files[0];$("refFile").value="";
  if(!file)return;
  if(!["image/png","image/jpeg","image/webp"].includes(file.type)||!file.size||file.size>10*1024*1024){message("profileMessage","PNG・JPEG・WebPの10MB以内の画像を選んでください。","error");return;}
  try{await store.thumbnail(file);setReference(file);message("profileMessage","参考画像を読み込みました。生成への利用は任意です。","success");}
  catch{message("profileMessage","画像を読み込めませんでした。","error");}
};
$("removeRef").onclick=()=>setReference(null);
$("useRef").onchange=()=>{$("refConsent").disabled=!$("useRef").checked;if(!$("useRef").checked)$("refConsent").checked=false;};
$("exportProfiles").onclick=exportProfiles;
$("importProfilesBtn").onclick=()=>$("importProfilesFile").click();
$("importProfilesFile").onchange=async()=>{const f=$("importProfilesFile").files[0];$("importProfilesFile").value="";if(!f)return;try{await importProfiles(f);}catch(e){message("profileMessage",e.message,"error");}};
$("pose").onchange=syncCustom;$("background").onchange=syncCustom;
$("build").onclick=()=>{try{const r=collectRecipe();$("prompt").value=r.prompt;status("指示を作成しました。画像生成を実行できます。");updateActions();}catch(e){status(e.message,"error");}};
$("generate").onclick=generate;
$("edit").onclick=editImage;$("regenerate").onclick=regenerate;$("upscale").onclick=upscale;
$("download").onclick=downloadCurrent;
$("copyPrompt").onclick=async()=>{try{await navigator.clipboard.writeText($("prompt").value);$("copyPrompt").textContent="コピー済み";setTimeout(()=>$("copyPrompt").textContent="コピー",1200);}catch{status("コピーできませんでした。指示欄から選択してコピーしてください。","error");}};
$("reset").onclick=()=>{if(state.busy)return;freeCharacter();$("extra").value="";$("poseCustom").value="";$("bgCustom").value="";$("editPrompt").value="";for(const k of ["outfit","face","pose","background","style","size","quality"])$(k).selectedIndex=0;syncCustom();$("prompt").value="";showResult(null);status("設定をリセットしました。");message("saveNotice","");};
for(const id of ["gallerySearch","galleryCharacter","galleryKind","favoriteOnly"])$(id).addEventListener(id==="gallerySearch"?"input":"change",()=>{state.page=0;renderGallery();});
$("pagePrev").onclick=()=>{state.page--;renderGallery();};$("pageNext").onclick=()=>{state.page++;renderGallery();};
$("persistent").onclick=preserveStorage;$("clearGallery").onclick=clearGallery;
window.addEventListener("pagehide",()=>{if(state.previewUrl)URL.revokeObjectURL(state.previewUrl);if(state.refUrl)URL.revokeObjectURL(state.refUrl);for(const u of state.galleryUrls)URL.revokeObjectURL(u);});
syncCustom();setReference(null);updateAuth();updateActions();
Promise.allSettled([initStudents(),initStorage(),loadStatus()]);
