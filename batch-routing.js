'use strict';
/*
 * which slot a result belongs to, and the queue that keeps one edit at a time.
 *
 * Byte-identical in all three sites, but not pure: it reads the app's element
 * map and job state and calls functions that do differ per site. So it is built
 * around the same context object as the other modules - see shared/nest-view.js
 * for why vars are accessors and hooks resolve at call time.
 *
 * Shared functions reach each other through app.fn, which every module fills in
 * as it is created. That is what removes the load-order constraint between
 * modules: a call is looked up when it happens, not when this file loads.
 */
(function () {
  const $ = (id) => document.getElementById(id);

  function create(app) {
    const { els, state, batchStore, renderState } = app;
    const V = app.vars, H = app.hooks, F = app.fn;
    const IM = window.OutlineImaging;
    const RLE = window.OutlineRle;

  async function processBatch(){if(V.batchBusy||V.batchFiles.length<2)return;V.batchBusy=true;$('batchProcessBtn').disabled=true;H.renderBatchQueue();
    const gen=V.batchGeneration;const files=V.batchFiles.slice();
    try{
    if(stateBelongsToActive())await H.saveBatchInto(batchStore.active);
    for(let i=0;i<files.length;i++){
      if(gen!==V.batchGeneration){F.setStatus('새 이미지 목록으로 교체되어 배치를 중단했습니다.');break;}
      const cached=batchStore.get(i);
      // Reuse a stored result only if it was produced with the current H.settings.
      if(cached&&cached.maskRle&&cached.settingsKey===F.settingsKey())continue;
      if(cached&&!cached.maskRle)continue;
      state.job.customFileName=false;F.setStatus(`배치 처리 ${i+1}/${files.length} · ${files[i].name}`,'busy');
      // Each item is isolated: one bad file must never take the batch down.
      try{
        await H.loadFile(files[i],i);
        if(!state.job.file||!state.art.croppedCanvas)throw new Error('이미지 알파 또는 디코딩 오류');
        await H.processPipeline();
        if(!state.geometry.mask)throw new Error(els.status.textContent||'결과를 만들지 못했습니다.');
        state.job.maskSlot=i;
        if(gen===V.batchGeneration)await H.saveBatchInto(i);
      }catch(err){
        if(gen===V.batchGeneration)batchStore.put(i,{name:files[i].name,error:err&&err.message?err.message:String(err),file:files[i]});
      }
      H.renderBatchQueue();
    }
    if(gen!==V.batchGeneration)return;
    const first=files.findIndex((f,i)=>batchStore.get(i)?.maskRle);if(first>=0)await restoreBatchItem(first);
    const ready=files.filter((f,i)=>batchStore.get(i)?.maskRle).length;
    F.setStatus(`배치 완료 · ${ready}/${files.length}개 결과 준비됨`);
  }finally{V.batchBusy=false;H.renderBatchQueue();}}

  async function restoreBatchItem(index){
    const r=batchStore.get(index);if(!r)return;batchStore.setActive(index);
    // RenderState stages the whole item, then publishes it in one step. If the
    // user clicks again while we decode, the older commit is dropped instead of
    // publishing a mask next to another item's white paths.
    await renderState.commit(async()=>{
      const bmp=await createImageBitmap(r.artBlob);
      const artCanvas=document.createElement('canvas');artCanvas.width=r.w;artCanvas.height=r.h;artCanvas.getContext('2d').drawImage(bmp,0,0);bmp.close();
      const overlayCanvas=document.createElement('canvas');overlayCanvas.width=r.w;overlayCanvas.height=r.h;
      // Grouped the way state is, because the publish step assigns group by
      // group. The stored record stays flat - it is a file format, and the
      // keyring golden fingerprints are byte comparisons against it.
      return {
        job:{sourceName:r.sourceName,file:r.file,dirty:r.dirty,customFileName:r.customFileName,maskSlot:index},
        art:{w:r.w,h:r.h,ppm:r.ppm,artCanvas,overlayCanvas},
        geometry:{mask:RLE.unpackMask(r.maskRle,r.pixels),autoMask:RLE.unpackMask(r.autoRle||r.maskRle,r.pixels),whitePaths:JSON.parse(JSON.stringify(r.whitePaths)),whiteAreaMm2:r.whiteAreaMm2,metrics:JSON.parse(JSON.stringify(r.metrics)),cutLoops:r.cutLoops?JSON.parse(JSON.stringify(r.cutLoops)):null},
        editor:{history:r.history.map(x=>RLE.unpackMask(x,r.pixels))},
      };
    });
    if(batchStore.active!==index)return;
    F.syncTintSlider();
    els.outputName.value=r.outputName;els.fileMeta.classList.remove('hidden');els.fileMeta.innerHTML=`<b>${F.escapeHtml(r.name)}</b><br>배치 결과 ${index+1}/${V.batchFiles.length}`;
    els.processBtn.disabled=false;F.setEnabled(!state.job.dirty);F.render();H.refreshMetrics();F.updateWhiteInfo();H.renderBatchQueue();
  }

  async function selectBatchItem(i){
    if(i===batchStore.active)return;
    if(stateBelongsToActive())await H.saveBatchInto(batchStore.active);
    if(batchStore.has(i)){await restoreBatchItem(i);return;}
    batchStore.setActive(i);state.job.customFileName=false;
    await H.loadFile(V.batchFiles[i],i);F.syncTintSlider();
    H.renderBatchQueue();
  }

  function stateBelongsToActive(){const {mask}=state.geometry,{maskSlot}=state.job;return !!mask&&batchStore.active>=0&&maskSlot===batchStore.active;}

  function activeRecord(){
    return V.batchFiles.length>1&&batchStore.active>=0?batchStore.ref(batchStore.active):null;
  }

  function withEditor(fn){
    const run=V.editorQueue.then(fn,fn);
    // Keep the queue alive, but never let a failure vanish silently.
    V.editorQueue=run.catch(()=>{});
    // Reported, not rethrown: these run from event listeners, so throwing would
    // only produce an unhandled rejection nobody can act on.
    return run.catch(err=>{console.error(err);F.toast('작업 실패: '+(err&&err.message?err.message:err));});
  }

    Object.assign(F, {
      processBatch,
      restoreBatchItem,
      selectBatchItem,
      stateBelongsToActive,
      activeRecord,
      withEditor,
    });
    return F;
  }

  window.OutlineBatchRouting = { create };
})();
