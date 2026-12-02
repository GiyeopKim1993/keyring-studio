'use strict';
/*
 * writing one design out: PDF, SVG, PNG and the crop they share.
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

  function exportCrop(){return IM.cropBoxFor(state.geometry.mask,state.art.w,state.art.h);}

  async function exportPdf(){
    if(!state.geometry.mask||state.job.dirty)return;
    try{
      const names=F.spotNames(),fileName=IM.filenameStem(els.outputName.value)+'.pdf';if(!state.geometry.whitePaths.length)throw new Error('화이트 영역이 없습니다. 작은 조각 제거 기준을 확인해 주세요.');
      const box=exportCrop(),cutPaths=H.shiftPaths(H.cutLoopsOrTrace(state.geometry.mask,state.art.w,state.art.h),box),whitePaths=H.shiftPaths(state.geometry.whitePaths,box);if(!cutPaths.length)throw new Error('칼선이 비어 있습니다.');
      const artwork=IM.cropCanvas(state.art.artCanvas,box);
      F.setStatus('화이트·칼선 스팟 PDF 생성 중…','busy');els.pdfBtn.disabled=true;await IM.sleep();
      const blob=await OutlinePDF.create({artwork,width:box.width,height:box.height,pixelsPerMm:state.art.ppm,whitePaths,cutPaths,whiteName:names.white,cutName:names.cut,whiteTint:F.activeTintPercent()});
      IM.download(fileName,blob);F.setStatus('PDF 다운로드 완료 · RIP에서 스팟과 인쇄 순서를 확인하세요.');
    }catch(e){console.error(e);F.setStatus('PDF 생성 실패: '+e.message,'error');F.toast(e.message);}
    finally{els.pdfBtn.disabled=!state.geometry.mask||state.job.dirty;}
  }

  function exportPng(){if(!state.geometry.mask||state.job.dirty)return;const box=exportCrop(),c=document.createElement('canvas');c.width=box.width;c.height=box.height;const ctx=c.getContext('2d');ctx.beginPath();IM.appendCanvasPaths(ctx,H.shiftPaths(state.geometry.whitePaths,box));ctx.fillStyle='#fff';ctx.fill('evenodd');ctx.drawImage(state.art.artCanvas,box.left,box.top,box.width,box.height,0,0,box.width,box.height);const loops=H.shiftPaths(H.cutLoopsOrTrace(state.geometry.mask,state.art.w,state.art.h),box);ctx.beginPath();IM.appendCanvasPaths(ctx,loops);ctx.strokeStyle='#f21a9b';ctx.lineWidth=Math.max(2,.2*state.art.ppm);ctx.lineJoin='round';ctx.stroke();c.toBlob(b=>{if(b)IM.download(IM.filenameStem(els.outputName.value)+'.png',b);else F.toast('PNG 생성에 실패했습니다.');},'image/png');}

  function exportSvg(){
    if(!state.geometry.mask||state.job.dirty)return;F.setStatus('SVG 벡터 경로 생성 중…','busy');setTimeout(()=>{try{
      const names=F.spotNames(),box=exportCrop(),cut=IM.pathsToSvg(H.shiftPaths(H.cutLoopsOrTrace(state.geometry.mask,state.art.w,state.art.h),box)),white=IM.pathsToSvg(H.shiftPaths(state.geometry.whitePaths,box));
      const width=box.width/state.art.ppm,height=box.height/state.art.ppm,art=IM.cropCanvas(state.art.artCanvas,box),artUrl=art.toDataURL('image/png');
      const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${width.toFixed(4)}mm" height="${height.toFixed(4)}mm" viewBox="0 0 ${box.width} ${box.height}"><metadata>SVG spot names are labels only. Use the PDF for real Separation color spaces. Illustrator: open SVG then Object &gt; Release to Layers (Build) to split Artwork/White/Cutline groups into layers. PDF OCG layers show in Acrobat, not as Illustrator layers.</metadata><g id="Artwork"><image x="0" y="0" width="${box.width}" height="${box.height}" href="${artUrl}"/></g><g id="White" data-spot-name="${F.escapeHtml(names.white)}"><path d="${white}" fill="#ffffff" fill-rule="evenodd"/></g><g id="Cutline" data-spot-name="${F.escapeHtml(names.cut)}"><path d="${cut}" fill="none" stroke="#f21a9b" stroke-width="${(0.2*state.art.ppm).toFixed(3)}" stroke-linejoin="round" stroke-linecap="round"/></g></svg>`;
      IM.download(IM.filenameStem(els.outputName.value)+'.svg',new Blob([svg],{type:'image/svg+xml'}));F.setStatus('SVG 다운로드 완료 · Illustrator에서 Release to Layers로 3레이어 분리하세요.');
    }catch(e){console.error(e);F.setStatus('SVG 생성 실패: '+e.message,'error');F.toast(e.message);}},30);
  }

    Object.assign(F, {
      exportCrop,
      exportPdf,
      exportPng,
      exportSvg,
    });
    return F;
  }

  window.OutlineExportFile = { create };
})();
