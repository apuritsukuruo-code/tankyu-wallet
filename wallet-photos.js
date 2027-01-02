'use strict';

// No blobs in the ledger, exports, service worker cache, push or diagnostics.
const demoPhotos = new Map();
const photoStoreName = 'photos';
function photoTransaction(mode, operation) {
  return new Promise((resolve,reject)=>{
    const open = indexedDB.open('visualWallet.photos.v1',1);
    open.onupgradeneeded = ()=>open.result.createObjectStore(photoStoreName);
    open.onerror = open.onblocked = ()=>reject(new Error('photo storage'));
    open.onsuccess = ()=>{
      const db = open.result;
      try {
        const tx = db.transaction(photoStoreName,mode);
        const read = operation(tx.objectStore(photoStoreName));
        tx.oncomplete = ()=>resolve(read?.());
        tx.onabort = ()=>reject(new Error('photo transaction'));
      } catch (error) { reject(error); }
      finally { db.close(); }
    };
  });
}
function getPhoto(id) {
  if (demoMode) return Promise.resolve(demoPhotos.get(id));
  return photoTransaction('readonly',store=>{
    const request=store.get(id);
    return ()=>request.result;
  });
}
async function removePhoto(id,demo) {
  if (!id) return;
  if (demo) { demoPhotos.delete(id); return; }
  try {
    await photoTransaction('readwrite',store=>{store.delete(id);});
  } catch { showWalletError('不要になった写真を削除できませんでした。再起動後に再試行します。'); }
}
function cleanPhotos() {
  if (demoMode || !window.indexedDB) return;
  let recentOrphan=false;
  photoTransaction('readwrite',store=>{
    const request=store.openKeyCursor();
    request.onsuccess=()=>{
      const cursor=request.result;
      if (!cursor) return;
      const key=cursor.key;
      // Leave recent writes alone in case a different tab is submitting.
      if (typeof key==='string' && !ids.has(key)) {
        const age=Date.now()-Number(key.split('-')[0]);
        if (age>=30000) store.delete(key);
        else if (age>=0) recentOrphan=true;
      }
      cursor.continue();
    };
    const loaded=loadData();
    if (!['ok','empty'].includes(loaded.status)) { request.onsuccess=null; return; }
    const ids=new Set((loaded.data?.transactions||[]).filter(t=>!t.deletedAt).map(t=>t.photoId));
  }).then(()=>{
    // A reload during the undo window should not retain a deleted photo.
    if (recentOrphan) setTimeout(cleanPhotos,31000);
  }).catch(()=>{ /* Unavailable storage must not prevent text-only use. */ });
}
function photoUsage() {
  const output=document.getElementById('photo-usage');
  if (!output) return;
  photoTransaction('readonly',store=>{
    let size=0,count=0;
    const request=store.openCursor();
    request.onsuccess=()=>{
      const cursor=request.result;
      if (!cursor) return;
      size+=cursor.value.size;
      count++;
      cursor.continue();
    };
    return ()=>`写真 ${count}枚　${size<1048576 ? Math.ceil(size/1024)+' KB' : (size/1048576).toFixed(1)+' MB'}（この端末）`;
  }).then(text=>output.textContent=text).catch(()=>output.textContent='写真の容量を確認できません。');
}
async function resizePhoto(file) {
  if (!file.size || file.size>48*1024*1024 || file.type.includes('svg')) throw Error('format');
  const url = URL.createObjectURL(file);
  try {
    // The native decoder handles orientation. Redrawing onto a fresh canvas
    // strips GPS and camera metadata before the first write to IndexedDB.
    const image=new Image();
    image.src=url;
    await image.decode();
    const w=image.naturalWidth, h=image.naturalHeight;
    if (!w || !h || w*h>64000000) throw Error('size');
    const ratio=Math.min(1,1280/Math.max(w,h));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(w*ratio));
    canvas.height=Math.max(1,Math.round(h*ratio));
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#fff';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.82));
    canvas.width=canvas.height=1;
    if (!blob) throw Error('encoding');
    return blob;
  } finally { URL.revokeObjectURL(url); }
}

