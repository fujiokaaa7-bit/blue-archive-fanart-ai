"use strict";
/* Browser-local data. Full-size files and the gallery index are stored separately. */
(() => {
  const NAME="ba-fanart-v06", VERSION=1;
  let dbPromise=null;
  function open(){
    if(!("indexedDB" in window))return Promise.reject(Error("このブラウザではIndexedDBを利用できません。"));
    if(dbPromise)return dbPromise;
    dbPromise=new Promise((resolve,reject)=>{
      const req=indexedDB.open(NAME,VERSION);
      req.onupgradeneeded=()=>{
        const db=req.result;
        for(const name of ["galleryMeta","galleryImage","profiles","profileRefs","settings"]){
          if(!db.objectStoreNames.contains(name))db.createObjectStore(name,{keyPath:"id"});
        }
      };
      req.onsuccess=()=>{const db=req.result;db.onversionchange=()=>{db.close();dbPromise=null;};resolve(db);};
      req.onerror=()=>{dbPromise=null;reject(req.error||Error("保存領域を開けません"));};
      req.onblocked=()=>{dbPromise=null;reject(Error("別のタブでアプリが開いています。閉じて再読み込みしてください。"));};
    });
    return dbPromise;
  }
  async function request(store,method,...args){
    const db=await open();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(store,"readonly");
      let value;
      const req=tx.objectStore(store)[method](...args);
      req.onsuccess=()=>{value=req.result;};
      tx.oncomplete=()=>resolve(value);
      tx.onerror=()=>reject(tx.error||req.error||Error("保存データを読み込めません"));
      tx.onabort=()=>reject(tx.error||Error("読み込み中断"));
    });
  }
  async function write(stores,action){
    const db=await open();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(stores,"readwrite");
      tx.oncomplete=()=>resolve();
      tx.onerror=()=>reject(tx.error||Error("保存できませんでした"));
      tx.onabort=()=>reject(tx.error||Error("保存を中断しました"));
      try{action(tx);}catch(e){tx.abort();reject(e);}
    });
  }
  async function saveWork(meta,image){
    if(!meta?.id||!(image?.blob instanceof Blob)||!image.blob.size)throw Error("保存する画像がありません");
    return write(["galleryMeta","galleryImage"],tx=>{
      tx.objectStore("galleryMeta").put(meta);
      tx.objectStore("galleryImage").put({id:meta.id,blob:image.blob,proof:image.proof||null,reference:image.reference||null});
    });
  }
  async function removeWork(id){
    return write(["galleryMeta","galleryImage"],tx=>{
      tx.objectStore("galleryMeta").delete(id);tx.objectStore("galleryImage").delete(id);
    });
  }
  async function clearGallery(){
    return write(["galleryMeta","galleryImage"],tx=>{
      tx.objectStore("galleryMeta").clear();tx.objectStore("galleryImage").clear();
    });
  }
  async function favorite(meta,flag){
    const item={...meta,favorite:!!flag};
    await write(["galleryMeta"],tx=>tx.objectStore("galleryMeta").put(item));
    return item;
  }
  async function saveProfile(meta,reference){
    if(!meta?.id)throw Error("キャラクター識別子がありません");
    return write(["profiles","profileRefs"],tx=>{
      tx.objectStore("profiles").put(meta);
      if(reference instanceof Blob)tx.objectStore("profileRefs").put({id:meta.id,blob:reference});
      else tx.objectStore("profileRefs").delete(meta.id);
    });
  }
  async function importProfiles(items){
    return write(["profiles"],tx=>{const store=tx.objectStore("profiles");for(const item of items)store.put(item);});
  }
  async function deleteProfile(id){
    return write(["profiles","profileRefs"],tx=>{tx.objectStore("profiles").delete(id);tx.objectStore("profileRefs").delete(id)});
  }
  async function setting(id){return (await request("settings","get",id))?.value}
  async function putSetting(id,value){return write(["settings"],tx=>tx.objectStore("settings").put({id,value}));}
  function dataToBlob(data){
    if(typeof data!=="string")throw Error("画像の形式に対応していません。");
    const match=data.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
    if(!match)throw Error("保存可能な画像データではありません。");
    const raw=atob(match[2]), bytes=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
    return new Blob([bytes],{type:match[1]});
  }
  function toDataURL(blob){
    return new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result);
      reader.onerror=()=>reject(reader.error||Error("画像を読み込めません"));
      reader.readAsDataURL(blob);
    });
  }
  async function thumbnail(blob){
    if(!(blob instanceof Blob))throw Error("画像の形式が違います");
    const url=URL.createObjectURL(blob);
    try{
      const img=await new Promise((resolve,reject)=>{
        const i=new Image();i.onload=()=>resolve(i);i.onerror=()=>reject(Error("画像を表示できません"));i.src=url;
      });
      const w=img.naturalWidth,h=img.naturalHeight;
      if(!w||!h)throw Error("画像のサイズを確認できません");
      const ratio=Math.min(1,220/Math.max(w,h)),c=document.createElement("canvas");
      c.width=Math.max(1,Math.round(w*ratio));c.height=Math.max(1,Math.round(h*ratio));
      const ctx=c.getContext("2d");
      if(!ctx)throw Error("プレビューを作成できません");
      ctx.fillStyle="#f7faff";ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(img,0,0,c.width,c.height);
      const thumb=await new Promise(resolve=>c.toBlob(resolve,"image/jpeg",0.78));
      return {thumb,width:w,height:h};
    }finally{URL.revokeObjectURL(url);}
  }
  async function migrateLegacy(onStatus=()=>{}){
    if(await setting("legacyImported"))return {migrated:0,skipped:0,done:true};
    let raw;
    try{raw=localStorage.getItem("baGallery");}catch{return {migrated:0,skipped:0,done:false};}
    if(!raw){await putSetting("legacyImported",true);return {migrated:0,skipped:0,done:true};}
    let rows;
    try{rows=JSON.parse(raw);}catch{return {migrated:0,skipped:1,done:false};}
    if(!Array.isArray(rows))return {migrated:0,skipped:1,done:false};
    let migrated=0,skipped=0;
    for(let i=0;i<rows.length;i++){
      onStatus(i+1,rows.length);
      const row=rows[i];
      try{
        const date=Number.isFinite(Date.parse(row.date))?new Date(row.date).toISOString():new Date(0).toISOString();
        const id="legacy-"+i+"-"+date;
        if(await request("galleryMeta","get",id))continue;
        const blob=dataToBlob(row.image),dims=await thumbnail(blob);
        const prompt=typeof row.prompt==="string"?row.prompt:"";
        const character=(prompt.split(/\\n|\n/)[0]||"旧バージョン作品").replace(/のファンアート.*$/,"").slice(0,80);
        await saveWork({id,date,character,kind:"legacy",parentId:null,favorite:false,bytes:blob.size,width:dims.width,height:dims.height,thumb:dims.thumb,prompt,recipe:null},{blob,proof:null});
        migrated++;
      }catch(e){skipped++;console.warn("旧ギャラリーの一部を移行できませんでした",e.name);}
    }
    if(!skipped){
      // The prior source is preserved until every row is durably written.
      await putSetting("legacyImported",true);
      try{localStorage.removeItem("baGallery");}catch{}
    }
    return {migrated,skipped,done:!skipped};
  }
  window.FanArtStorage={open,listGallery:()=>request("galleryMeta","getAll"),getImage:id=>request("galleryImage","get",id),saveWork,removeWork,clearGallery,favorite,listProfiles:()=>request("profiles","getAll"),getProfileRef:id=>request("profileRefs","get",id),saveProfile,deleteProfile,importProfiles,setting,putSetting,dataToBlob,toDataURL,thumbnail,migrateLegacy};
})();
