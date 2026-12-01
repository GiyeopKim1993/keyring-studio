(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const els = {
    fileInput:$('fileInput'),dropZone:$('dropZone'),fileMeta:$('fileMeta'),processBtn:$('processBtn'),status:$('pipelineStatus'),
    canvasWrap:$('canvasWrap'),canvas:$('editorCanvas'),emptyMessage:$('emptyMessage'),brushTool:$('brushTool'),eraserTool:$('eraserTool'),
    brushSize:$('brushSize'),brushSizeText:$('brushSizeText'),undoBtn:$('undoBtn'),resetEditsBtn:$('resetEditsBtn'),fitBtn:$('fitBtn'),
    pdfBtn:$('pdfBtn'),svgBtn:$('svgBtn'),pngBtn:$('pngBtn'),jsonBtn:$('jsonBtn'),toast:$('toast'),
    whiteSwatch:$('whiteSwatch'),whiteCustom:$('whiteCustom'),whiteCustomWrap:$('whiteCustomWrap'),cutSwatch:$('cutSwatch'),
    whitePreview:$('whitePreview'),whiteInfo:$('whiteInfo'),outputName:$('outputName'),
    editWhiteTint:$('editWhiteTint'),editWhiteTintText:$('editWhiteTintText'),editTintLabel:$('editTintLabel'),
    keyringInfo:$('keyringInfo'),keyringMeta:$('keyringMeta'),
    metricStatus:$('metricStatus'),metricSize:$('metricSize'),metricComponents:$('metricComponents'),metricHoles:$('metricHoles'),metricWebs:$('metricWebs'),
    modeSingle:$('modeSingle'),modeSheet:$('modeSheet'),singleExportBox:$('singleExportBox'),sheetExportBox:$('sheetExportBox'),expoSummary:$('expoSummary')
  };
  const state={file:null,sourceBitmap:null,artCanvas:null,overlayCanvas:null,w:0,h:0,ppm:0,artMask:null,whitePaths:[],whiteAreaMm2:0,autoMask:null,mask:null,maskSlot:-1,tool:'brush',painting:false,lastPoint:null,history:[],metrics:null,cutLoops:null,cutVectorInfo:null,sourceName:'',cursor:null,dirty:false,customFileName:false,busy:false,loadVersion:0,showArt:true,showWhite:true,showCut:true,flipX:false};
  let batchFiles=[],batchBusy=false;
  // Default white density for single mode and for batch items not yet given
  // their own; once processed, each work-list object carries its whiteTint.
  let tintDefault=100;
  // One editing operation at a time. A tab click can never interleave with
  // the middle of a batch item and leave `state` half-loaded.
  let editorQueue=Promise.resolve();
  // Bumped whenever the file list is replaced. An in-flight run that sees a
  // newer generation stops writing instead of filling the new batch.
  let batchGeneration=0;
  function withEditor(fn){
    const run=editorQueue.then(fn,fn);
    // Keep the queue alive, but never let a failure vanish silently.
    editorQueue=run.catch(()=>{});
    // Reported, not rethrown: these run from event listeners, so throwing would
    // only produce an unhandled rejection nobody can act on.
    return run.catch(err=>{console.error(err);toast('작업 실패: '+(err&&err.message?err.message:err));});
  }
  // Results live in a store that requires an explicit slot on every write,
  // so a tab switch mid-batch can no longer redirect a result.
  const batchStore=new OutlineBatchStore.BatchStore(0);
  const renderState=new OutlineRenderState.RenderState(snapshot=>{if(snapshot)Object.assign(state,snapshot);});
  // Debug handle: lets the test suite observe internal work without scraping the UI.
  window.__outline={state,batchStore,renderState};
  const pdfNestingItems=[];
  // The vendored ClipperLib only auto-publishes to `window` when a DOM exists, so
  // hand the nesting engine the module explicitly. Without this the outline
  // offset silently does nothing and items pack with zero clearance.
  (function injectClipper(){
    const lib=window.ClipperLib||window.__clipperModule;
    if(lib&&window.OutlineNesting&&window.OutlineNesting.exposeClipper)window.OutlineNesting.exposeClipper(lib);
  })();
  // Source pixels are the budget: never upscale, never downscale below what the
  // file carries at the requested physical size. The cap is the press
  // addressability; the area cap keeps one canvas inside browser memory.
  // KEYRING_HEAD_ROOM_MM: boss(5mm)+slide margin above the silhouette top.
  const MAX_DPI=1440, MAX_AREA_PX=160e6, PAD_MM=10, MIN_CORE_MM2=25, WHITE_CHOKE_MM=0.3, WHITE_OPEN_MM=0.15, KEYRING_HEAD_ROOM_MM=6,
    // 35 mm slit base geometry is only ever drawn from a packing result now
    // (this site never fills bases), so the tolerance is a constant instead of
    // a control; site B keeps the input.
    BASE_SLIT_TOLERANCE_MM=0.3;
  let toastTimer=0;

  // Everything processPipeline() reads, serialised. A saved batch result is only
  // reusable while this string is unchanged, so ANY setting change (mirror,
  // offset, height, tab, gap-fill...) invalidates it automatically.
  const SETTING_IDS=['offsetInput','heightInput','webInput','gapInput','speckInput','alphaInput'];
  function settingsKey(){return JSON.stringify(settings());}
  try{window.__outlineDebug=Object.assign(window.__outlineDebug||{},{settingsKey:()=>settingsKey()});}catch(_){ }
  function settings(){
    const number=(id,fallback)=>{const el=$(id),value=Number(el.value);return el.value!==''&&Number.isFinite(value)?value:fallback;};
    const height=number('heightInput',65),offset=number('offsetInput',2);
    // `targetHeight` is the long-side budget (name kept for settingsKey stability).
    return {targetHeight:height,offset,webWidth:number('webInput',10),gap:number('gapInput',4),
      speck:number('speckInput',1),alpha:number('alphaInput',8),
      flipX:!!state.flipX};
  }
  function setStatus(text,kind=''){els.status.textContent=text;els.status.className='status-line '+kind;}
  function toast(text){els.toast.textContent=text;els.toast.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>els.toast.classList.remove('show'),2200);}
  function setEnabled(on){[els.brushTool,els.eraserTool,els.brushSize,els.undoBtn,els.resetEditsBtn,els.fitBtn,els.pdfBtn,els.svgBtn,els.pngBtn,els.jsonBtn,els.editWhiteTint].forEach(x=>x.disabled=!on);}
  function sleep(){return new Promise(r=>setTimeout(r,20));}
  function clamp(v,a,b){return Math.max(a,Math.min(b,v));}

  // Exact Euclidean distance transform (Felzenszwalb-Huttenlocher), separable and linear-time.
  function edt1d(f,n,d,v,z){
    let first=-1;for(let i=0;i<n;i++)if(f[i]<1e19){first=i;break;}
    if(first<0){for(let i=0;i<n;i++)d[i]=1e20;return;}
    let k=0;v[0]=first;z[0]=-Infinity;z[1]=Infinity;
    for(let q=first+1;q<n;q++){
      if(f[q]>=1e19)continue;
      let s=((f[q]+q*q)-(f[v[k]]+v[k]*v[k]))/(2*q-2*v[k]);
      while(s<=z[k]){k--;s=((f[q]+q*q)-(f[v[k]]+v[k]*v[k]))/(2*q-2*v[k]);}
      k++;v[k]=q;z[k]=s;z[k+1]=Infinity;
    }
    k=0;
    for(let q=0;q<n;q++){while(z[k+1]<q)k++;const dx=q-v[k];d[q]=dx*dx+f[v[k]];}
  }
  function distanceField(mask,w,h,featureValue){
    const n=w*h,inf=1e20,tmp=new Float64Array(n),out=new Float64Array(n),max=Math.max(w,h);
    const f=new Float64Array(max),d=new Float64Array(max),v=new Int32Array(max),z=new Float64Array(max+1);
    for(let x=0;x<w;x++){
      for(let y=0;y<h;y++)f[y]=(mask[y*w+x]===featureValue)?0:inf;
      edt1d(f,h,d,v,z);for(let y=0;y<h;y++)tmp[y*w+x]=d[y];
    }
    for(let y=0;y<h;y++){
      const off=y*w;for(let x=0;x<w;x++)f[x]=tmp[off+x];
      edt1d(f,w,d,v,z);for(let x=0;x<w;x++)out[off+x]=d[x];
    }
    return out;
  }
  function dilate(mask,w,h,r){const d=distanceField(mask,w,h,1),r2=r*r,out=new Uint8Array(mask.length);for(let i=0;i<out.length;i++)out[i]=(d[i]<=r2)?1:0;return out;}
  function erode(mask,w,h,r){const d=distanceField(mask,w,h,0),r2=r*r,out=new Uint8Array(mask.length);for(let i=0;i<out.length;i++)out[i]=(mask[i]&&d[i]>r2)?1:0;return out;}
  function closing(mask,w,h,r){return erode(dilate(mask,w,h,r),w,h,r);}

  function components(mask,w,h,minArea=0,collectBoundary=false){
    const n=w*h,labels=new Int32Array(n),queue=new Int32Array(n),result=[];let id=0;
    for(let start=0;start<n;start++){
      if(!mask[start]||labels[start])continue;
      id++;let head=0,tail=0;queue[tail++]=start;labels[start]=id;
      let area=0,minX=w,minY=h,maxX=0,maxY=0,upperHit=false;const boundary=[];
      while(head<tail){
        const p=queue[head++],x=p%w,y=(p-x)/w;area++;if(x<minX)minX=x;if(y<minY)minY=y;if(x>maxX)maxX=x;if(y>maxY)maxY=y;
        let edge=false;
        for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
          if(!dx&&!dy)continue;const xx=x+dx,yy=y+dy;
          if(xx<0||xx>=w||yy<0||yy>=h){edge=true;continue;}
          const q=yy*w+xx;if(!mask[q]){edge=true;continue;}if(labels[q]===0){labels[q]=id;queue[tail++]=q;}
        }
        if(edge&&collectBoundary)boundary.push(p);
      }
      result.push({id,area,minX,minY,maxX,maxY,upperHit,boundary:collectBoundary?boundary:null});
    }
    return {labels,items:result.filter(c=>c.area>=minArea)};
  }
  function removeSmall(mask,w,h,ppm,minArea){
    const threshold=Math.max(1,Math.round(ppm*ppm*minArea));const cc=components(mask,w,h,0,false);const keep=new Uint8Array(mask.length);let removed=0,kept=0;
    for(const c of cc.items){if(c.area<threshold)removed++;else kept++;}
    for(let i=0;i<mask.length;i++){const id=cc.labels[i];if(id&&cc.items[id-1].area>=threshold)keep[i]=1;}
    return {mask:keep,removed,kept};
  }
  function fillHoles(mask,w,h){
    const n=w*h,seen=new Uint8Array(n),queue=new Int32Array(n);let head=0,tail=0;
    const push=(p)=>{if(!seen[p]&&!mask[p]){seen[p]=1;queue[tail++]=p;}};
    for(let x=0;x<w;x++){push(x);push((h-1)*w+x);}for(let y=0;y<h;y++){push(y*w);push(y*w+w-1);}
    while(head<tail){const p=queue[head++],x=p%w,y=(p-x)/w;if(x>0)push(p-1);if(x+1<w)push(p+1);if(y>0)push(p-w);if(y+1<h)push(p+w);}
    const out=new Uint8Array(mask.length);let holes=0;for(let i=0;i<n;i++){out[i]=mask[i]||!seen[i]?1:0;if(!mask[i]&&!seen[i])holes++;}
    return {mask:out,holes};
  }
  function stats(mask,w,h){let minX=w,minY=h,maxX=-1,maxY=-1,sumX=0,sumY=0,area=0;for(let y=0;y<h;y++)for(let x=0;x<w;x++){if(mask[y*w+x]){area++;if(x<minX)minX=x;if(x>maxX)maxX=x;if(y<minY)minY=y;if(y>maxY)maxY=y;sumX+=x;sumY+=y;}}return {area,minX,minY,maxX,maxY,cx:area?sumX/area:0,cy:area?sumY/area:0,width:maxX-minX+1,height:maxY-minY+1};}
  function segmentInside(mask,w,h,x1,y1,x2,y2){const len=Math.hypot(x2-x1,y2-y1),steps=Math.max(1,Math.ceil(len/3));for(let i=0;i<=steps;i++){const t=i/steps,x=Math.round(x1+(x2-x1)*t),y=Math.round(y1+(y2-y1)*t);if(x<0||x>=w||y<0||y>=h||!mask[y*w+x])return false;}return true;}
  function drawCapsule(mask,w,h,x1,y1,x2,y2,r){const minX=Math.max(0,Math.floor(Math.min(x1,x2)-r)),maxX=Math.min(w-1,Math.ceil(Math.max(x1,x2)+r));const minY=Math.max(0,Math.floor(Math.min(y1,y2)-r)),maxY=Math.min(h-1,Math.ceil(Math.max(y1,y2)+r));const vx=x2-x1,vy=y2-y1,len2=vx*vx+vy*vy,r2=r*r;let add=0;
    for(let y=minY;y<=maxY;y++)for(let x=minX;x<=maxX;x++){let t=len2?((x-x1)*vx+(y-y1)*vy)/len2:0;t=clamp(t,0,1);const dx=x-(x1+t*vx),dy=y-(y1+t*vy);const p=y*w+x;if(dx*dx+dy*dy<=r2&&!mask[p]){mask[p]=1;add++;}}
    return add;
  }
  function detectNecks(mask,w,h,ppm,webWidth){
    const radius=webWidth*ppm/2,core=erode(mask,w,h,radius),cc=components(core,w,h,MIN_CORE_MM2*ppm*ppm,true),cores=cc.items;
    const added=[];const bucket=radius||1,maxGap=webWidth*ppm,maxGap2=maxGap*maxGap;
    for(let ai=0;ai<cores.length;ai++)for(let bi=ai+1;bi<cores.length;bi++){
      const a=cores[ai],b=cores[bi];const gx=Math.max(0,a.minX-b.maxX,b.minX-a.maxX),gy=Math.max(0,a.minY-b.maxY,b.minY-a.maxY);if(gx*gx+gy*gy>maxGap2)continue;
      const grid=new Map();for(const p of b.boundary){const x=p%w,y=(p-x)/w,bx=Math.floor(x/bucket),by=Math.floor(y/bucket),key=bx+','+by;let arr=grid.get(key);if(!arr){arr=[];grid.set(key,arr);}arr.push(p);}
      let best=maxGap2+1,p1=-1,p2=-1;
      for(const q of a.boundary){const x=q%w,y=(q-x)/w,bx=Math.floor(x/bucket),by=Math.floor(y/bucket);for(let oy=-1;oy<=1;oy++)for(let ox=-1;ox<=1;ox++){const arr=grid.get((bx+ox)+','+(by+oy));if(!arr)continue;for(const p of arr){const xx=p%w,yy=(p-xx)/w,dx=x-xx,dy=y-yy,d=dx*dx+dy*dy;if(d<best){best=d;p1=q;p2=p;}}}}
      if(p1<0||best>maxGap2)continue;const x1=p1%w,y1=(p1-x1)/w,x2=p2%w,y2=(p2-x2)/w;if(!segmentInside(mask,w,h,x1,y1,x2,y2))continue;
      const add=drawCapsule(mask,w,h,x1,y1,x2,y2,radius);if(add)added.push({widthMm:webWidth,gapMm:Math.sqrt(best)/ppm,addedPixels:add,fromPx:[x1,y1],toPx:[x2,y2]});
    }
    return {mask,webs:added,cores:cores.length};
  }
  async function processPipeline(budgetMm,budgetPass=0){
    if(!state.file)return;const s=settings();
    // The size input is the LONG SIDE OF THE FINISHED BLANK, head included:
    // that is the part that gets cut and shipped. The head (boss, hole, neck)
    // and the +5/-3 reinforcement are ABSOLUTE millimetre geometry added after
    // the artwork budget, so an artwork budget of (T-2*offset) yields a blank
    // of about T+9 mm. The overshoot is scale-invariant (all absolute mm), so
    // the first pass measures it and one corrected re-run lands on T.
    const activeHeight=budgetMm??(s.targetHeight-2*s.offset),activeWidth=activeHeight;
    const invalid=SETTING_IDS.map($).find(el=>el.value===''||!el.checkValidity());
    if(invalid){setStatus('설정값이 허용 범위를 벗어났습니다. 입력값을 확인하세요.','error');invalid.focus();return;}
    if(activeHeight<=10||activeWidth<=10){toast('최종 크기가 외곽 여유·탭보다 너무 작습니다.');return;}
    // A failed re-run must never expose stale geometry paired with a new image.
    state.mask=null;state.autoMask=null;state.whitePaths=[];state.whiteAreaMm2=0;state.metrics=null;state.history=[];state.cutLoops=null;state.cutVectorInfo=null;state.dirty=false;state.busy=true;document.body.dataset.busy='1';els.fileInput.disabled=true;
    setEnabled(false);els.processBtn.disabled=true;updateWhiteInfo();resetKeyringInfo('계산 중…');setStatus('알파 마스크 정리 중…','busy');;await sleep();
    try{
      const crop=state.croppedCanvas;
      // Rasterise along the axis that will consume the budget (same choice the
      // ppm rule below makes on the thresholded bbox): wide artwork is built
      // to width, tall artwork to height.
      const wide=crop.width*activeHeight>crop.height*activeWidth;
      const nominalPpm=Math.min(wide?crop.width/activeWidth:crop.height/activeHeight,MAX_DPI/25.4);
      let targetPx,scaledW;
      if(wide){scaledW=Math.max(1,Math.round(activeWidth*nominalPpm));targetPx=Math.max(1,Math.round(crop.height*scaledW/crop.width));}
      else{targetPx=Math.max(1,Math.round(activeHeight*nominalPpm));scaledW=Math.max(1,Math.round(crop.width*targetPx/crop.height));}
      if(scaledW*targetPx>MAX_AREA_PX){const f=Math.sqrt(MAX_AREA_PX/(scaledW*targetPx));targetPx=Math.max(1,Math.round(targetPx*f));scaledW=Math.max(1,Math.round(scaledW*f));}
      const scaled=document.createElement('canvas');scaled.width=scaledW;scaled.height=targetPx;scaled.getContext('2d').drawImage(crop,0,0,scaledW,targetPx);
      const scaledData=scaled.getContext('2d').getImageData(0,0,scaledW,targetPx).data,scaledMask=new Uint8Array(scaledW*targetPx);let minX=scaledW,minY=targetPx,maxX=-1,maxY=-1;
      for(let y=0;y<targetPx;y++)for(let x=0;x<scaledW;x++)if(scaledData[(y*scaledW+x)*4+3]>s.alpha){scaledMask[y*scaledW+x]=1;if(x<minX)minX=x;if(x>maxX)maxX=x;if(y<minY)minY=y;if(y>maxY)maxY=y;}
      if(maxY<minY)throw new Error('알파 임계값보다 높은 전경 픽셀이 없습니다.');
      const activePxH=maxY-minY+1,activePxW=maxX-minX+1;
      // Long-side rule on the thresholded bbox: the ppm that keeps BOTH
      // budgets, so the binding axis lands exactly on its budget and the
      // final cut's long side equals the requested size.
      const ppm=Math.max(activePxW/activeWidth,activePxH/activeHeight);
      const scaledCleaned=removeSmall(scaledMask,scaledW,targetPx,ppm,s.speck);
      if(!scaledCleaned.kept)throw new Error('작은 조각 제거 후 남은 알파 영역이 없습니다. 제거 기준을 낮춰 주세요.');
      const safety=s.offset+s.webWidth/2+1;
      // Headroom for the keyring head: the boss circle reaches hole_r+boss_r
      // (5 mm) above the local top and the side-clearance slide can raise the
      // hole further; M2 measures the real need, M1 reserves a fixed margin.
      const padX=Math.ceil(Math.max(PAD_MM,safety)*ppm);
      const padY=Math.ceil(Math.max(PAD_MM,safety+KEYRING_HEAD_ROOM_MM)*ppm);
      const w=scaledW+padX*2,h=targetPx+padY*2;
      const art=document.createElement('canvas');art.width=w;art.height=h;art.getContext('2d').drawImage(scaled,padX,padY);state.artCanvas=art;state.w=w;state.h=h;state.ppm=ppm;
      const cleaned={mask:new Uint8Array(w*h),removed:scaledCleaned.removed,kept:scaledCleaned.kept};
      for(let y=0;y<targetPx;y++)cleaned.mask.set(scaledCleaned.mask.subarray(y*scaledW,(y+1)*scaledW),(y+padY)*w+padX);
      // Unlike the cut silhouette, the white spot retains transparent holes.
      setStatus('화이트 0.3mm 침식 + 0.15mm 오프닝 벡터화 중…','busy');await sleep();
      state.whitePaths=makeWhitePaths(cleaned.mask,w,h,ppm,WHITE_CHOKE_MM,WHITE_OPEN_MM);
      state.whiteAreaMm2=pathsArea(state.whitePaths)/(ppm*ppm);
      const filled=fillHoles(cleaned.mask,w,h);state.artMask=filled.mask;
      ;setStatus('외곽 오프셋 및 목 연결 감지…','busy');await sleep();
      let outline=dilate(state.artMask,w,h,s.offset*ppm);const beforeWebs=outline.slice();
      const neck=detectNecks(outline,w,h,ppm,s.webWidth);outline=neck.mask;
      ;setStatus('키링 헤드 자리 준비 중…','busy');await sleep();
      const baseStats=stats(outline,w,h);if(baseStats.area===0)throw new Error('실루엣 마스크가 비었습니다.');
      // ---- keyring stage (M2: illupdf port, mm space) ---------------------
      // Trace the vector silhouette, convert it to millimetres (Y stays down,
      // so theta comes out mirrored against illupdf's Y-up and |theta| is the
      // invariant), then run the exact illupdf sequence: area filter ->
      // island attach -> 0.1 mm open/close -> +5/-3 expand/shrink -> balance.
      // M2 keeps the RASTER pipeline untouched (mask, metrics and every
      // golden stay byte-identical); M3 feeds this into the cut path.
      state.cutCfg=null;state.prefitLoops=null;
      state.keyringInfo=computeKeyring(outline,w,h,ppm);
      // Land the FINISHED blank on the requested long side. The measured
      // overshoot (head + prep, all absolute mm) is subtracted from the
      // artwork budget and the pipeline re-runs; the residual is a contraction
      // (~4x smaller per pass: 70.95 -> 65.29 -> 64.92 -> 65.00 on 27.png), so
      // iterate while it exceeds the tolerance, bounded, and only items that
      // have not converged pay for the extra pass.
      if(state.keyringInfo&&budgetPass<3){
        const longSide=Math.max(state.keyringInfo.outerSizeMm[0],state.keyringInfo.outerSizeMm[1]);
        if(Math.abs(longSide-s.targetHeight)>0.05){
          const next=activeHeight+(s.targetHeight-longSide);
          if(next>=10){
            setStatus(`최종 크기 보정 ${budgetPass+1}: blank ${longSide.toFixed(1)} mm → 예산 ${next.toFixed(1)} mm로 재실행…`,'busy');await sleep();
            return await processPipeline(next,budgetPass+1);
          }
        }
      }
      // M3: the head is part of the cut now. If the reinforced outer reaches
      // past the canvas (only possible when the clearance slide fires deep on
      // a narrow spire — 0/62 real images, but bounded by the 15 mm global
      // peak floor), shift the whole artwork down/right by the overflow and
      // keep the canvas: no raster, metric or export ever sees a clipped head.
      const krShift=canvasShiftForKeyring(state.keyringInfo,w,h,ppm);
      if(krShift[0]||krShift[1]){
        const shiftAll=(m)=>shiftMaskBy(m,w,h,krShift[0],krShift[1]);
        cleaned.mask=shiftAll(cleaned.mask);state.artMask=shiftAll(state.artMask);outline=shiftAll(outline);
        state.artCanvas=shiftCanvasBy(state.artCanvas,w,h,krShift[0],krShift[1]);
        state.whitePaths=CutVector.shiftLoops(state.whitePaths,krShift[0],krShift[1]);
        if(state.keyringInfo)shiftKeyringInfo(state.keyringInfo,krShift[0]/ppm,krShift[1]/ppm);
        state.keyringShiftPx=krShift;
      }else state.keyringShiftPx=[0,0];
      const gapRadius=(s.gap/2)*ppm;let closed=outline;if(s.gap>0)closed=closing(outline,w,h,gapRadius);
      let gapPixels=0;for(let i=0;i<closed.length;i++)if(closed[i]&&!outline[i])gapPixels++;
      // Cut vector: analytic keyring emitter — the reinforced outer plus the
      // 3 mm hole as an inner loop, in pixel space (cutLoopsOrTrace hands it
      // to the SVG/PDF/PNG exports; any brush edit falls back to a trace).
      if(state.keyringInfo){
        state.cutLoops=[keyringLoopToPx(state.keyringInfo.outerOut,ppm),keyringLoopToPx(state.keyringInfo.holeOut,ppm)];
        state.cutVectorInfo={source:'keyring',points:state.cutLoops[0].length,holePoints:state.cutLoops[1].length,thetaRad:state.keyringInfo.thetaRad,iterations:state.keyringInfo.iterations,bridges:state.keyringInfo.bridges};
      }else{state.cutLoops=null;state.cutVectorInfo=null;}
      // Body holes are filled BEFORE the head is rasterised: buildBaseOutline
      // keeps the largest loop plus bridged islands, so enclosed body holes are
      // not part of the keyring outer at all (illupdf semantics) — leaving one
      // open in the mask reports a second hole with no cut line around it.
      // Order matters:
      //  1. fillHoles on the BODY — buildBaseOutline keeps the largest loop
      //     plus bridged islands, so enclosed artwork holes are not part of the
      //     keyring outer at all (illupdf semantics); leaving one open in the
      //     mask would report a hole with no cut line around it.
      //  2. rasterizeKeyring REBUILDS the mask from the vector, so body pixels
      //     the +5/-3 prep moved outside the cut disappear.
      //  3. removeSmall LAST — the reinforced outer can carry a hair spike
      //     (07.png: a 0.68 mm² lens where a boss gap bridge meets the flank,
      //     plus 0.01-0.04 mm² slivers) which the speck filter drops. The
      //     hanging hole is ~6.8 mm², far above the 1 mm² default, so it
      //     survives; fillHoles must never run after it or it plugs the hole.
      const filledBody=fillHoles(closed,w,h);
      const rasterMask=state.keyringInfo?rasterizeKeyring(filledBody.mask,w,h,{outer:state.keyringInfo.outerOut,holePath:state.keyringInfo.holeOut},ppm):filledBody.mask;
      try{if(location.search.includes('debug=1')){window.__preSmall=rasterMask;window.__whitePaths=state.whitePaths;}}catch(_){ }
      const cleanedFinal=removeSmall(rasterMask,w,h,ppm,s.speck).mask;
      const finalFilled={mask:cleanedFinal,holes:state.keyringInfo?0:filledBody.holes};
      state.mask=finalFilled.mask;state.autoMask=state.mask.slice();state.history=[];
      const webAdded=beforeWebs.reduce((a,v,i)=>a+((!v&&outline[i])?1:0),0)/(ppm*ppm);
      state.metrics={source:state.sourceName,activeArtworkHeightMm:activePxH/ppm,activeArtworkWidthMm:activePxW/ppm,pixelsPerMm:ppm,globalOuterOffsetMm:s.offset,targetOverallCutSizeMm:s.targetHeight,longSideRule:true,
        actualCutSizeMm:null,componentsRemoved:cleaned.removed,componentsKept:cleaned.kept,initialHolesFilled:filled.holes,whiteChokeMm:WHITE_CHOKE_MM,whiteOpenMm:WHITE_OPEN_MM,whiteAreaMm2:state.whiteAreaMm2,whiteAlphaThreshold:s.alpha,whiteMinIslandAreaMm2:s.speck,whiteHolesPreserved:true,neckCoreCount:neck.cores,
        detectedWebCount:neck.webs.length,detectedWebs:neck.webs.map(x=>({...x,fromPx:x.fromPx.map(v=>v/ppm),toPx:x.toPx.map(v=>v/ppm)})),neckWebAddedAreaMm2:webAdded,
        outlineWidthMm:baseStats.width/ppm,outlineHeightMm:baseStats.height/ppm,gapFillThresholdMm:s.gap,gapFillAreaMm2:gapPixels/(ppm*ppm),
        keyringHoleCenterMm:state.keyringInfo?state.keyringInfo.holeCenterMm:null,keyringThetaRad:state.keyringInfo?state.keyringInfo.thetaRad:null,keyringIterations:state.keyringInfo?state.keyringInfo.iterations:null,keyringBridges:state.keyringInfo?state.keyringInfo.bridges:null,keyringOuterSizeMm:state.keyringInfo?state.keyringInfo.outerSizeMm:null,keyringOuterAreaMm2:state.keyringInfo?state.keyringInfo.outerAreaMm2:null,keyringShiftPx:state.keyringShiftPx,keyringHeadRoomMm:KEYRING_HEAD_ROOM_MM,keyringHoleVisiblePx:state.keyringInfo?state.keyringInfo.holeVisiblePx:null,keyringOuterPointsRaw:state.keyringInfo?state.keyringInfo.outer.length:null,keyringOuterPointsCut:state.keyringInfo?state.keyringInfo.outerOut.length:null,keyringHoleRingMm:state.keyringInfo?keyringHoleRingMm(state.keyringInfo):null,
        cutVectorized:!!state.cutLoops,cutSimplifyTolMm:typeof CutVector!=='undefined'?CutVector.SIMPLIFY_TOL_MM:null,cutFitTolMm:typeof CutVector!=='undefined'?CutVector.FIT_TOL_MM:null,finalHolesFilled:finalFilled.holes};
      // Debug-only stage snapshot for pipeline reports (?debug=1): raw mask of
      // every conversion step plus the fitted vector loops in pixel coords.
      try{if(location.search.includes('debug=1'))window.__stages={w,h,ppm,cleaned:cleaned.mask,outline:outline,closed:closed,final:finalFilled.mask,cutMask:cleanedFinal,vec:state.cutLoops,info:state.cutVectorInfo,keyring:state.keyringInfo,shiftPx:state.keyringShiftPx};}catch(_){ }
      state.overlayCanvas=document.createElement('canvas');state.overlayCanvas.width=w;state.overlayCanvas.height=h;
      state.dirty=JSON.stringify(s)!==JSON.stringify(settings());
      ;render();refreshMetrics();setEnabled(true);els.undoBtn.disabled=true;els.processBtn.disabled=false;$('workflowStep3').disabled=false;$('workflowStep4').disabled=false;syncTintSlider();updateWhiteInfo();updateKeyringInfo();
      if(state.dirty){markPipelineDirty();}else if(!state.whitePaths.length){setStatus('화이트 영역이 없습니다. 제거 기준과 침식 후 형상을 확인하세요.','error');}
      else{setStatus('처리 완료 · 브러시/지우개로 직접 수정할 수 있습니다.');}toast('파이프라인 완료');
    }catch(err){console.error(err);resetKeyringInfo('계산 실패');setStatus('오류: '+(err.message||err),'error');els.processBtn.disabled=false;setEnabled(!!state.mask);}
    finally{state.busy=false;delete document.body.dataset.busy;els.fileInput.disabled=false;}
  }

  // Background regions the border flood cannot reach ARE the holes; counting
  // their labels gives a hole COUNT (fillHoles().holes counts pixels).
  function enclosedRegionCount(mask,w,h,minAreaPx=1){
    const n=w*h,labels=new Int32Array(n),queue=new Int32Array(n);let id=0,count=0;
    for(let start=0;start<n;start++){
      if(mask[start]||labels[start])continue;
      id++;let head=0,tail=0;queue[tail++]=start;labels[start]=id;let area=0,touchesBorder=false;
      while(head<tail){
        const p=queue[head++],x=p%w,y=(p-x)/w;area++;
        if(x===0||y===0||x===w-1||y===h-1)touchesBorder=true;
        if(x>0&&!mask[p-1]&&!labels[p-1]){labels[p-1]=id;queue[tail++]=p-1;}
        if(x+1<w&&!mask[p+1]&&!labels[p+1]){labels[p+1]=id;queue[tail++]=p+1;}
        if(y>0&&!mask[p-w]&&!labels[p-w]){labels[p-w]=id;queue[tail++]=p-w;}
        if(y+1<h&&!mask[p+w]&&!labels[p+w]){labels[p+w]=id;queue[tail++]=p+w;}
      }
      if(!touchesBorder&&area>=minAreaPx)count++;
    }
    return count;
  }
  function maskStats(){if(!state.mask)return null;const s=stats(state.mask,state.w,state.h),cc=components(state.mask,state.w,state.h,0,false);const noHoles=fillHoles(state.mask,state.w,state.h);let holePixels=0;for(let i=0;i<state.mask.length;i++)if(noHoles.mask[i]&&!state.mask[i])holePixels++;
    // A keyring is supposed to carry exactly one hole (the 3 mm hanging hole);
    // any other count is a defect, so PASS now means components===1 and
    // holes===expectedHoles instead of holes===0.
    // Rasterising two boundaries that sit ~0.1 mm apart (the hole's lower arc
    // and the neck edge, 07.png) can leave a 9-px crack that reads as a second
    // enclosed region, so only regions at or above the speck threshold count.
    const minHolePx=Math.max(1,Math.round(state.ppm*state.ppm*(state.metrics&&state.metrics.whiteMinIslandAreaMm2||1)));
    const expectedHoles=state.keyringInfo&&state.keyringInfo.holeVisiblePx?1:0;
    return {...s,components:cc.items.length,holes:enclosedRegionCount(state.mask,state.w,state.h,minHolePx),holePixels,expectedHoles};}
  function refreshMetrics(){if(!state.mask)return;const m=maskStats(),ppm=state.ppm,actualH=m.height/ppm,actualW=m.width/ppm;state.metrics.actualCutSizeMm=[actualW,actualH];const pass=m.components===1&&m.holes===m.expectedHoles;els.metricStatus.textContent=pass?'PASS':'검토 필요';els.metricStatus.style.color=pass?'#15976f':'#d28524';els.metricStatus.title='';els.metricSize.textContent=`${actualW.toFixed(1)} × ${actualH.toFixed(1)} mm`;els.metricComponents.textContent=String(m.components);els.metricHoles.textContent=String(m.holes);els.metricWebs.textContent=String(state.metrics.detectedWebCount||0);}
  let renderQueued=false;
  function scheduleRender(){if(renderQueued)return;renderQueued=true;requestAnimationFrame(()=>{renderQueued=false;render();});}
  function render(){if(!state.mask||!state.artCanvas)return;const canvas=els.canvas,ctx=canvas.getContext('2d');canvas.width=state.w;canvas.height=state.h;ctx.clearRect(0,0,state.w,state.h);if(state.showArt)ctx.drawImage(state.artCanvas,0,0);
    const id=ctx.createImageData(state.w,state.h),d=id.data,w=state.w,h=state.h,m=state.mask;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=y*w+x;if(!m[i])continue;const p=i*4;const edge=(x===0||x===w-1||y===0||y===h-1||!m[i-1]||!m[i+1]||!m[i-w]||!m[i+w]);if(edge){d[p]=242;d[p+1]=26;d[p+2]=155;d[p+3]=255;}else{d[p]=36;d[p+1]=178;d[p+2]=139;d[p+3]=42;}}
    state.overlayCanvas.getContext('2d').putImageData(id,0,0);if(state.showCut)ctx.drawImage(state.overlayCanvas,0,0);
    if(state.showWhite&&els.whitePreview.checked&&state.whitePaths.length){
      ctx.beginPath();appendCanvasPaths(ctx,state.whitePaths);
      // The tint drives the alpha so 40% white looks like 40% on screen too.
      ctx.fillStyle=`rgba(40,184,222,${(0.06+0.26*(activeTintPercent()/100)).toFixed(3)})`;ctx.fill('evenodd');
      ctx.strokeStyle='rgba(18,161,204,.9)';ctx.lineWidth=Math.max(1,1.5*state.w/Math.max(canvas.clientWidth,1));ctx.stroke();
    }
    if(state.cursor&&state.tool){const r=Number(els.brushSize.value)*state.ppm/2;ctx.beginPath();ctx.arc(state.cursor.x,state.cursor.y,r,0,Math.PI*2);ctx.strokeStyle=state.tool==='brush'?'#0c9c75':'#cc6671';ctx.lineWidth=Math.max(1,2*state.w/canvas.clientWidth);ctx.setLineDash([5,4]);ctx.stroke();ctx.setLineDash([]);}
    els.canvasWrap.classList.add('has-image');els.canvasWrap.classList.remove('empty-state');
  }
  function drawBrushSegment(a,b,mode){const r=Number(els.brushSize.value)*state.ppm/2;drawCapsule(state.mask,state.w,state.h,a.x,a.y,b.x,b.y,r);if(mode==='eraser'){
      // Clear the same capsule region after the additive helper has filled it.
      const minX=Math.max(0,Math.floor(Math.min(a.x,b.x)-r)),maxX=Math.min(state.w-1,Math.ceil(Math.max(a.x,b.x)+r)),minY=Math.max(0,Math.floor(Math.min(a.y,b.y)-r)),maxY=Math.min(state.h-1,Math.ceil(Math.max(a.y,b.y)+r));const vx=b.x-a.x,vy=b.y-a.y,len2=vx*vx+vy*vy,r2=r*r;
      for(let y=minY;y<=maxY;y++)for(let x=minX;x<=maxX;x++){let t=len2?((x-a.x)*vx+(y-a.y)*vy)/len2:0;t=clamp(t,0,1);const dx=x-(a.x+t*vx),dy=y-(a.y+t*vy);if(dx*dx+dy*dy<=r2)state.mask[y*state.w+x]=0;}
    }}
  function eventPoint(e){const r=els.canvas.getBoundingClientRect();return {x:(e.clientX-r.left)*state.w/r.width,y:(e.clientY-r.top)*state.h/r.height};}
  function saveHistory(){state.history.push(state.mask.slice());if(state.history.length>12)state.history.shift();els.undoBtn.disabled=false;}
  function pointerDown(e){if(!state.mask||e.button!==0)return;e.preventDefault();els.canvas.setPointerCapture(e.pointerId);saveHistory();state.painting=true;state.lastPoint=eventPoint(e);drawBrushSegment(state.lastPoint,state.lastPoint,state.tool);render();}
  function pointerMove(e){if(!state.mask)return;const p=eventPoint(e);state.cursor=p;if(state.painting){drawBrushSegment(state.lastPoint,p,state.tool);state.lastPoint=p;scheduleRender();}else scheduleRender();}
  function pointerUp(){if(!state.painting)return;state.painting=false;state.lastPoint=null;render();refreshMetrics();setStatus('수정됨 · 검사 지표를 확인하세요.');}
  function undo(){if(!state.history.length)return;state.mask=state.history.pop();render();refreshMetrics();els.undoBtn.disabled=!state.history.length;toast('한 단계 되돌렸습니다.');}
  function resetEdits(){if(!state.autoMask)return;state.mask=state.autoMask.slice();state.history=[];render();refreshMetrics();els.undoBtn.disabled=true;setStatus('자동 파이프라인 결과로 되돌렸습니다.');}
  function setTool(tool){state.tool=tool;els.brushTool.classList.toggle('active',tool==='brush');els.eraserTool.classList.toggle('active',tool==='eraser');render();}

  // mm-space helpers for the keyring stage. Mask space is Y DOWN, which
  // matches keyring.js's convention; theta is therefore the mirror image of
  // illupdf's (Y-up) value and |theta| is the invariant that matters.
  function bboxOfLoops(loops){
    let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
    for(const l of loops)for(const q of l){
      if(q[0]<minX)minX=q[0];if(q[0]>maxX)maxX=q[0];
      if(q[1]<minY)minY=q[1];if(q[1]>maxY)maxY=q[1];
    }
    return [minX,minY,maxX,maxY];
  }
  function keyringOffsetKeep(loops,delta){
    return Keyring.keepLargest(Keyring.offsetPaths(loops,delta));
  }
  function computeKeyring(mask,w,h,ppm){
    if(typeof Keyring==='undefined')return null;
    const loops=boundaryLoops(mask,w,h);
    if(!loops.length)return null;
    const mm=[];
    for(const l of loops){
      if(l.length<3)continue;
      const p=[];for(const q of l)p.push([q[0]/ppm,q[1]/ppm]);
      mm.push(p);
    }
    // illupdf drops pieces smaller than 2 mm² before the outline is built.
    const paths=mm.filter((l)=>Math.abs(Keyring.signedArea(l))>=Keyring.PREP_MIN_AREA_MM2);
    if(!paths.length)return null;
    const base=paths.length>1?Keyring.buildBaseOutline(paths):paths[0];
    const r=Keyring.PREP_OPEN_CLOSE_MM;
    const openPaths=keyringOffsetKeep([base],-r);
    if(openPaths.length){const closed=keyringOffsetKeep(openPaths,r);if(closed.length){base.length=0;base.push(...closed[0]);}}
    const closePaths=keyringOffsetKeep([base],r);
    if(closePaths.length){const shrink=keyringOffsetKeep(closePaths,-r);if(shrink.length){base.length=0;base.push(...shrink[0]);}}
    const expanded=keyringOffsetKeep([base],Keyring.PREP_EXPAND_MM);
    if(!expanded.length)return null;
    const prepped=keyringOffsetKeep(expanded,-Keyring.PREP_SHRINK_MM);
    if(!prepped.length)return null;
    const bal=Keyring.balance(prepped[0]);
    // pipeline.py runs cleanup_tiny_protrusions(0.2 mm) on the FINAL cutline
    // whenever its long side is >= 20 mm — after the balance, so it also drops
    // the hair spikes the reinforcement leaves where a boss gap bridge meets
    // the flank. The hole is an inner path there and is left alone.
    let outerExact=bal.outerPath;
    const bbBal=bboxOfLoops([outerExact]);
    if(Math.max(bbBal[2]-bbBal[0],bbBal[3]-bbBal[1])>=Keyring.FINAL_CLEANUP_MIN_SIDE_MM){
      const cleanedOuter=Keyring.cleanupTinyProtrusions([outerExact],Keyring.FINAL_CLEANUP_OPENING_MM);
      if(cleanedOuter.length)outerExact=cleanedOuter[0];
    }
    const bb=bboxOfLoops([outerExact]);
    // Output geometry: the balance hands back a dense polyline (4124-6608
    // points over the corpus — the 0.0001 mm offset arc tolerance that keeps
    // the port inside 0.0003 mm of the reference). The cut path is simplified
    // with the house RDP tolerance instead: 98 points, worst deviation
    // 0.095 mm, area -1.6 mm² of 1734 on corpus image 07. The hole keeps its
    // exact 0.01 mm-sagitta 28-gon because 3 mm is a functional dimension.
    // The raster mask is built from THESE loops so mask and vector agree.
    const outerOut=(typeof CutVector!=='undefined')?CutVector.simplifyLoop(outerExact,CutVector.SIMPLIFY_TOL_MM):outerExact;
    return {
      outerOut,holeOut:bal.holePath,
      holeCenterMm:bal.holeCenter,thetaRad:bal.theta,iterations:bal.iterations,
      bridges:bal.bridges,outer:outerExact,holePath:bal.holePath,
      rawOuter:bal.outerPath,rawOuterAreaMm2:Math.abs(Keyring.signedArea(bal.outerPath)),
      finalCleanupApplied:outerExact!==bal.outerPath,finalCleanupOpeningMm:Keyring.FINAL_CLEANUP_OPENING_MM,
      outerSizeMm:[bb[2]-bb[0],bb[3]-bb[1]],outerAreaMm2:Math.abs(Keyring.signedArea(outerExact)),
      holeRadiusMm:Keyring.HOLE_R_MM,bossRadiusMm:Keyring.BOSS_R_MM,
      converged:Math.abs(bal.theta)<=Keyring.THETA_TOL_RAD,
      // Below ~0.5 px of radius the raster cannot carry the hole at all (the
      // scanline span collapses), so the mask shows no hole while the exported
      // vector still has one. The PASS criterion keys off this instead of
      // demanding a hole the raster physically cannot represent.
      holeVisiblePx:Keyring.HOLE_R_MM*ppm>=0.5
    };
  }
  // Whole-pixel shift needed to keep the reinforced outer inside the canvas.
  // Zero for every real artwork measured so far; it only bites when the
  // clearance slide climbs a narrow spire toward the 15 mm global-peak floor.
  function canvasShiftForKeyring(kr,w,h,ppm){
    if(!kr)return [0,0];
    const bb=bboxOfLoops([kr.outerOut||kr.outer]);
    const dx=Math.ceil(Math.max(0,-bb[0]*ppm)),dy=Math.ceil(Math.max(0,-bb[1]*ppm));
    const ex=Math.ceil(Math.max(0,bb[2]*ppm-(w-1))),ey=Math.ceil(Math.max(0,bb[3]*ppm-(h-1)));
    if(!dx&&!dy&&!ex&&!ey)return [0,0];
    if(dx+ex>=w||dy+ey>=h)throw new Error('키링 헤드가 캔버스를 벗어납니다 — 상단 여유를 늘리거나 이미지를 줄이세요.');
    return [dx||-ex,dy||-ey];
  }
  function shiftMaskBy(mask,w,h,dx,dy){
    const out=new Uint8Array(mask.length);
    const y0=Math.max(0,-dy),y1=Math.min(h,h-dy),x0=Math.max(0,-dx),x1=Math.min(w,w-dx);
    for(let y=y0;y<y1;y++){const src=y*w,dst=(y+dy)*w+dx;out.set(mask.subarray(src+x0,src+x1),dst+x0);}
    return out;
  }
  function shiftCanvasBy(canvas,w,h,dx,dy){
    const c=document.createElement('canvas');c.width=w;c.height=h;c.getContext('2d').drawImage(canvas,dx,dy);return c;
  }
  function shiftKeyringInfo(kr,dxMm,dyMm){
    for(const l of [kr.outer,kr.holePath,kr.outerOut,kr.holeOut])for(const p of l){p[0]+=dxMm;p[1]+=dyMm;}
    kr.holeCenterMm=[kr.holeCenterMm[0]+dxMm,kr.holeCenterMm[1]+dyMm];
  }
  // Distance from the hole centre to the reinforced outer, minus the hole
  // radius: the material ring that actually holds the keyring. Measured over
  // the 62-image corpus it is 2.49 mm on every single image (boss r3.5 + net
  // +2 mm prep, minus the neck side) — well above illupdf's 1 mm minimum
  // cuttable gap, so no extra guard is needed.
  function keyringHoleRingMm(kr){
    const c=kr.holeCenterMm,L=kr.outerOut||kr.outer;let best=Infinity;
    for(let i=0;i<L.length;i++){
      const a=L[i],b=L[(i+1)%L.length];
      const vx=b[0]-a[0],vy=b[1]-a[1],l2=vx*vx+vy*vy;
      const t=l2?Math.max(0,Math.min(1,((c[0]-a[0])*vx+(c[1]-a[1])*vy)/l2)):0;
      const d=Math.hypot(c[0]-(a[0]+t*vx),c[1]-(a[1]+t*vy));
      if(d<best)best=d;
    }
    return Number.isFinite(best)?best-kr.holeRadiusMm:null;
  }
  function keyringLoopToPx(loop,ppm){const out=[];for(const p of loop)out.push([p[0]*ppm,p[1]*ppm]);return out;}
  // Test hook (tests/keyring-raster.test.js): the mm/pixel geometry helpers
  // live inside the app closure, so they are exposed the same way settingsKey
  // already is instead of being duplicated in the test.
  try{window.__outlineDebug=Object.assign(window.__outlineDebug||{},{rasterizeKeyring,untieRowVertices,enclosedRegionCount,canvasShiftForKeyring,shiftMaskBy,keyringHoleRingMm,keyringLoopToPx,computeKeyring});}catch(_){ }
  // Scanline nonzero-winding fill of the mm loops (outer + hole) at pixel
  // centres, so the raster mask matches the exported vector exactly.
  // A vertex whose y lands exactly on a sampled row (y+0.5) is counted by one
  // of its two edges and not the other, which leaves an unmatched crossing and
  // breaks the winding sweep. Clipper emits y on a 0.001 mm grid and rows sit
  // on a 1/ppm grid, so exact ties do happen (row 278 of a plain 20x40
  // rectangle: vertices at 278.2/278.5/278.68/278.8 px). Nudging tied
  // vertices by 1e-6 px removes the degeneracy; the shift is ~1e-7 mm, eleven
  // orders below the 0.01 mm cut tolerance, so the geometry is unchanged.
  function untieRowVertices(loop,ppm){
    const out=[];let moved=0;
    for(let i=0;i<loop.length;i++){
      const y=loop[i][1]*ppm;
      if(Math.abs(y-Math.round(y-0.5)-0.5)<1e-9){out.push([loop[i][0],loop[i][1]+1e-6/ppm]);moved++;}
      else out.push([loop[i][0],loop[i][1]]);
    }
    return {loop:out,moved};
  }
  function rasterizeKeyring(base,w,h,kr,ppm){
    // Nonzero-winding fill of [outer, hole] at pixel centres with the outer
    // forced screen-CW (+) and the hole screen-CCW (-), which is exactly the
    // pftNonZero semantics the vector exports use. Even-odd is NOT acceptable
    // here: the reinforced outer can carry a thin self-overlap (a gap bridge
    // meeting the boss, 07.png of the 62-image corpus) and even-odd XORs the
    // overlap into lens-shaped 0.02-0.68 mm islands that read as extra
    // components and an extra hole.
    const untiedOuter=untieRowVertices(kr.outer,ppm),untiedHole=untieRowVertices(kr.holePath,ppm);
    const orient=(loop,sign)=>Keyring.signedArea(loop)*sign<0?loop.slice().reverse():loop;
    const loops=[orient(untiedOuter.loop,1),orient(untiedHole.loop,-1)];
    const edges=[];
    for(const loop of loops){
      const n=loop.length;
      for(let i=0;i<n;i++){
        const a=loop[i],b=loop[(i+1)%n];
        const y0=a[1]*ppm,y1=b[1]*ppm;
        if(y0===y1)continue;
        // The crossing interpolation anchors xLo at yMin, so xLo must be
        // the x of the LOWER endpoint. For a downward edge that is b,
        // not a: anchoring x0 there mirrored every downward edge's
        // crossings, and the mask's left flank ramped the wrong way in
        // ~1 mm teeth against its own exact vector (measured: up to
        // 1.8 mm off, 57 px, on 07.png of the corpus).
        const up=y1>y0;
        edges.push({yMin:up?y0:y1,yMax:up?y1:y0,xLo:up?a[0]*ppm:b[0]*ppm,xHi:up?b[0]*ppm:a[0]*ppm,dir:up?1:-1});
      }
    }
    if(!edges.length)return base;
    edges.sort((p,q)=>p.yMin-q.yMin||p.yMax-q.yMax);
    // The mask is REBUILT from the vector, not unioned with the raster base:
    // the +5/-3 prep moves the outline by up to 2 mm, and keeping base pixels
    // outside the vector would leave body material with no cut line around it.
    const out=new Uint8Array(base.length);
    const active=[];let ei=0;const xs=[];
    // Explicit min/max: after the sort edges[edges.length-1] carries the
    // largest yMin, NOT the largest yMax, so deriving yEnd from it silently
    // truncates the sweep (a synthetic 20x20 mm square lost its bottom
    // 8.5 mm; dense real outlines only ever lost <1 px, which is why the
    // corpus numbers looked right).
    let eMin=Infinity,eMax=-Infinity;
    for(const e of edges){if(e.yMin<eMin)eMin=e.yMin;if(e.yMax>eMax)eMax=e.yMax;}
    const yStart=Math.max(0,Math.floor(eMin-0.5)),yEnd=Math.min(h-1,Math.ceil(eMax+0.5));
    for(let y=yStart;y<=yEnd;y++){
      const yc=y+0.5;
      while(ei<edges.length&&edges[ei].yMin<yc){active.push(edges[ei]);ei++;}
      for(let i=active.length-1;i>=0;i--)if(active[i].yMax<=yc)active.splice(i,1);
      if(!active.length)continue;
      xs.length=0;
      for(const e of active)xs.push([e.xLo+(e.xHi-e.xLo)*((yc-e.yMin)/(e.yMax-e.yMin)),e.dir]);
      xs.sort((a,b)=>a[0]-b[0]);
      // Crossings closer than 1e-6 px are one vertex seen from both its edges.
      const buckets=[];
      for(const c of xs){
        const last=buckets[buckets.length-1];
        if(last&&Math.abs(last[0]-c[0])<1e-6)last[1]+=c[1];
        else buckets.push([c[0],c[1]]);
      }
      // The span STARTS at the crossing that takes the winding off zero.
      let wind=0;
      for(let i=0;i<buckets.length;i++){
        const prev=wind;
        wind+=buckets[i][1];
        if(prev===0&&wind!==0&&i+1<buckets.length){
          const xa=Math.max(0,Math.ceil(buckets[i][0]-0.5)),xb=Math.min(w-1,Math.floor(buckets[i+1][0]-0.5));
          for(let px=xa;px<=xb;px++)out[y*w+px]=1;
        }
      }
      if(wind!==0)throw new Error('키링 외곽 래스터화 실패(winding 불일치)');
    }
    out.__untied=untiedOuter.moved+untiedHole.moved;
    return out;
  }
  function boundaryLoops(mask,w,h){
    const edgeStarts=[],edgeEnds=[],edgeDirs=[],starts=new Map();
    const add=(sx,sy,ex,ey,dir)=>{const a=sy*(w+1)+sx,b=ey*(w+1)+ex,id=edgeStarts.length;edgeStarts.push(a);edgeEnds.push(b);edgeDirs.push(dir);let ar=starts.get(a);if(!ar){ar=[];starts.set(a,ar);}ar.push(id);};
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){const p=y*w+x;if(!mask[p])continue;
      if(y===0||!mask[p-w])add(x,y,x+1,y,0);
      if(x===w-1||!mask[p+1])add(x+1,y,x+1,y+1,1);
      if(y===h-1||!mask[p+w])add(x+1,y+1,x,y+1,2);
      if(x===0||!mask[p-1])add(x,y+1,x,y,3);
    }
    const used=new Uint8Array(edgeStarts.length),loops=[];const priority=[1,0,3,2];
    for(let start=0;start<edgeStarts.length;start++){if(used[start])continue;let id=start,ring=[],guard=0;const startV=edgeStarts[start];
      while(!used[id]&&guard++<edgeStarts.length+10){used[id]=1;const v=edgeStarts[id];ring.push([v%(w+1),Math.floor(v/(w+1))]);const end=edgeEnds[id];if(end===startV)break;const opts=starts.get(end)||[];let next=-1;for(const want of priority){next=opts.find(q=>!used[q]&&edgeDirs[q]===((edgeDirs[id]+want)%4));if(next!==undefined)break;next=-1;}if(next<0)break;id=next;}
      if(ring.length>=4){const simplified=[];for(let i=0;i<ring.length;i++){const prev=ring[(i+ring.length-1)%ring.length],cur=ring[i],nxt=ring[(i+1)%ring.length];const dx1=Math.sign(cur[0]-prev[0]),dy1=Math.sign(cur[1]-prev[1]),dx2=Math.sign(nxt[0]-cur[0]),dy2=Math.sign(nxt[1]-cur[1]);if(dx1!==dx2||dy1!==dy2)simplified.push(cur);}if(simplified.length>=3)loops.push(simplified);}
    }
    return loops;
  }
  // Offset the cleaned alpha geometry in sub-pixel vector coordinates. This
  // gives a true 0.3 mm erosion rather than rounding the choke to whole pixels,
  // and the follow-up 0.15 mm opening (shrink then regrow) deletes hairline
  // spikes from the plate. All rings offset together, so holes grow correctly.
  function makeWhitePaths(mask,w,h,ppm,chokeMm,openMm=0){
    if(typeof ClipperLib==='undefined')throw new Error('벡터 오프셋 라이브러리를 불러오지 못했습니다.');
    const loops=boundaryLoops(mask,w,h),scale=1000;if(!loops.length)return [];
    const subject=loops.map(r=>r.map(([x,y])=>({X:Math.round(x*scale),Y:Math.round(y*scale)})));
    const run=(paths,delta)=>{
      const offset=new ClipperLib.ClipperOffset(2,25),out=new ClipperLib.Paths();
      offset.AddPaths(paths,ClipperLib.JoinType.jtRound,ClipperLib.EndType.etClosedPolygon);
      offset.Execute(out,delta);
      return out.filter(r=>r.length>=3);
    };
    // Erode the silhouette under the cut edge first...
    let result=run(subject,-chokeMm*ppm*scale);
    // ...then open it: shrink and regrow by the opening radius so thin spikes and
    // hairline fingers narrower than twice the radius drop out of the plate,
    // while the bulk of the shape returns to the eroded outline.
    if(openMm>0&&result.length){
      const shrunk=run(result,-openMm*ppm*scale);
      if(shrunk.length)result=run(shrunk,+openMm*ppm*scale);
    }
    return result.map(r=>r.map(p=>[p.X/scale,p.Y/scale]));
  }
  function pathsArea(paths){let area=0;for(const ring of paths){for(let i=0;i<ring.length;i++){const a=ring[i],b=ring[(i+1)%ring.length];area+=(a[0]*b[1]-b[0]*a[1])/2;}}return Math.abs(area);}
  function appendCanvasPaths(ctx,paths){for(const r of paths){if(!r.length)continue;ctx.moveTo(r[0][0],r[0][1]);for(let i=1;i<r.length;i++){const p=r[i];if(p[0]==='C')ctx.bezierCurveTo(p[1],p[2],p[3],p[4],p[5],p[6]);else ctx.lineTo(p[0],p[1]);}ctx.closePath();}}
  function pathsToSvg(paths){const n=x=>String(Math.round(x*1000)/1000);return paths.filter(r=>r.length>=3).map(r=>`M ${n(r[0][0])} ${n(r[0][1])} `+r.slice(1).map(p=>p[0]==='C'?`C ${n(p[1])} ${n(p[2])} ${n(p[3])} ${n(p[4])} ${n(p[5])} ${n(p[6])}`:`L ${n(p[0])} ${n(p[1])}`).join(' ')+' Z').join(' ');}
  function updateWhiteInfo(){
    if(!els.whiteInfo)return;
    if(!state.mask){els.whiteInfo.textContent='';return;}
    els.whiteInfo.textContent=state.whitePaths.length?`화이트 면적 ${state.whiteAreaMm2.toFixed(2)} mm² · 작은 섬 ${state.metrics.componentsRemoved}개 제거.`:'화이트 영역이 없습니다. 작은 조각 제거 기준과 입력 이미지를 확인하세요.';
  }
  function resetKeyringInfo(label='처리 후 계산'){
    els.keyringInfo.textContent=label;els.keyringMeta.textContent='구멍·보스 위치는 처리 후 표시';
  }
  function updateKeyringInfo(){
    const kr=state.keyringInfo;
    if(!kr){els.keyringInfo.textContent='미장착';els.keyringMeta.textContent='키링 헤드 계산 실패 — 실루엣 형상을 확인하세요.';return;}
    els.keyringInfo.textContent=`구멍 (${kr.holeCenterMm[0].toFixed(2)}, ${kr.holeCenterMm[1].toFixed(2)}) mm · 회전 ${(kr.thetaRad*180/Math.PI).toFixed(3)}° · 반복 ${kr.iterations}회${kr.converged?'':'(미수렴)'}${kr.bridges?` · 브리지 ${kr.bridges}개`:''}`;
    const ring=keyringHoleRingMm(kr);
    els.keyringMeta.textContent=`외곽 ${kr.outerSizeMm[0].toFixed(1)} × ${kr.outerSizeMm[1].toFixed(1)} mm · 면적 ${kr.outerAreaMm2.toFixed(1)} mm² · 구멍 r${kr.holeRadiusMm} mm(주변 재료 ${ring==null?'—':ring.toFixed(2)+' mm'}) · 보스 r${kr.bossRadiusMm} mm · 목 폭 ${settings().webWidth} mm · 상단 여유 ${KEYRING_HEAD_ROOM_MM} mm`;
  }
  function markPipelineDirty(){
    if(!state.mask)return;state.dirty=true;resetKeyringInfo('다시 실행 필요');[els.pdfBtn,els.svgBtn,els.pngBtn,els.jsonBtn].forEach(x=>x.disabled=true);
    setStatus('파이프라인 설정이 변경되었습니다. 다시 실행한 뒤 내보내세요.','error');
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
  // White ink tint. 100% is a full opaque plate; lower values lay down a
  // translucent white, which the /Separation component carries directly.
  // The work list (batchStore records) owns one white density per item: the
  // record's whiteTint field. The edit-toolbar slider edits the active item's
  // value; items without a record yet (and single mode) use tintDefault.
  function activeRecord(){
    return batchFiles.length>1&&batchStore.active>=0?batchStore.ref(batchStore.active):null;
  }
  function activeTintPercent(){
    const r=activeRecord();
    return r&&Number.isFinite(r.whiteTint)?Math.max(0,Math.min(100,r.whiteTint)):tintDefault;
  }
  function syncTintSlider(){
    if(els.editWhiteTint)els.editWhiteTint.value=String(activeTintPercent());
    updateWhiteTintLabel();
    updateTintScope();
  }
  // The slider lives in the edit UI and always edits exactly one work object:
  // the active batch record, or the single-job default when there is no list.
  function updateTintScope(){
    if(!els.editTintLabel)return;
    const many=batchFiles.length>1;
    els.editTintLabel.textContent=many&&batchStore.active>=0
      ?`화이트 농도 · 항목 ${batchStore.active+1}/${batchFiles.length}`:'화이트 농도';
  }
  function updateWhiteTintLabel(){
    const v=activeTintPercent();
    if(els.editWhiteTintText)els.editWhiteTintText.textContent=v.toFixed(0)+'%';
    if(els.editWhiteTint)els.editWhiteTint.setAttribute('aria-valuetext',v.toFixed(0)+' 퍼센트');
  }
  function filenameStem(value){
    const name=String(value||'').trim().replace(/\.(?:pdf|svg|png|json)$/i,'').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/[. ]+$/g,'').trim();
    return Array.from(name||'outline-studio').slice(0,120).join('');
  }
  function download(name,blob){const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1200);}
  // Keep the padded editing workspace intact, but trim saved artwork to the
  // final cutline bounds (plus one raster pixel so the 0.2mm stroke is not clipped).
  function exportCrop(){return cropBoxFor(state.mask,state.w,state.h);}
  function cropCanvas(source,b){const c=document.createElement('canvas');c.width=b.width;c.height=b.height;c.getContext('2d').drawImage(source,b.left,b.top,b.width,b.height,0,0,b.width,b.height);return c;}
  function shiftPaths(paths,b){return CutVector.shiftLoops(paths,-b.left,-b.top);}
  // Vector cut contour when the mask is untouched by the brush; painting always
  // falls back to tracing the edited mask so edits export exactly as drawn.
  // Fallback cut geometry for a mask the user has edited: the exact keyring
  // vector no longer describes it, so the boundary is re-traced from pixels.
  // A raw trace is a staircase — one axis-aligned segment per pixel edge.
  // Measured on one artwork after a single brush dot placed INSIDE the
  // silhouette (so the shape itself did not move): 113 smooth points became
  // 4034 points, 100% axis-aligned, 87% of them 1 px long, and the perimeter
  // inflated 207.8 → 297.4 mm. A cutter faithfully reproduces that zigzag, so
  // the trace goes through the same RDP tolerance the vector chain uses, with
  // a 1.5 px floor so pixel quantisation dies at low resolutions too (0.1 mm
  // at the corpus's ~32 px/mm, 0.5 mm at a coarse 3 px/mm web image).
  function tracedCutLoops(mask,w,h,ppm){const tolPx=Math.max(CutVector.SIMPLIFY_TOL_MM*(ppm||state.ppm||1),1.5);return boundaryLoops(mask,w,h).map(lp=>CutVector.simplifyLoop(lp,tolPx));}
  function cutLoopsOrTrace(mask,w,h){if(state.cutLoops&&state.history.length===0&&mask===state.mask&&w===state.w&&h===state.h&&!location.search.includes('vec=0'))return state.cutLoops;
    return tracedCutLoops(mask,w,h,state.ppm);}
  // Vectorize only the pixels a raster morphology ADDED (closing gap fills and
  // junction-blend slivers) so the vector chain matches the shipped mask
  // behaviour exactly, including its pixel-centred fill threshold.
  function rasterPatchLoopsMm(big,small,w,h,ppm){const diff=new Uint8Array(w*h);for(let i=0;i<diff.length;i++)diff[i]=big[i]&&!small[i]?1:0;
    return boundaryLoops(diff,w,h).map(lp=>CutVector.simplifyLoop(lp.map(p=>[p[0]/ppm,p[1]/ppm]),CutVector.SIMPLIFY_TOL_MM));}
  function exportSvg(){
    if(!state.mask||state.dirty)return;setStatus('SVG 벡터 경로 생성 중…','busy');setTimeout(()=>{try{
      const names=spotNames(),box=exportCrop(),cut=pathsToSvg(shiftPaths(cutLoopsOrTrace(state.mask,state.w,state.h),box)),white=pathsToSvg(shiftPaths(state.whitePaths,box));
      const width=box.width/state.ppm,height=box.height/state.ppm,art=cropCanvas(state.artCanvas,box),artUrl=art.toDataURL('image/png');
      const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${width.toFixed(4)}mm" height="${height.toFixed(4)}mm" viewBox="0 0 ${box.width} ${box.height}"><metadata>SVG spot names are labels only. Use the PDF for real Separation color spaces. Illustrator: open SVG then Object &gt; Release to Layers (Build) to split Artwork/White/Cutline groups into layers. PDF OCG layers show in Acrobat, not as Illustrator layers.</metadata><g id="Artwork"><image x="0" y="0" width="${box.width}" height="${box.height}" href="${artUrl}"/></g><g id="White" data-spot-name="${escapeHtml(names.white)}"><path d="${white}" fill="#ffffff" fill-rule="evenodd"/></g><g id="Cutline" data-spot-name="${escapeHtml(names.cut)}"><path d="${cut}" fill="none" stroke="#f21a9b" stroke-width="${(0.2*state.ppm).toFixed(3)}" stroke-linejoin="round" stroke-linecap="round"/></g></svg>`;
      download(filenameStem(els.outputName.value)+'.svg',new Blob([svg],{type:'image/svg+xml'}));setStatus('SVG 다운로드 완료 · Illustrator에서 Release to Layers로 3레이어 분리하세요.');
    }catch(e){console.error(e);setStatus('SVG 생성 실패: '+e.message,'error');toast(e.message);}},30);
  }
  async function exportPdf(){
    if(!state.mask||state.dirty)return;
    try{
      const names=spotNames(),fileName=filenameStem(els.outputName.value)+'.pdf';if(!state.whitePaths.length)throw new Error('화이트 영역이 없습니다. 작은 조각 제거 기준을 확인해 주세요.');
      const box=exportCrop(),cutPaths=shiftPaths(cutLoopsOrTrace(state.mask,state.w,state.h),box),whitePaths=shiftPaths(state.whitePaths,box);if(!cutPaths.length)throw new Error('칼선이 비어 있습니다.');
      const artwork=cropCanvas(state.artCanvas,box);
      setStatus('화이트·칼선 스팟 PDF 생성 중…','busy');els.pdfBtn.disabled=true;await sleep();
      const blob=await OutlinePDF.create({artwork,width:box.width,height:box.height,pixelsPerMm:state.ppm,whitePaths,cutPaths,whiteName:names.white,cutName:names.cut,whiteTint:activeTintPercent()});
      download(fileName,blob);setStatus('PDF 다운로드 완료 · RIP에서 스팟과 인쇄 순서를 확인하세요.');
    }catch(e){console.error(e);setStatus('PDF 생성 실패: '+e.message,'error');toast(e.message);}
    finally{els.pdfBtn.disabled=!state.mask||state.dirty;}
  }
  function exportPng(){if(!state.mask||state.dirty)return;const box=exportCrop(),c=document.createElement('canvas');c.width=box.width;c.height=box.height;const ctx=c.getContext('2d');ctx.beginPath();appendCanvasPaths(ctx,shiftPaths(state.whitePaths,box));ctx.fillStyle='#fff';ctx.fill('evenodd');ctx.drawImage(state.artCanvas,box.left,box.top,box.width,box.height,0,0,box.width,box.height);const loops=shiftPaths(cutLoopsOrTrace(state.mask,state.w,state.h),box);ctx.beginPath();appendCanvasPaths(ctx,loops);ctx.strokeStyle='#f21a9b';ctx.lineWidth=Math.max(2,.2*state.ppm);ctx.lineJoin='round';ctx.stroke();c.toBlob(b=>{if(b)download(filenameStem(els.outputName.value)+'.png',b);else toast('PNG 생성에 실패했습니다.');},'image/png');}
  function exportJson(){if(!state.mask||state.dirty)return;const current=maskStats();const {white,cut}=rawSpotNames();const report={...state.metrics,keyringInfo:state.keyringInfo?{holeCenterMm:state.keyringInfo.holeCenterMm,thetaRad:state.keyringInfo.thetaRad,iterations:state.keyringInfo.iterations,bridges:state.keyringInfo.bridges,outerSizeMm:state.keyringInfo.outerSizeMm,outerAreaMm2:state.keyringInfo.outerAreaMm2,converged:state.keyringInfo.converged}:null,source:state.sourceName,actualCutSizeMm:[current.width/state.ppm,current.height/state.ppm],connectedComponents:current.components,internalHoles:current.holes,manualEdits:state.history.length>0,whiteSpotName:white,cutSpotName:cut,clientOnly:true};download(filenameStem(els.outputName.value)+'.json',new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));}
  function cropBoxFor(mask,w,h){let minX=w,minY=h,maxX=-1,maxY=-1;for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(mask[y*w+x]){if(x<minX)minX=x;if(x>maxX)maxX=x;if(y<minY)minY=y;if(y>maxY)maxY=y;}if(maxX<minX)throw new Error('칼선 경계가 비어 있습니다.');const left=Math.max(0,minX-1),top=Math.max(0,minY-1),right=Math.min(w,maxX+2),bottom=Math.min(h,maxY+2);return {left,top,width:right-left,height:bottom-top};}
  async function canvasFromBlob(blob,w,h){const bmp=await createImageBitmap(blob);const c=document.createElement('canvas');c.width=w;c.height=h;c.getContext('2d').drawImage(bmp,0,0);bmp.close();return c;}
  // Re-derive the white plate from the painted alpha matte and intersect it with
  // the plate imported from the source, so the white can never overhang the
  // visible artwork. Opaque pages (no matte) keep the imported plate as-is.
  function refineWhiteToAlpha(item){
    const canvas=item.artwork;
    if(!canvas||!item.whitePaths||!item.whitePaths.length)return null;
    const w=canvas.width,h=canvas.height;
    const data=canvas.getContext('2d').getImageData(0,0,w,h).data;
    let ones=0;const mask=new Uint8Array(w*h);
    for(let i=0,p=3;i<mask.length;i++,p+=4)if(data[p]>8){mask[i]=1;ones++;}
    if(ones>=w*h*0.985)return null;
    const matteWhite=makeWhitePaths(mask,w,h,item.pixelsPerMm,WHITE_CHOKE_MM,WHITE_OPEN_MM);
    if(!matteWhite.length)return null;
    const both=window.OutlinePdfImport.chokeWhitePaths(matteWhite,item.pixelsPerMm,item.whitePaths,0,0);
    return both.length?both:null;
  }
  // PDFs imported through "완성된 PDF 추가" skip the PNG pipeline entirely:
  // they already carry artwork + white + cut paths.
  async function importFinishedPdfs(files){
    if(!files||!files.length)return;
    for(const file of files){
      if(!/\.pdf$/i.test(file.name)&&file.type!=='application/pdf'){toast(`${file.name}: PDF가 아닙니다.`);continue;}
      setStatus(`${file.name} 읽는 중…`,'busy');
      try{
        const buffer=await file.arrayBuffer();
        const item=await window.OutlinePdfImport.toNestingItem(buffer,{name:filenameStem(file.name),pixelsPerMm:'native'});
        // Drop the full-res canvas as soon as the compressed plates exist: a
        // 1440 dpi piece owns ~180 MB of canvas and a sheet job stacks one per
        // design. The thumbnail keeps the preview and the manual editor fed.
        setStatus(`${file.name} 플레이트 인코딩 중…`,'busy');
        // The visible image is the painted matte, and source plates can sit a
        // touch proud of it; keep the white inside what actually prints.
        const refined=refineWhiteToAlpha(item);
        if(refined)item.whitePaths=refined;
        item.pixels=await OutlinePDF.encodeArtwork(item.artwork,item.width,item.height);
        item.thumb=thumbnailDataUrl(item.artwork,320);
        item.artwork=null;
        pdfNestingItems.push({...item,fileName:file.name,importedAt:Date.now()});
        setStatus(`${file.name} 추가됨 · ${item.widthMm.toFixed(1)} × ${item.heightMm.toFixed(1)} mm · ${Math.round(item.pixelsPerMm*25.4)} dpi`);
      }catch(e){
        console.error(e);
        pdfNestingItems.push({name:filenameStem(file.name),error:e.message,fileName:file.name});
        setStatus(`${file.name} 실패: ${e.message}`,'error');
      }
    }
    renderPdfImportList();
  }
  function renderPdfImportList(){
    const list=$('pdfImportList'),count=$('pdfImportCount');
    if(!list)return;
    const ok=pdfNestingItems.filter(i=>!i.error),bad=pdfNestingItems.filter(i=>i.error);
    if(count)count.textContent=`${ok.length}개${bad.length?` · 실패 ${bad.length}`:''}`;
    list.innerHTML=pdfNestingItems.map((it)=>it.error
      ?`<li class="err"><b>${escapeHtml(it.fileName||it.name)}</b><span>${escapeHtml(it.error)}</span></li>`
      :`<li><b>${escapeHtml(it.name)}</b><span>${it.widthMm.toFixed(1)} × ${it.heightMm.toFixed(1)} mm</span></li>`).join('');
  }
  // ---------------------------------------------------------------- sheet items
  // A nesting job collects every printable piece: imported finished PDFs and
  // the stored batch results (or the single live result when there is no list).
  async function collectNestingItems(){
    const items=[];
    for(const pdf of pdfNestingItems){
      if(pdf.error||!(pdf.artwork||pdf.pixels))continue;
      items.push(pdf);
    }
    if(batchFiles.length>1){
      // Guarded like every other "save the active slot": collecting during the
      // restore window would otherwise stamp the last processed design into the
      // slot being restored, and the sheets would nest a duplicate.
      if(stateBelongsToActive())await saveBatchInto(batchStore.active);
      for(let i=0;i<batchFiles.length;i++){
        const r=batchStore.get(i);if(!r||!r.maskRle)continue;
        const mask=unpackMask(r.maskRle,r.pixels),box=cropBoxFor(mask,r.w,r.h);
        const full=await canvasFromBlob(r.artBlob,r.w,r.h);
        const artwork=cropCanvas(full,box);
        const cutPaths=shiftPaths(r.cutLoops&&!(r.history&&r.history.length)?r.cutLoops:tracedCutLoops(mask,r.w,r.h,r.ppm),box),whitePaths=shiftPaths(r.whitePaths,box);
        if(!cutPaths.length||!whitePaths.length)continue;
        // Compress once, then release the canvas: batch rows otherwise keep one
        // full-res canvas per design alive for the whole session.
        const thumb=thumbnailDataUrl(artwork,320);
        const pixels=await OutlinePDF.encodeArtwork(artwork,box.width,box.height);
        items.push({name:r.outputName||filenameStem(r.name||`item-${i+1}`),artwork:null,pixels,thumb,width:box.width,height:box.height,pixelsPerMm:r.ppm,whitePaths,cutPaths,widthMm:box.width/r.ppm,heightMm:box.height/r.ppm,whiteTint:Number.isFinite(r.whiteTint)?r.whiteTint:tintDefault});
      }
    }else if(state.mask&&!state.dirty){
      const box=exportCrop(),artwork=cropCanvas(state.artCanvas,box);
      items.push({name:filenameStem(els.outputName.value),artwork,width:box.width,height:box.height,pixelsPerMm:state.ppm,whitePaths:shiftPaths(state.whitePaths,box),cutPaths:shiftPaths(cutLoopsOrTrace(state.mask,state.w,state.h),box),widthMm:box.width/state.ppm,heightMm:box.height/state.ppm});
    }
    if(!items.length)throw new Error('네스팅할 대상이 없습니다. 배치를 처리하거나 완성된 PDF를 추가하세요.');
    return items;
  }
  function thumbnailDataUrl(canvas,maxW){
    if(!canvas||!canvas.width)return null;
    const w=Math.min(maxW||140,canvas.width),h=Math.max(1,Math.round(canvas.height*w/canvas.width));
    const c=document.createElement('canvas');c.width=w;c.height=h;
    const ctx=c.getContext('2d');ctx.imageSmoothingQuality='high';ctx.drawImage(canvas,0,0,w,h);
    try{return c.toDataURL('image/png');}catch(_){return null;}
  }
  // Search-strategy experiments: ordering, cross-sheet absorb and how wide the
  // beam search runs. Defaults reproduce the classic behaviour exactly.
  const PACK_PRECISION={fast:{beamWidth:2,candidateLimit:8},thorough:{beamWidth:6,candidateLimit:40}};
  function nestingOptions(){return {
    sheetWidthMm:Number($('sheetW')?.value)||400,
    sheetHeightMm:Number($('sheetH')?.value)||300,
    marginMm:1,
    clearanceMm:Number.isFinite(Number($('sheetGap')?.value))?Number($('sheetGap').value):0.25,
    // This site packs keyrings only: the 35 mm slit base is a standi part, so
    // base filling is off and the controls are out of the UI (site B keeps
    // them, and the merge brings them back for standi rows).
    fillBases:false,
    baseSizeMm:35,
    extraBases:0,
    rotPolicy:$('rotPolicy')?.value==='hole-up-flip'||$('rotPolicy')?.value==='long-side'?$('rotPolicy').value:'hole-up',
    order:['size-desc','size-asc','auto'].includes($('packOrder')?.value)?$('packOrder').value:'auto',
    // Sheet turn is opt-in here (see packJobForSize): turning the page never
    // turns the artwork, but it can make a print driver rotate the product.
    autoTurn:$('sheetAutoTurn')?.checked===true,
    absorbLastSheet:$('packAbsorb')?.checked===true,
    ...(PACK_PRECISION[$('packPrecision')?.value||'standard']||{}),
  };}
  function nestingSummary(result,total){
    const pct=(result.utilization*100).toFixed(1);
    const rows=(result.rows||[]).map(r=>`${r.count}개·끝 ${r.endXMm.toFixed(1)}`).join(' / ')||'-';
    return `행 ${result.rowCount}개 [${rows}] · 배치 ${result.placements.length}/${total} · 점유율 ${pct}% · 사용 높이 ${result.usedHeightMm.toFixed(1)} mm`;
  }
  // One line per sheet; a single sheet keeps the classic wording verbatim.
  function nestingStatusText(packed){
    const tail=packed.unplaced.length?` · 미배치 ${packed.unplaced.length}개: ${packed.unplaced.map(u=>u.name).join(', ')}`:'';
    if(packed.sheets.length<=1){
      const s=packed.sheets[0];
      return s?nestingSummary(s.result,s.subset.length)+tail:'배치할 수 있는 이미지가 없습니다.'+tail;
    }
    return `시트 ${packed.sheets.length}개 · `+packed.sheets.map((s,i)=>`${i+1}: ${nestingSummary(s.result,s.subset.length)}`).join(' / ')+tail;
  }
  // ---------------------------------------------------------------- sheet size
  // The operator picks the sheet; the press does not care which way round it is
  // fed. Candidates are measured, not guessed: the same job is packed into the
  // house default, the typed size and each of those turned 90 degrees, and the
  // table shows sheets, placed/total, product coverage, bases and time with a
  // recommendation and a one-click apply. Nothing switches by itself - applying
  // is a click, because a sheet size is a decision about paper stock.
  let lastCompare=null;
  function compareCandidates(base){
    const cands=[];
    const push=(w,h,tag,rotated,isDefault)=>{
      w=Math.round(w);h=Math.round(h);
      if(!(w>0&&h>0)||cands.some(c=>c.w===w&&c.h===h))return;
      cands.push({w,h,tag,rotated:!!rotated,isDefault:!!isDefault});
    };
    push(400,300,'기본',false,true);
    push(base.sheetWidthMm,base.sheetHeightMm,'입력');
    push(300,400,'기본 회전',true);
    push(base.sheetHeightMm,base.sheetWidthMm,'입력 회전',true);
    return cands;
  }
  // Ties break towards the sheet the press already knows: unturned first, house
  // default next. Pack time is last on purpose - it is measurement noise.
  const TURN_COV_MARGIN=0.01;
  function jobScore(packed,w,h){
    const placed=packed.sheets.reduce((a,sh)=>a+sh.result.placements.length,0);
    const area=packed.sheets.reduce((a,sh)=>a+sh.result.placements.reduce((x,pl)=>x+pl.widthMm*pl.heightMm,0),0);
    return {unplaced:packed.unplaced.length,sheets:packed.sheets.length,placed,cov:packed.sheets.length?area/(packed.sheets.length*w*h):0};
  }
  // Keyring turns are opt-in, standi turns are not. Turning the SHEET never
  // turns the artwork inside it - the hole-up policy holds either way - but it
  // does hand the press a page whose long edge runs the other way, and a driver
  // set to "fit to paper" rotates that page, shipping a keyring whose hole
  // points sideways. That is the irreversible mistake this site's rotation
  // policy exists to prevent, so the checkbox starts unchecked and the
  // comparison table stays the explicit way to try a turned sheet.
  function packJobForSize(items,opts){
    const plain=window.OutlineNesting.packSheets(items,opts);
    if(opts.autoTurn!==true)return {packed:plain,turned:false,w:opts.sheetWidthMm,h:opts.sheetHeightMm};
    const turned=window.OutlineNesting.packSheets(items,{...opts,sheetWidthMm:opts.sheetHeightMm,sheetHeightMm:opts.sheetWidthMm});
    const a=jobScore(plain,opts.sheetWidthMm,opts.sheetHeightMm);
    const b=jobScore(turned,opts.sheetHeightMm,opts.sheetWidthMm);
    // Lexicographic, like the comparison table: unplaced first, then sheets,
    // then coverage. Comparing sheet counts on its own lets a turn that places
    // NOTHING win, because an empty pack reports zero sheets - a 60x70 keyring
    // sheet turned to 70x60 fits no 65 mm blank at all and was chosen over the
    // typed frame that placed all six.
    const turnWins=b.unplaced<a.unplaced
      ||(b.unplaced===a.unplaced&&(b.sheets<a.sheets
        ||(b.sheets===a.sheets&&b.cov>=a.cov+TURN_COV_MARGIN)));
    return turnWins?{packed:turned,turned:true,w:opts.sheetHeightMm,h:opts.sheetWidthMm}
      :{packed:plain,turned:false,w:opts.sheetWidthMm,h:opts.sheetHeightMm};
  }
  function compareRank(r){return [r.unplaced>0?1:0,r.unplaced,r.sheets,-r.coverage,r.rotated?1:0,r.isDefault?0:1,r.ms];}
  async function compareSheetSizes(){
    const box=$('nestCompareBox'),btn=$('nestCompareBtn');
    try{
      setStatus('대지 후보 비교 계산 중…','busy');
      if(btn)btn.disabled=true;
      const items=await collectNestingItems();
      const base=nestingOptions();
      const rows=[];
      for(const c of compareCandidates(base)){
        const t0=performance.now();
        const packed=window.OutlineNesting.packSheets(items,{...base,autoTurn:false,sheetWidthMm:c.w,sheetHeightMm:c.h});
        const ms=performance.now()-t0;
        const placed=packed.sheets.reduce((a,sh)=>a+sh.result.placements.length,0);
        const bases=packed.sheets.reduce((a,sh)=>a+sh.result.bases.length,0);
        const itemArea=packed.sheets.reduce((a,sh)=>a+sh.result.placements.reduce((x,p)=>x+p.widthMm*p.heightMm,0),0);
        rows.push({...c,sheets:packed.sheets.length,placed,total:items.length,bases,ms,
          unplaced:packed.unplaced.length,
          coverage:packed.sheets.length?itemArea/(packed.sheets.length*c.w*c.h):0});
      }
      const best=[...rows].sort((a,b)=>{const ra=compareRank(a),rb=compareRank(b);
        for(let i=0;i<ra.length;i++){if(ra[i]!==rb[i])return ra[i]-rb[i];}})[0];
      lastCompare={rows,best,applied:null};
      paintCompareTable();
      const line=`대지 비교 완료 · 추천 ${best.w}×${best.h} mm · 시트 ${best.sheets}개`;
      setStatus(line);
      const nestLine=$('nestingStatus');
      if(nestLine)nestLine.textContent=line;
    }catch(e){
      console.error(e);
      lastCompare=null;
      if(box)box.hidden=true;
      toast(e.message||String(e));
    }finally{if(btn)btn.disabled=false;}
  }
  function paintCompareTable(){
    const box=$('nestCompareBox');if(!box||!lastCompare)return;
    const {rows,best,applied}=lastCompare;
    box.hidden=false;
    box.innerHTML='<table class="cmp-table"><thead><tr><th>대지 (mm)</th><th>시트</th><th>배치</th><th>커버리지</th><th>베이스</th><th>시간</th><th></th></tr></thead><tbody>'
      +rows.map(r=>{
        const isBest=best&&r.w===best.w&&r.h===best.h;
        return `<tr class="cmp-row${isBest?' cmp-row-best':''}">`
          +`<td>${r.w} × ${r.h}<span class="cmp-tag">${escapeHtml(r.tag)}</span>${isBest?'<span class="cmp-best">추천</span>':''}</td>`
          +`<td>${r.sheets}</td><td>${r.placed}/${r.total}${r.unplaced?` · 미배치 ${r.unplaced}`:''}</td>`
          +`<td>${(r.coverage*100).toFixed(1)}%</td><td>${r.bases}</td><td>${(r.ms/1000).toFixed(1)}s</td>`
          +`<td>${applied===`${r.w}x${r.h}`?'<span class="cmp-applied">적용됨</span>'
            :`<button type="button" class="ghost-button small cmp-apply" data-w="${r.w}" data-h="${r.h}">적용</button>`}</td></tr>`;
      }).join('')
      +'</tbody></table><p class="micro-note cmp-note">추천 = 미배치 0 → 시트 수 최소 → 상품 커버리지 최고(동률이면 회전 없는 기본 방향). 커버리지는 상품 면적/대지 면적입니다. 회전 대지를 적용하면 PDF 페이지 방향이 바뀝니다 — 키링 구멍은 시트 기준 위쪽이지만 인쇄 드라이버가 "용지에 맞춰 회전"이면 제품이 돌아갈 수 있으니 인쇄 설정을 확인하세요.</p>';
    box.querySelectorAll('.cmp-apply').forEach(b=>b.addEventListener('click',()=>applyCompareSize(Number(b.dataset.w),Number(b.dataset.h))));
  }
  function applyCompareSize(w,h){
    const W=$('sheetW'),H=$('sheetH');
    if(W)W.value=String(w);
    if(H)H.value=String(h);
    if(lastCompare)lastCompare.applied=`${w}x${h}`;
    paintCompareTable();
    previewNesting();
  }
  async function previewNesting(){
    const status=$('nestingStatus'),info=$('nestSummaryText');
    try{
      setStatus('네스팅 배치 계산 중…','busy');
      const items=await collectNestingItems();
      const job=packJobForSize(items,nestingOptions());
      const packed=job.packed;
      if(!packed.sheets.length)throw new Error('시트에 배치할 수 있는 이미지가 없습니다.');
      const baseGeometry=window.OutlineNestingGeometry.createBaseGeometry(BASE_SLIT_TOLERANCE_MM);
      lastNesting={
        sheets:packed.sheets.map(s=>({...s,edited:false,baseGeometry,size:{w:job.w,h:job.h},
          labels:s.subset.map(it=>it.name),
          thumbnails:s.subset.map(it=>it.thumb||thumbnailDataUrl(it.artwork,160))})),
        unplaced:packed.unplaced,active:0
      };
      nestSelection=null;nestDrag=null;
      $('nestEditStep')?.removeAttribute('hidden');
      info.textContent=`${job.w} × ${job.h} mm${job.turned?' · 대지 회전 적용':''}`+(packed.sheets.length>1?` · 시트 ${packed.sheets.length}개`:'');
      drawNestingPreview();
      const text=nestingStatusText(packed);
      status.textContent=text;
      setStatus('네스팅 미리보기 완료 · '+text);
    }catch(e){console.error(e);status.textContent='네스팅 미리보기 실패: '+e.message;toast(e.message);}
  }
  async function exportNestingPdf(){
    const status=$('nestingStatus');
    try{
      const names=spotNames();
      setStatus('네스팅 시트 PDF 생성 중…','busy');
      const items=await collectNestingItems();
      // The previewed sheets win when they exist: the operator may have moved,
      // rotated or deleted items and added bases after the automatic pass.
      let packed;
      if(lastNesting&&lastNesting.sheets)packed={sheets:lastNesting.sheets,unplaced:lastNesting.unplaced||[]};
      else{
        const job=packJobForSize(items,nestingOptions());
        packed={sheets:job.packed.sheets.map(sh=>({...sh,size:{w:job.w,h:job.h}})),unplaced:job.packed.unplaced};
      }
      if(!packed.sheets.length)throw new Error('시트에 배치할 수 있는 이미지가 없습니다.');
      const tolerance=BASE_SLIT_TOLERANCE_MM;
      const g=window.OutlineNestingGeometry.createBaseGeometry(tolerance);
      const opt=nestingOptions();
      const stem=filenameStem(els.outputName.value);
      const saved=[];
      for(let si=0;si<packed.sheets.length;si++){
        const sheet=packed.sheets[si];
        // The item travels at its own full size. The placed box may be smaller
        // than the artwork canvas, and passing the box size here would rescale
        // the art. Cut/white loops are shifted onto the packer's normalised
        // frame, so the PDF and the preview put the outline exactly where the
        // collision test assumed it.
        const sheetItems=sheet.result.placements.map(p=>{const shift=p.outlineShift||[0,0],src=sheet.subset[p._idx];return {...src,cutPaths:CutVector.shiftLoops(src.cutPaths,shift[0],shift[1]),whitePaths:CutVector.shiftLoops(src.whitePaths,shift[0],shift[1]),xMm:p.xMm,yMm:p.yMm,widthMm:p.sourceWidthMm,heightMm:p.sourceHeightMm,rot:p.rot};});
        const bases=sheet.result.bases.map(b=>({xMm:b.xMm,yMm:b.yMm,outer:g.outer,slit:g.slit}));
        // A sheet keeps the frame it was packed in: a turned job must not be
        // squeezed back into the unturned page on export.
        const sz=sheet.size||{w:opt.sheetWidthMm,h:opt.sheetHeightMm};
        const blob=await OutlinePDF.createSheet({sheetWidthMm:sz.w,sheetHeightMm:sz.h,items:sheetItems,bases,whiteName:names.white,cutName:names.cut,whiteTint:tintDefault});
        saved.push(`${stem}-nesting-${sz.w}x${sz.h}-s${si+1}.pdf`);
        download(saved[saved.length-1],blob);
        // Browsers throttle back-to-back programmatic downloads.
        if(si<packed.sheets.length-1)await sleep(500);
      }
      const msg=nestingStatusText(packed)+(packed.unplaced.length?' (제외됨)':'');
      status.textContent=msg+` · ${saved.length}개 시트 저장`;
      setStatus(`네스팅 시트 ${saved.length}개 다운로드 완료 · `+msg);
    }catch(e){console.error(e);status.textContent='네스팅 PDF 생성 실패: '+e.message;setStatus('네스팅 PDF 생성 실패: '+e.message,'error');toast(e.message);}
  }


  // ---------------------------------------------------------------------------
  // Nesting sheet: manual editing
  // The automatic pack is only a starting point. On the sheet the operator can
  // drag an item, rotate it 90/180 degrees, delete it, and stamp extra bases.
  // Everything is measured from the same mm coordinates the packer produced, so
  // the PDF writer needs no special case for edited sheets.
  // ---------------------------------------------------------------------------
  let lastNesting = null;            // { sheets: [{ result, subset, labels, thumbnails, baseGeometry, edited }], unplaced, active }
  let nestSelection = null;          // { sheet, kind: 'item' | 'base', index }
  let nestDrag = null;
  const NEST_PAD_MM = 0.6;

  // The editor measures against the sheet it draws, never against the size
  // inputs: a turned job is packed in the swapped frame, so the typed numbers
  // stop describing what is on screen. The packer's own result.sheetWidthMm is
  // the authority; the inputs are the fallback before the first pack.
  function nestingSheetRect(sheet) {
    const s = sheet || selectionSheet() || activeSheet();
    const r = s && s.result;
    if (r && Number.isFinite(r.sheetWidthMm) && Number.isFinite(r.sheetHeightMm)) {
      return { w: r.sheetWidthMm, h: r.sheetHeightMm };
    }
    const opt = nestingOptions();
    return { w: opt.sheetWidthMm, h: opt.sheetHeightMm };
  }
  // The packer caches each placement matrix at pack time. Anything that moves or
  // rotates a placement has to rebuild it, otherwise the dashed box (drawn from
  // xMm/yMm) moves while the artwork, white plate and cut line stay where they
  // were.
  function refreshPlacementMatrix(p) {
    if (!p) return;
    const fn = window.OutlineNesting && window.OutlineNesting.placementMatrix;
    if (fn) p.matrix = fn(p);
  }
  function sheetAt(index) {
    return lastNesting ? lastNesting.sheets[index] || null : null;
  }
  function activeSheet() {
    return sheetAt(lastNesting ? lastNesting.active : 0);
  }
  function selectionSheet() {
    return nestSelection ? sheetAt(nestSelection.sheet) : activeSheet();
  }
  function markNestEdited(sheet) {
    if (!sheet) sheet = selectionSheet();
    if (!sheet) return;
    sheet.edited = true;
    const hint = $('nestSummaryText');
    if (hint) hint.textContent = '수동 수정됨 · 그대로 저장됩니다';
  }
  function selectedPlacement() {
    const sheet = nestSelection && nestSelection.kind === 'item' ? sheetAt(nestSelection.sheet) : null;
    if (!sheet) return null;
    return sheet.result.placements[nestSelection.index] || null;
  }
  function updateNestButtons() {
    const has = !!selectedPlacement();
    ['nestDeleteBtn'].forEach((id) => { const b = $(id); if (b) b.disabled = !has; });
  }
  function drawNestingPreview() {
    if (!lastNesting) return;
    const box = $('nestingPreview');
    if (!box) return;
    // Every sheet the job needs, stacked: the pack fills sheet 1, the leftovers
    // become sheet 2, and so on. Each svg edits its own sheet.
    box.innerHTML = lastNesting.sheets.map((s, i) =>
      `<div class="nest-sheet${i === lastNesting.active ? ' active' : ''}"><h4>시트 ${i + 1}/${lastNesting.sheets.length}</h4>` +
      window.OutlineNesting.nestingPreviewSvg(s.result, {
        labels: s.labels, baseGeometry: s.baseGeometry, thumbnails: s.thumbnails,
      }) + '</div>').join('');
    box.classList.remove('hidden');
    box.querySelectorAll('svg').forEach((svg, i) => {
      svg.dataset.sheet = String(i);
      svg.classList.add('nest-svg');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', `네스팅 시트 ${i + 1} 미리보기 · 끌어서 이동`);
      svg.addEventListener('pointerdown', nestPointerDown);
      svg.addEventListener('pointermove', nestPointerMove);
      svg.addEventListener('pointerup', nestPointerUp);
      svg.addEventListener('pointercancel', nestPointerUp);
    });
    updateNestButtons();
  }
  function svgPointToMm(svg, evt) {
    const r = svg.getBoundingClientRect();
    const w = nestingSheetRect(sheetAt(Number(svg.dataset.sheet))).w;
    if (!r.width) return { x: 0, y: 0 };
    return { x: (evt.clientX - r.left) * (w / r.width), y: (evt.clientY - r.top) * (w / r.width) };
  }
  function hitTestNest(mm, sheet) {
    if (!sheet) sheet = activeSheet();
    if (!sheet) return null;
    const { placements, bases } = sheet.result;
    for (let i = placements.length - 1; i >= 0; i--) {
      const p = placements[i];
      if (mm.x >= p.xMm - NEST_PAD_MM && mm.x <= p.xMm + p.widthMm + NEST_PAD_MM
        && mm.y >= p.yMm - NEST_PAD_MM && mm.y <= p.yMm + p.heightMm + NEST_PAD_MM) return { kind: 'item', index: i };
    }
    for (let i = bases.length - 1; i >= 0; i--) {
      const b = bases[i];
      if (mm.x >= b.xMm - NEST_PAD_MM && mm.x <= b.xMm + 35 + NEST_PAD_MM
        && mm.y >= b.yMm - NEST_PAD_MM && mm.y <= b.yMm + 35 + NEST_PAD_MM) return { kind: 'base', index: i };
    }
    return null;
  }
  function nestPointerDown(evt) {
    if (!lastNesting) return;
    evt.preventDefault();
    const svg = evt.currentTarget;
    const sheetIndex = Number(svg.dataset.sheet || 0);
    lastNesting.active = sheetIndex;
    const sheet = sheetAt(sheetIndex);
    const mm = svgPointToMm(svg, evt);
    const hit = hitTestNest(mm, sheet);
    nestSelection = hit ? { sheet: sheetIndex, kind: hit.kind, index: hit.index } : null;
    updateNestButtons();
    if (!nestSelection) return;
    const target = hit.kind === 'item' ? sheet.result.placements[hit.index] : sheet.result.bases[hit.index];
    nestDrag = { sheet: sheetIndex, hit, start: mm, origin: { x: target.xMm, y: target.yMm } };
    svg.setPointerCapture?.(evt.pointerId);
    svg.classList.add('dragging');
  }
  function nestPointerMove(evt) {
    if (!nestDrag) return;
    evt.preventDefault();
    const svg = evt.currentTarget;
    const sheet = sheetAt(nestDrag.sheet);
    if (!sheet) return;
    const mm = svgPointToMm(svg, evt);
    const { w, h } = nestingSheetRect(sheet);
    const dx = mm.x - nestDrag.start.x, dy = mm.y - nestDrag.start.y;
    const target = nestDrag.hit.kind === 'item'
      ? sheet.result.placements[nestDrag.hit.index]
      : sheet.result.bases[nestDrag.hit.index];
    const size = nestDrag.hit.kind === 'item' ? { w: target.widthMm, h: target.heightMm } : { w: 35, h: 35 };
    target.xMm = Math.max(0, Math.min(w - size.w, nestDrag.origin.x + dx));
    target.yMm = Math.max(0, Math.min(h - size.h, nestDrag.origin.y + dy));
    if (nestDrag.hit.kind === 'item') refreshPlacementMatrix(target);
    markNestEdited(sheet);
    drawNestingPreview();
  }
  function nestPointerUp() {
    if (!nestDrag) return;
    nestDrag = null;
    document.querySelectorAll('.nest-svg').forEach((s) => s.classList.remove('dragging'));
  }
  function deleteSelectedPlacement() {
    if (!lastNesting || !nestSelection) return;
    const sheet = sheetAt(nestSelection.sheet);
    if (!sheet) return;
    if (nestSelection.kind === 'item') sheet.result.placements.splice(nestSelection.index, 1);
    else sheet.result.bases.splice(nestSelection.index, 1);
    nestSelection = null;
    sheet.result.placements.forEach(refreshPlacementMatrix);
    markNestEdited(sheet);
    drawNestingPreview();
    const st = $('nestingStatus');
    if (st) st.textContent = nestingSummary(sheet.result, sheet.subset.length) + ' · 수동 수정됨';
  }
  // A hand-placed base should not land on top of another base or an item, so a
  // blocked click walks outwards in 35 mm steps until it finds a free pocket.
  function baseSpotFree(x, y, sheet) {
    const { placements, bases } = sheet.result;
    const pad = 0.3;
    const hits = (rx, ry, rw, rh) => x < rx + rw + pad && x + 35 + pad > rx && y < ry + rh + pad && y + 35 + pad > ry;
    for (const b of bases) if (hits(b.xMm, b.yMm, 35, 35)) return false;
    for (const p of placements) if (hits(p.xMm, p.yMm, p.widthMm, p.heightMm)) return false;
    return true;
  }
  function resetNestingEdits() {
    if (!lastNesting) return;
    lastNesting = null; nestSelection = null;
    previewNesting();
  }
  async function loadFile(file,slot=-1){if(!file)return;if(state.busy){toast('처리가 끝난 뒤 새 이미지를 선택하세요.');return;}$('workflowStep3').disabled=true;$('workflowStep4').disabled=true;if(!/image\/(png|webp)/.test(file.type)){toast('투명 알파가 있는 PNG 또는 WEBP 이미지를 선택하세요.');return;}const loadVersion=++state.loadVersion;if(slot>=0)batchStore.setActive(slot);state.mask=null;state.autoMask=null;state.whitePaths=[];state.whiteAreaMm2=0;state.history=[];state.metrics=null;state.cutLoops=null;state.cutVectorInfo=null;state.dirty=false;state.artCanvas=null;state.overlayCanvas=null;state.maskSlot=slot;setEnabled(false);updateWhiteInfo();resetKeyringInfo();els.processBtn.disabled=true;state.file=file;state.sourceName=file.name;if(!state.customFileName)els.outputName.value=filenameStem(file.name.replace(/\.(?:png|webp)$/i,''));
    try{const bitmap=await createImageBitmap(file);if(loadVersion!==state.loadVersion){bitmap.close();return;}if(state.sourceBitmap)state.sourceBitmap.close();state.sourceBitmap=bitmap;const tmp=document.createElement('canvas');tmp.width=bitmap.width;tmp.height=bitmap.height;tmp.getContext('2d').drawImage(bitmap,0,0);const data=tmp.getContext('2d').getImageData(0,0,tmp.width,tmp.height).data;let minX=tmp.width,minY=tmp.height,maxX=-1,maxY=-1,hasTransparency=false;for(let y=0;y<tmp.height;y++)for(let x=0;x<tmp.width;x++){const a=data[(y*tmp.width+x)*4+3];if(a<250)hasTransparency=true;if(a>1){if(x<minX)minX=x;if(x>maxX)maxX=x;if(y<minY)minY=y;if(y>maxY)maxY=y;}}
      if(maxX<minX)throw new Error('alpha 채널에서 전경을 찾을 수 없습니다.');if(!hasTransparency){state.file=null;els.processBtn.disabled=true;setStatus('투명 알파가 없습니다. 배경이 제거된 PNG/WEBP를 선택하세요.','error');toast('투명 알파가 있는 입력이 필요합니다.');return;}const cw=maxX-minX+1,ch=maxY-minY+1;const crop=document.createElement('canvas');crop.width=cw;crop.height=ch;
      // Mirror happens here, on the cropped pixels, so every downstream stage
      // (silhouette, white spot, scaffold, preview, PDF) follows automatically.
      const cctx=crop.getContext('2d');
      if(state.flipX){cctx.translate(cw,0);cctx.scale(-1,1);}
      cctx.drawImage(tmp,minX,minY,cw,ch,0,0,cw,ch);
      state.croppedCanvas=crop;
      els.fileMeta.classList.remove('hidden');els.fileMeta.innerHTML=`<b>${escapeHtml(file.name)}</b><br>${bitmap.width} × ${bitmap.height}px · alpha bbox ${cw} × ${ch}px`;
      els.processBtn.disabled=false;setStatus('이미지 준비 완료 · 설정을 확인하고 파이프라인을 실행하세요.');toast('이미지를 브라우저 메모리에 불러왔습니다.');
      // Fast preview before processing.
      els.canvasWrap.classList.remove('empty-state');els.canvasWrap.classList.add('has-image');const ctx=els.canvas.getContext('2d');els.canvas.width=bitmap.width;els.canvas.height=bitmap.height;
      if(state.flipX){ctx.translate(bitmap.width,0);ctx.scale(-1,1);}
      ctx.drawImage(bitmap,0,0);
    }catch(e){if(loadVersion===state.loadVersion)setStatus('이미지 읽기 실패: '+e.message,'error');}
  }
  // RLE lives in rle.js now; keep the local names for call sites.
  const {packMask,unpackMask}=OutlineRle;
  function blobFromCanvas(canvas){return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('이미지 압축 실패')),'image/png'));}
  async function saveBatchInto(index){
    if(!batchStore.inRange(index)||!state.mask||!state.artCanvas)return;
    // Capture the whole item synchronously. The await below must never re-read
    // `state`, otherwise a tab switch mid-save mixes two items together.
    const prevRec=batchStore.ref(index);
    const snapshot={whiteTint:prevRec&&Number.isFinite(prevRec.whiteTint)?prevRec.whiteTint:tintDefault,name:batchFiles[index]?.name||state.sourceName,settingsKey:settingsKey(),sourceName:state.sourceName,w:state.w,h:state.h,ppm:state.ppm,maskRle:packMask(state.mask),autoRle:packMask(state.autoMask||state.mask),whitePaths:JSON.parse(JSON.stringify(state.whitePaths)),whiteAreaMm2:state.whiteAreaMm2,metrics:JSON.parse(JSON.stringify(state.metrics||{})),outputName:els.outputName.value,customFileName:state.customFileName,dirty:state.dirty,history:state.history.map(packMask),cutLoops:state.cutLoops?JSON.parse(JSON.stringify(state.cutLoops)):null,file:batchFiles[index],pixels:state.w*state.h};
    const canvas=state.artCanvas;
    snapshot.artBlob=await blobFromCanvas(canvas);
    batchStore.put(index,snapshot);
    renderBatchQueue();
  }
  async function restoreBatchItem(index){
    const r=batchStore.get(index);if(!r)return;batchStore.setActive(index);
    // RenderState stages the whole item, then publishes it in one step. If the
    // user clicks again while we decode, the older commit is dropped instead of
    // publishing a mask next to another item's white paths.
    await renderState.commit(async()=>{
      const bmp=await createImageBitmap(r.artBlob);
      const artCanvas=document.createElement('canvas');artCanvas.width=r.w;artCanvas.height=r.h;artCanvas.getContext('2d').drawImage(bmp,0,0);bmp.close();
      const overlayCanvas=document.createElement('canvas');overlayCanvas.width=r.w;overlayCanvas.height=r.h;
      return {sourceName:r.sourceName,file:r.file,w:r.w,h:r.h,ppm:r.ppm,mask:unpackMask(r.maskRle,r.pixels),autoMask:unpackMask(r.autoRle||r.maskRle,r.pixels),artCanvas,overlayCanvas,whitePaths:JSON.parse(JSON.stringify(r.whitePaths)),whiteAreaMm2:r.whiteAreaMm2,metrics:JSON.parse(JSON.stringify(r.metrics)),dirty:r.dirty,history:r.history.map(x=>unpackMask(x,r.pixels)),cutLoops:r.cutLoops?JSON.parse(JSON.stringify(r.cutLoops)):null,customFileName:r.customFileName,maskSlot:index};
    });
    if(batchStore.active!==index)return;
    syncTintSlider();
    els.outputName.value=r.outputName;els.fileMeta.classList.remove('hidden');els.fileMeta.innerHTML=`<b>${escapeHtml(r.name)}</b><br>배치 결과 ${index+1}/${batchFiles.length}`;
    els.processBtn.disabled=false;setEnabled(!state.dirty);render();refreshMetrics();updateWhiteInfo();renderBatchQueue();
  }
  function renderBatchQueue(){
    updateTintScope();
    const bar=$('batchQueueBar'),btn=$('batchProcessBtn');if(!bar)return;
    const many=batchFiles.length>1;bar.classList.toggle('hidden',!many);btn.classList.toggle('hidden',!many);
    btn.disabled=batchBusy||!many;btn.textContent=batchBusy?'배치 처리 중…':`전체 ${batchFiles.length}개 처리`;
    if(!many){bar.innerHTML='';return;}
    const active=batchStore.active;
    bar.innerHTML=`<div class="batch-head"><b>이미지 배치</b><span>${batchStore.completedCount()}/${batchFiles.length} 처리 완료</span></div><div class="batch-items">${batchFiles.map((f,i)=>`<button type="button" class="batch-item ${i===active?'active':''} ${batchStore.has(i)?'done':''}" data-batch-index="${i}" title="${escapeHtml(f.name)}"><span>${batchStore.has(i)?'✓':String(i+1).padStart(2,'0')}</span>${escapeHtml(f.name)}</button>`).join('')}</div><small>공통 설정 · 결과는 목록에서 하나씩 미리보기/편집하고 각자 내보냅니다.</small>`;
    bar.querySelectorAll('[data-batch-index]').forEach(b=>{
      b.disabled=batchBusy;
      b.addEventListener('click',()=>withEditor(()=>selectBatchItem(Number(b.dataset.batchIndex))));
    });
  }
  // The canvas state belongs to one slot: the one its mask was produced for.
  // processBatch ends by restoring the first result, and the restore flips
  // batchStore.active before its async decode commits, so during that window
  // "active" names a slot the state does not belong to yet. Saving then stamped
  // the last processed design into the slot being restored - on the standi site
  // about a third of batch runs came back with slot 0 holding design 06, and the
  // nesting silently packed two copies of one item. Agreement is required.
  function stateBelongsToActive(){const {mask,maskSlot}=state;return !!mask&&batchStore.active>=0&&maskSlot===batchStore.active;}
  async function selectBatchItem(i){
    if(i===batchStore.active)return;
    if(stateBelongsToActive())await saveBatchInto(batchStore.active);
    if(batchStore.has(i)){await restoreBatchItem(i);return;}
    batchStore.setActive(i);state.customFileName=false;
    await loadFile(batchFiles[i],i);syncTintSlider();
    renderBatchQueue();
  }

  async function processBatch(){if(batchBusy||batchFiles.length<2)return;batchBusy=true;$('batchProcessBtn').disabled=true;renderBatchQueue();
    const gen=batchGeneration;const files=batchFiles.slice();
    try{
    if(stateBelongsToActive())await saveBatchInto(batchStore.active);
    for(let i=0;i<files.length;i++){
      if(gen!==batchGeneration){setStatus('새 이미지 목록으로 교체되어 배치를 중단했습니다.');break;}
      const cached=batchStore.get(i);
      // Reuse a stored result only if it was produced with the current settings.
      if(cached&&cached.maskRle&&cached.settingsKey===settingsKey())continue;
      if(cached&&!cached.maskRle)continue;
      state.customFileName=false;setStatus(`배치 처리 ${i+1}/${files.length} · ${files[i].name}`,'busy');
      // Each item is isolated: one bad file must never take the batch down.
      try{
        await loadFile(files[i],i);
        if(!state.file||!state.croppedCanvas)throw new Error('이미지 알파 또는 디코딩 오류');
        await processPipeline();
        if(!state.mask)throw new Error(els.status.textContent||'결과를 만들지 못했습니다.');
        state.maskSlot=i;
        if(gen===batchGeneration)await saveBatchInto(i);
      }catch(err){
        if(gen===batchGeneration)batchStore.put(i,{name:files[i].name,error:err&&err.message?err.message:String(err),file:files[i]});
      }
      renderBatchQueue();
    }
    if(gen!==batchGeneration)return;
    const first=files.findIndex((f,i)=>batchStore.get(i)?.maskRle);if(first>=0)await restoreBatchItem(first);
    const ready=files.filter((f,i)=>batchStore.get(i)?.maskRle).length;
    setStatus(`배치 완료 · ${ready}/${files.length}개 결과 준비됨`);
  }finally{batchBusy=false;renderBatchQueue();}}
  function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}

  // One numbered flow (1 업로드 · 2 세부설정 · 3 편집 · 4 내보내기): the top nav
  // and the sidebar/workspace badges share it; nav buttons scroll to the step.
  document.querySelectorAll('.workflow-step[data-goto]').forEach(btn=>btn.addEventListener('click',()=>{
    if(btn.disabled)return;
    const t=document.getElementById(btn.dataset.goto);
    if(t)t.scrollIntoView({behavior:'smooth',block:'start'});
    document.querySelectorAll('.workflow-step').forEach(b=>{
      const on=b===btn;
      b.classList.toggle('active',on);
      if(on)b.setAttribute('aria-current','step');else b.removeAttribute('aria-current');
    });
  }));
  document.querySelectorAll('.layer-toggle').forEach(btn=>btn.addEventListener('click',()=>{const layer=btn.dataset.layer,key=layer==='art'?'showArt':layer==='white'?'showWhite':'showCut';state[key]=!state[key];if(layer==='white')els.whitePreview.checked=state.showWhite;btn.classList.toggle('active',state[key]);btn.setAttribute('aria-pressed',String(state[key]));btn.querySelector('.eye').textContent=state[key]?'◉':'○';render();}));
  els.fileInput.addEventListener('change',async e=>{const files=Array.from(e.target.files||[]);e.target.value='';if(!files.length)return;batchGeneration++;   // stop any running batch immediately
   withEditor(async()=>{batchFiles=files;batchStore.reset(files.length);batchStore.setActive(0);state.customFileName=false;renderBatchQueue();await loadFile(files[0],0);});});
  els.processBtn.addEventListener('click',()=>withEditor(async()=>{await processPipeline();state.maskSlot=batchFiles.length>1?batchStore.active:-1;if(batchStore.active>=0&&batchFiles.length>1&&state.mask)await saveBatchInto(batchStore.active);}));
  $('batchProcessBtn').addEventListener('click',()=>withEditor(processBatch));
  els.brushTool.addEventListener('click',()=>setTool('brush'));els.eraserTool.addEventListener('click',()=>setTool('eraser'));
  els.brushSize.addEventListener('input',()=>{els.brushSizeText.value=Number(els.brushSize.value).toFixed(1).replace(/\.0$/,'')+' mm';render();});
  els.undoBtn.addEventListener('click',undo);els.resetEditsBtn.addEventListener('click',resetEdits);els.fitBtn.addEventListener('click',()=>{els.canvas.style.maxWidth='100%';els.canvas.style.maxHeight='100%';});
  els.pdfBtn.addEventListener('click',exportPdf);els.svgBtn.addEventListener('click',exportSvg);els.pngBtn.addEventListener('click',exportPng);els.jsonBtn.addEventListener('click',exportJson);
  // Mirroring invalidates the current result. Re-derive it from the source image
  // instead of trying to mirror the mask after the fact.
  $('flipX')?.addEventListener('change',async(e)=>{
    state.flipX=!!e.target.checked;
    if(!state.file)return;
    const slot=batchStore.active>=0?batchStore.active:-1;
    await loadFile(state.file,slot);
    if(state.flipX!==!!$('flipX').checked)return;
    if(state.croppedCanvas){markPipelineDirty();await processPipeline();}
    else setStatus('이미지를 다시 불러오지 못했습니다.','error');
  });
  $('nestingPreviewBtn')?.addEventListener('click',previewNesting);$('nestingPdfBtn')?.addEventListener('click',exportNestingPdf);
  // One export panel, two destinations: the operator picks single piece or
  // nesting sheet and only the controls for that choice stay on screen.
  function setExportMode(mode){
    state.exportMode=mode==='sheet'?'sheet':'single';
    const sheet=state.exportMode==='sheet';
    els.modeSingle?.classList.toggle('active',!sheet);
    els.modeSheet?.classList.toggle('active',sheet);
    if(els.modeSingle)els.modeSingle.setAttribute('aria-pressed',String(!sheet));
    if(els.modeSheet)els.modeSheet.setAttribute('aria-pressed',String(sheet));
    if(els.singleExportBox)els.singleExportBox.hidden=sheet;
    if(els.sheetExportBox)els.sheetExportBox.hidden=!sheet;
    if(els.expoSummary)els.expoSummary.textContent=sheet?'배치 · 시트 PDF':'PDF · SVG · PNG';
  }
  els.modeSingle?.addEventListener('click',()=>setExportMode('single'));
  els.modeSheet?.addEventListener('click',()=>setExportMode('sheet'));
  setExportMode('single');
  $('pdfImportInput')?.addEventListener('change',async(e)=>{const files=[...(e.target.files||[])];e.target.value='';await importFinishedPdfs(files);});
  $('pdfImportClear')?.addEventListener('click',()=>{pdfNestingItems.length=0;renderPdfImportList();$('nestingPreview')?.classList.add('hidden');const st=$('nestingStatus');if(st)st.textContent='';toast('가져온 PDF를 비웠습니다.');});
  els.whiteSwatch.addEventListener('change',()=>{const custom=els.whiteSwatch.value==='custom';els.whiteCustomWrap.classList.toggle('hidden',!custom);if(custom)els.whiteCustom.focus();});
  els.whitePreview.addEventListener('change',()=>{state.showWhite=els.whitePreview.checked;const btn=document.querySelector('.layer-toggle[data-layer="white"]');if(btn){btn.classList.toggle('active',state.showWhite);btn.setAttribute('aria-pressed',String(state.showWhite));btn.querySelector('.eye').textContent=state.showWhite?'◉':'○';}render();});els.outputName.addEventListener('input',()=>{state.customFileName=true;});
  els.editWhiteTint?.addEventListener('input',()=>{
    const v=Number(els.editWhiteTint.value),cl=Number.isFinite(v)?Math.max(0,Math.min(100,v)):100;
    if(activeRecord())batchStore.update(batchStore.active,{whiteTint:cl});else tintDefault=cl;
    updateWhiteTintLabel();render();
  });
  els.editWhiteTint?.addEventListener('change',updateWhiteTintLabel);
  updateWhiteTintLabel();
  SETTING_IDS.forEach(id=>$(id).addEventListener('input',markPipelineDirty));
  els.canvas.addEventListener('pointerdown',pointerDown);els.canvas.addEventListener('pointermove',pointerMove);els.canvas.addEventListener('pointerup',pointerUp);els.canvas.addEventListener('pointercancel',pointerUp);els.canvas.addEventListener('pointerleave',()=>{if(!state.painting){state.cursor=null;render();}});

  $('nestDeleteBtn')?.addEventListener('click',deleteSelectedPlacement);
  $('nestResetBtn')?.addEventListener('click',resetNestingEdits);
  const resetNestingPreview=()=>{if(lastNesting){lastNesting=null;nestSelection=null;updateNestButtons();$('nestingPreview')?.classList.add('hidden');$('nestEditStep')?.setAttribute('hidden','');}if(lastCompare){lastCompare=null;const cb=$('nestCompareBox');if(cb){cb.setAttribute('hidden','');cb.innerHTML='';}}};
  ['sheetW','sheetH','sheetGap'].forEach((id)=>$(id)?.addEventListener('input',resetNestingPreview));
  ['packOrder','packPrecision','rotPolicy'].forEach((id)=>$(id)?.addEventListener('change',resetNestingPreview));
  $('packAbsorb')?.addEventListener('change',resetNestingPreview);
  $('sheetAutoTurn')?.addEventListener('change',resetNestingPreview);
  $('nestCompareBtn')?.addEventListener('click',()=>withEditor(compareSheetSizes));

  // Test/bench hook: lets a harness pack the very items the UI would pack.
  window.OutlineApp={collectNestingItems,nestingOptions,compareSheetSizes,compareRank,packJobForSize,nestingSheetRect};

  window.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();undo();}});
  for(const ev of ['dragenter','dragover'])els.dropZone.addEventListener(ev,e=>{e.preventDefault();els.dropZone.classList.add('dragover');});
  for(const ev of ['dragleave','drop'])els.dropZone.addEventListener(ev,e=>{e.preventDefault();els.dropZone.classList.remove('dragover');});
  els.dropZone.addEventListener('drop',e=>{const f=e.dataTransfer.files?.[0];if(!f)return;batchGeneration++;withEditor(async()=>{batchFiles=[f];batchStore.reset(1);batchStore.setActive(0);await loadFile(f,0);});});
})();
