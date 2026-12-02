'use strict';
/*
 * Pure image and path helpers shared by all three sites.
 *
 * Everything here is byte-identical across outline-studio, keyring-studio and
 * mix-nest, and nothing reads the app's closure state: these functions take
 * their inputs and return their outputs. That is what makes them safe to lift
 * out first - a site cannot drift from another by editing a copy, because there
 * is no copy left to edit.
 *
 * Loaded as a plain script (no module system in the browser builds), so the
 * helpers are published on window.OutlineImaging and destructured by app.js.
 * The Node test harness loads this file in the same order the markup does.
 */
(function () {
  // Limits that belong to the helpers below, not to any one site: MIN_CORE_MM2
  // is the floor detectNecks measures against, the WHITE_* pair is the offset
  // makeWhitePaths applies, and MAX_DPI / MAX_AREA_PX / PAD_MM bound the raster
  // a helper may be handed. They travelled with the functions so that a site
  // cannot retune one of them and silently diverge from the other two.
  const MAX_DPI = 1440, MAX_AREA_PX = 160e6, PAD_MM = 10;
  const MIN_CORE_MM2 = 25, WHITE_CHOKE_MM = 0.3, WHITE_OPEN_MM = 0.15;
  function appendCanvasPaths(ctx,paths){for(const r of paths){if(!r.length)continue;ctx.moveTo(r[0][0],r[0][1]);for(let i=1;i<r.length;i++){const p=r[i];if(p[0]==='C')ctx.bezierCurveTo(p[1],p[2],p[3],p[4],p[5],p[6]);else ctx.lineTo(p[0],p[1]);}ctx.closePath();}}

  function baseSpotFree(x, y, sheet) {
    const { placements, bases } = sheet.result;
    const pad = 0.3;
    const hits = (rx, ry, rw, rh) => x < rx + rw + pad && x + 35 + pad > rx && y < ry + rh + pad && y + 35 + pad > ry;
    for (const b of bases) if (hits(b.xMm, b.yMm, 35, 35)) return false;
    for (const p of placements) if (hits(p.xMm, p.yMm, p.widthMm, p.heightMm)) return false;
    return true;
  }

  function blobFromCanvas(canvas){return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('이미지 압축 실패')),'image/png'));}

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

  async function canvasFromBlob(blob,w,h){const bmp=await createImageBitmap(blob);const c=document.createElement('canvas');c.width=w;c.height=h;c.getContext('2d').drawImage(bmp,0,0);bmp.close();return c;}
  // Re-derive the white plate from the painted alpha matte and intersect it with
  // the plate imported from the source, so the white can never overhang the
  // visible artwork. Opaque pages (no matte) keep the imported plate as-is.

  function clamp(v,a,b){return Math.max(a,Math.min(b,v));}

  // Exact Euclidean distance transform (Felzenszwalb-Huttenlocher), separable and linear-time.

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

  function cropBoxFor(mask,w,h){let minX=w,minY=h,maxX=-1,maxY=-1;for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(mask[y*w+x]){if(x<minX)minX=x;if(x>maxX)maxX=x;if(y<minY)minY=y;if(y>maxY)maxY=y;}if(maxX<minX)throw new Error('칼선 경계가 비어 있습니다.');const left=Math.max(0,minX-1),top=Math.max(0,minY-1),right=Math.min(w,maxX+2),bottom=Math.min(h,maxY+2);return {left,top,width:right-left,height:bottom-top};}

  function cropCanvas(source,b){const c=document.createElement('canvas');c.width=b.width;c.height=b.height;c.getContext('2d').drawImage(source,b.left,b.top,b.width,b.height,0,0,b.width,b.height);return c;}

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

  function dilate(mask,w,h,r){const d=distanceField(mask,w,h,1),r2=r*r,out=new Uint8Array(mask.length);for(let i=0;i<out.length;i++)out[i]=(d[i]<=r2)?1:0;return out;}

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

  function download(name,blob){const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1200);}
  // Keep the padded editing workspace intact, but trim saved artwork to the
  // final cutline bounds (plus one raster pixel so the 0.2mm stroke is not clipped).

  function drawCapsule(mask,w,h,x1,y1,x2,y2,r){const minX=Math.max(0,Math.floor(Math.min(x1,x2)-r)),maxX=Math.min(w-1,Math.ceil(Math.max(x1,x2)+r));const minY=Math.max(0,Math.floor(Math.min(y1,y2)-r)),maxY=Math.min(h-1,Math.ceil(Math.max(y1,y2)+r));const vx=x2-x1,vy=y2-y1,len2=vx*vx+vy*vy,r2=r*r;let add=0;
    for(let y=minY;y<=maxY;y++)for(let x=minX;x<=maxX;x++){let t=len2?((x-x1)*vx+(y-y1)*vy)/len2:0;t=clamp(t,0,1);const dx=x-(x1+t*vx),dy=y-(y1+t*vy);const p=y*w+x;if(dx*dx+dy*dy<=r2&&!mask[p]){mask[p]=1;add++;}}
    return add;
  }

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

  function erode(mask,w,h,r){const d=distanceField(mask,w,h,0),r2=r*r,out=new Uint8Array(mask.length);for(let i=0;i<out.length;i++)out[i]=(mask[i]&&d[i]>r2)?1:0;return out;}

  function filenameStem(value){
    const name=String(value||'').trim().replace(/\.(?:pdf|svg|png|json)$/i,'').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/[. ]+$/g,'').trim();
    return Array.from(name||'outline-studio').slice(0,120).join('');
  }

  function fillHoles(mask,w,h){
    const n=w*h,seen=new Uint8Array(n),queue=new Int32Array(n);let head=0,tail=0;
    const push=(p)=>{if(!seen[p]&&!mask[p]){seen[p]=1;queue[tail++]=p;}};
    for(let x=0;x<w;x++){push(x);push((h-1)*w+x);}for(let y=0;y<h;y++){push(y*w);push(y*w+w-1);}
    while(head<tail){const p=queue[head++],x=p%w,y=(p-x)/w;if(x>0)push(p-1);if(x+1<w)push(p+1);if(y>0)push(p-w);if(y+1<h)push(p+w);}
    const out=new Uint8Array(mask.length);let holes=0;for(let i=0;i<n;i++){out[i]=mask[i]||!seen[i]?1:0;if(!mask[i]&&!seen[i])holes++;}
    return {mask:out,holes};
  }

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

  function pathsToSvg(paths){const n=x=>String(Math.round(x*1000)/1000);return paths.filter(r=>r.length>=3).map(r=>`M ${n(r[0][0])} ${n(r[0][1])} `+r.slice(1).map(p=>p[0]==='C'?`C ${n(p[1])} ${n(p[2])} ${n(p[3])} ${n(p[4])} ${n(p[5])} ${n(p[6])}`:`L ${n(p[0])} ${n(p[1])}`).join(' ')+' Z').join(' ');}

  function rasterPatchLoopsMm(big,small,w,h,ppm){const diff=new Uint8Array(w*h);for(let i=0;i<diff.length;i++)diff[i]=big[i]&&!small[i]?1:0;
    return boundaryLoops(diff,w,h).map(lp=>CutVector.simplifyLoop(lp.map(p=>[p[0]/ppm,p[1]/ppm]),CutVector.SIMPLIFY_TOL_MM));}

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

  function refreshPlacementMatrix(p) {
    if (!p) return;
    const fn = window.OutlineNesting && window.OutlineNesting.placementMatrix;
    if (fn) p.matrix = fn(p);
  }

  function removeSmall(mask,w,h,ppm,minArea){
    const threshold=Math.max(1,Math.round(ppm*ppm*minArea));const cc=components(mask,w,h,0,false);const keep=new Uint8Array(mask.length);let removed=0,kept=0;
    for(const c of cc.items){if(c.area<threshold)removed++;else kept++;}
    for(let i=0;i<mask.length;i++){const id=cc.labels[i];if(id&&cc.items[id-1].area>=threshold)keep[i]=1;}
    return {mask:keep,removed,kept};
  }

  function segmentInside(mask,w,h,x1,y1,x2,y2){const len=Math.hypot(x2-x1,y2-y1),steps=Math.max(1,Math.ceil(len/3));for(let i=0;i<=steps;i++){const t=i/steps,x=Math.round(x1+(x2-x1)*t),y=Math.round(y1+(y2-y1)*t);if(x<0||x>=w||y<0||y>=h||!mask[y*w+x])return false;}return true;}

  function sleep(){return new Promise(r=>setTimeout(r,20));}

  function stats(mask,w,h){let minX=w,minY=h,maxX=-1,maxY=-1,sumX=0,sumY=0,area=0;for(let y=0;y<h;y++)for(let x=0;x<w;x++){if(mask[y*w+x]){area++;if(x<minX)minX=x;if(x>maxX)maxX=x;if(y<minY)minY=y;if(y>maxY)maxY=y;sumX+=x;sumY+=y;}}return {area,minX,minY,maxX,maxY,cx:area?sumX/area:0,cy:area?sumY/area:0,width:maxX-minX+1,height:maxY-minY+1};}

  function thumbnailDataUrl(canvas,maxW){
    if(!canvas||!canvas.width)return null;
    const w=Math.min(maxW||140,canvas.width),h=Math.max(1,Math.round(canvas.height*w/canvas.width));
    const c=document.createElement('canvas');c.width=w;c.height=h;
    const ctx=c.getContext('2d');ctx.imageSmoothingQuality='high';ctx.drawImage(canvas,0,0,w,h);
    try{return c.toDataURL('image/png');}catch(_){return null;}
  }
  // Search-strategy experiments: ordering, cross-sheet absorb and how wide the
  // beam search runs. Defaults reproduce the classic behaviour exactly.

  window.OutlineImaging = {
    MAX_DPI, MAX_AREA_PX, PAD_MM, MIN_CORE_MM2, WHITE_CHOKE_MM, WHITE_OPEN_MM,
    appendCanvasPaths,
    baseSpotFree,
    blobFromCanvas,
    boundaryLoops,
    canvasFromBlob,
    clamp,
    closing,
    components,
    cropBoxFor,
    cropCanvas,
    detectNecks,
    dilate,
    distanceField,
    download,
    drawCapsule,
    edt1d,
    erode,
    filenameStem,
    fillHoles,
    makeWhitePaths,
    pathsArea,
    pathsToSvg,
    rasterPatchLoopsMm,
    refineWhiteToAlpha,
    refreshPlacementMatrix,
    removeSmall,
    segmentInside,
    sleep,
    stats,
    thumbnailDataUrl
  };
})();
