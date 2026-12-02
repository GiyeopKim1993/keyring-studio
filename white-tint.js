'use strict';
/*
 * the white layer: spot names and the density every item carries.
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

  function activeTintPercent(){
    const r=F.activeRecord();
    return r&&Number.isFinite(r.whiteTint)?Math.max(0,Math.min(100,r.whiteTint)):V.tintDefault;
  }

  function rawSpotNames(){
    return {white:(els.whiteSwatch.value==='custom'?els.whiteCustom.value:els.whiteSwatch.value).trim(),cut:els.cutSwatch.value.trim()};
  }

  function spotNames(){
    const {white,cut}=rawSpotNames();
    const reserved=new Set(['all','none','cyan','magenta','yellow','black']);
    for(const [label,name] of [['화이트',white],['칼선',cut]]){
      if(!name)throw new Error(label+' 스와치 이름을 입력해 주세요.');
      if(!/^[\x20-\x7e]+$/.test(name)||new TextEncoder().encode(name).length>127)throw new Error(label+' 스와치 이름은 영문·숫자·일반 기호로 127자 이내로 입력해 주세요.');
      if(reserved.has(name.toLowerCase()))throw new Error(label+' 스와치 이름은 PDF 예약 색상명(All, None, Cyan, Magenta, Yellow, Black)을 사용할 수 없습니다.');
    }
    if(white===cut)throw new Error('화이트와 칼선에는 서로 다른 스와치 이름을 사용해 주세요.');
    return {white,cut};
  }

  function syncTintSlider(){
    if(els.editWhiteTint)els.editWhiteTint.value=String(activeTintPercent());
    updateWhiteTintLabel();
    updateTintScope();
  }

  function updateTintScope(){
    if(!els.editTintLabel)return;
    const many=V.batchFiles.length>1;
    els.editTintLabel.textContent=many&&batchStore.active>=0
      ?`화이트 농도 · 항목 ${batchStore.active+1}/${V.batchFiles.length}`:'화이트 농도';
  }

  function updateWhiteInfo(){
    if(!els.whiteInfo)return;
    if(!state.geometry.mask){els.whiteInfo.textContent='';return;}
    els.whiteInfo.textContent=state.geometry.whitePaths.length?`화이트 면적 ${state.geometry.whiteAreaMm2.toFixed(2)} mm² · 작은 섬 ${state.geometry.metrics.componentsRemoved}개 제거.`:'화이트 영역이 없습니다. 작은 조각 제거 기준과 입력 이미지를 확인하세요.';
  }

  function updateWhiteTintLabel(){
    const v=activeTintPercent();
    if(els.editWhiteTintText)els.editWhiteTintText.textContent=v.toFixed(0)+'%';
    if(els.editWhiteTint)els.editWhiteTint.setAttribute('aria-valuetext',v.toFixed(0)+' 퍼센트');
  }

    Object.assign(F, {
      activeTintPercent,
      rawSpotNames,
      spotNames,
      syncTintSlider,
      updateTintScope,
      updateWhiteInfo,
      updateWhiteTintLabel,
    });
    return F;
  }

  window.OutlineWhiteTint = { create };
})();