function photoButton(tx) {
  return tx.photoId ? `<button type="button" class="photo-view" data-photo="${escapeWalletHtml(tx.photoId)}"
    aria-label="支出の写真を拡大">写真を見る</button>` : '';
}
function showThumbnail(button,blob) {
  const image=new Image();
  image.alt='支出の写真';
  const url=URL.createObjectURL(blob);
  image.onload=image.onerror=()=>URL.revokeObjectURL(url);
  image.src=url;
  button.replaceChildren(image);
  button.onclick=()=>{
    if (!button.isConnected) return;
    const viewer=document.createElement('dialog');
    viewer.className='photo-viewer';
    viewer.setAttribute('aria-label','支出の写真');
    const expanded=viewer.appendChild(new Image());
    expanded.src=URL.createObjectURL(blob);
    expanded.alt='支出の写真';
    const close=viewer.appendChild(document.createElement('button'));
    close.className='btn btn--primary';
    close.textContent='閉じる';
    close.onclick=()=>viewer.close();
    viewer.onclose=()=>{ URL.revokeObjectURL(expanded.src); viewer.remove(); };
    document.body.append(viewer);
    viewer.showModal();
  };
}
async function loadThumbnail(button) {
  try {
    const blob=await getPhoto(button.dataset.photo);
    if (button.isConnected && blob) return showThumbnail(button,blob);
  } catch { /* The expense and its answer remain available. */ }
  button.disabled=true;
  button.textContent='この端末では写真を表示できません';
}
function bindPhotoViews(root) {
  for (const button of root.querySelectorAll('[data-photo]')) {
    const details=button.closest('.expense-details');
    if (details) details.addEventListener('toggle',()=>loadThumbnail(button),{once:true});
    else loadThumbnail(button);
  }
}

function bindPhotoEntry(form,target,original,draft) {
  const group=document.createElement('div');
  group.className='photo-entry';
  group.innerHTML=`<button class="photo-view" type="button" aria-label="写真を拡大" hidden></button>
    <div class="photo-actions">
      <button type="button" class="photo-select"></button>
      <button type="button" class="photo-camera">撮影</button>
      <button type="button" class="photo-remove">削除</button>
    </div>
    <input type="file" accept="image/*,.heic,.heif" hidden>
    <input type="file" accept="image/*" capture="environment" hidden>
    <p class="field__error" role="alert"></p>`;
  target.before(group);
  const get=s=>group.querySelector(s);
  const inputs=group.querySelectorAll('input');
  const preview=get('.photo-view'), error=get('[role=alert]');
  let blob=draft, pending=false, saving=false, revision=0;
  // Keep an unsaved image in memory if a different tab refreshes the balance.
  form.photoDraft=()=>({blob,busy:pending || saving});
  if (blob) showThumbnail(preview,blob);
  function refresh() {
    const hasPhoto=blob===undefined ? !!original?.photoId : !!blob;
    get('.photo-select').textContent=pending?'写真を処理中…':hasPhoto?'写真を変更':'＋ 写真を追加（任意）';
    get('.photo-remove').hidden=!hasPhoto;
    preview.hidden=!hasPhoto;
    group.toggleAttribute('data-photo-edited',pending || blob!==undefined);
  }
  get('.photo-select').onclick=()=>inputs[0].click();
  get('.photo-camera').onclick=()=>inputs[1].click();
  get('.photo-remove').onclick=()=>{
    revision++;
    pending=false;
    blob=null;
    preview.replaceChildren();
    error.textContent='';
    refresh();
  };
  for (const input of inputs) input.onchange=async()=>{
    const file=input.files?.[0];
    if (!file) return;
    input.value='';
    const token=++revision;
    error.textContent='';
    pending=true;
    refresh();
    try {
      const result=await resizePhoto(file);
      if (token!==revision || !group.isConnected) return;
      blob=result;
      preview.disabled=false;
      showThumbnail(preview,blob);
    } catch {
      if (token===revision) error.textContent='この写真は読み込めません。HEIC非対応の場合や大きすぎる場合は、JPEGやPNGをお試しください。';
    } finally { if(token===revision) {pending=false;refresh();} }
  };
  if(original?.photoId) getPhoto(original.photoId).then(data=>{
    if (revision) return;
    if (data) showThumbnail(preview,data);
    else preview.textContent='写真がありません';
  }).catch(()=>{ if(!revision) preview.textContent='写真を表示できません'; });
  refresh();

  // Write a new blob before the synchronous ledger commit. Never replace
  // the original unless the ledger points to the new key.
  form.withPhoto=async commit=>{
    if (saving) return;
    if (pending) { error.textContent='写真の処理が終わってから記録してください。'; return; }
    const old=original?.photoId;
    if (blob===undefined) return commit(old);
    const demo=demoMode;
    const key=blob ? Date.now()+'-'+crypto.randomUUID() : null;
    saving=true;
    form.inert=true;
    try {
      if (blob) {
        try {
          if (demo) demoPhotos.set(key,blob);
          else await photoTransaction('readwrite',store=>{store.add(blob,key);});
        } catch {
          error.textContent='写真を保存できません。空き容量を確認するか、写真を削除して記録できます。';
          error.scrollIntoView({block:'nearest'});
          return;
        }
      }
      if(form.isConnected && demo===demoMode) commit(key);
      const saved=demo===demoMode && appData?.transactions.some(t=>
        key ? t.photoId===key : t.id===original?.id && !t.photoId);
      if (saved) await removePhoto(old,demo);
      else await removePhoto(key,demo);
    } finally { saving=false; form.inert=false; }
  };
}
