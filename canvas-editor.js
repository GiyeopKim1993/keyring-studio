'use strict';
/*
 * the brush editor: painting, undo, and the canvas render.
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

  function drawBrushSegment(a,b,mode){const r=Number(els.brushSize.value)*state.art.ppm/2;IM.drawCapsule(state.geometry.mask,state.art.w,state.art.h,a.x,a.y,b.x,b.y,r);if(mode==='eraser'){
      // Clear the same capsule region after the additive helper has filled it.
      const minX=Math.max(0,Math.floor(Math.min(a.x,b.x)-r)),maxX=Math.min(state.art.w-1,Math.ceil(Math.max(a.x,b.x)+r)),minY=Math.max(0,Math.floor(Math.min(a.y,b.y)-r)),maxY=Math.min(state.art.h-1,Math.ceil(Math.max(a.y,b.y)+r));const vx=b.x-a.x,vy=b.y-a.y,len2=vx*vx+vy*vy,r2=r*r;
      for(let y=minY;y<=maxY;y++)for(let x=minX;x<=maxX;x++){let t=len2?((x-a.x)*vx+(y-a.y)*vy)/len2:0;t=IM.clamp(t,0,1);const dx=x-(a.x+t*vx),dy=y-(a.y+t*vy);if(dx*dx+dy*dy<=r2)state.geometry.mask[y*state.art.w+x]=0;}
    }}

  function eventPoint(e){const r=els.canvas.getBoundingClientRect();return {x:(e.clientX-r.left)*state.art.w/r.width,y:(e.clientY-r.top)*state.art.h/r.height};}

  function pointerDown(e){if(!state.geometry.mask||e.button!==0)return;e.preventDefault();els.canvas.setPointerCapture(e.pointerId);saveHistory();state.editor.painting=true;state.editor.lastPoint=eventPoint(e);drawBrushSegment(state.editor.lastPoint,state.editor.lastPoint,state.editor.tool);render();}

  function pointerMove(e){if(!state.geometry.mask)return;const p=eventPoint(e);state.editor.cursor=p;if(state.editor.painting){drawBrushSegment(state.editor.lastPoint,p,state.editor.tool);state.editor.lastPoint=p;scheduleRender();}else scheduleRender();}

  function pointerUp(){if(!state.editor.painting)return;state.editor.painting=false;state.editor.lastPoint=null;render();H.refreshMetrics();F.setStatus('수정됨 · 검사 지표를 확인하세요.');}

  function render(){if(!state.geometry.mask||!state.art.artCanvas)return;const canvas=els.canvas,ctx=canvas.getContext('2d');canvas.width=state.art.w;canvas.height=state.art.h;ctx.clearRect(0,0,state.art.w,state.art.h);if(state.view.showArt)ctx.drawImage(state.art.artCanvas,0,0);
    const id=ctx.createImageData(state.art.w,state.art.h),d=id.data,w=state.art.w,h=state.art.h,m=state.geometry.mask;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=y*w+x;if(!m[i])continue;const p=i*4;const edge=(x===0||x===w-1||y===0||y===h-1||!m[i-1]||!m[i+1]||!m[i-w]||!m[i+w]);if(edge){d[p]=242;d[p+1]=26;d[p+2]=155;d[p+3]=255;}else{d[p]=36;d[p+1]=178;d[p+2]=139;d[p+3]=42;}}
    state.art.overlayCanvas.getContext('2d').putImageData(id,0,0);if(state.view.showCut)ctx.drawImage(state.art.overlayCanvas,0,0);
    if(state.view.showWhite&&els.whitePreview.checked&&state.geometry.whitePaths.length){
      ctx.beginPath();IM.appendCanvasPaths(ctx,state.geometry.whitePaths);
      // The tint drives the alpha so 40% white looks like 40% on screen too.
      ctx.fillStyle=`rgba(40,184,222,${(0.06+0.26*(F.activeTintPercent()/100)).toFixed(3)})`;ctx.fill('evenodd');
      ctx.strokeStyle='rgba(18,161,204,.9)';ctx.lineWidth=Math.max(1,1.5*state.art.w/Math.max(canvas.clientWidth,1));ctx.stroke();
    }
    if(state.editor.cursor&&state.editor.tool){const r=Number(els.brushSize.value)*state.art.ppm/2;ctx.beginPath();ctx.arc(state.editor.cursor.x,state.editor.cursor.y,r,0,Math.PI*2);ctx.strokeStyle=state.editor.tool==='brush'?'#0c9c75':'#cc6671';ctx.lineWidth=Math.max(1,2*state.art.w/canvas.clientWidth);ctx.setLineDash([5,4]);ctx.stroke();ctx.setLineDash([]);}
    els.canvasWrap.classList.add('has-image');els.canvasWrap.classList.remove('empty-state');
  }

  function resetEdits(){if(!state.geometry.autoMask)return;state.geometry.mask=state.geometry.autoMask.slice();state.editor.history=[];render();H.refreshMetrics();els.undoBtn.disabled=true;F.setStatus('자동 파이프라인 결과로 되돌렸습니다.');}

  function saveHistory(){state.editor.history.push(state.geometry.mask.slice());if(state.editor.history.length>12)state.editor.history.shift();els.undoBtn.disabled=false;}

  function scheduleRender(){if(V.renderQueued)return;V.renderQueued=true;requestAnimationFrame(()=>{V.renderQueued=false;render();});}

  function undo(){if(!state.editor.history.length)return;state.geometry.mask=state.editor.history.pop();render();H.refreshMetrics();els.undoBtn.disabled=!state.editor.history.length;F.toast('한 단계 되돌렸습니다.');}

    Object.assign(F, {
      drawBrushSegment,
      eventPoint,
      pointerDown,
      pointerMove,
      pointerUp,
      render,
      resetEdits,
      saveHistory,
      scheduleRender,
      undo,
    });
    return F;
  }

  window.OutlineCanvasEditor = { create };
})();
