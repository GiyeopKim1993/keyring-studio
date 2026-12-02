'use strict';
/*
 * The nesting view, shared by all three sites: how a packed sheet is drawn, and
 * how a pointer on that drawing turns back into millimetres on the sheet.
 *
 * This is the half of the editor that was wrong on a turned sheet. The packer
 * can decide to use the frame sideways and reports it in result.sheetWidthMm,
 * while #sheetW/#sheetH keep saying what the operator typed; every measurement
 * here therefore goes through nestingSheetRect(sheet), which reads the sheet it
 * is measuring and falls back to the inputs only before the first pack.
 *
 * These functions are byte-identical in all three sites but they are not pure:
 * they read the app's element map and job state, and they call a few functions
 * that do differ per site. So they are not lifted out as free functions the way
 * shared/imaging.js is; create(ctx) is handed what they need.
 *
 *   ctx.els, ctx.state   objects, shared by reference
 *   ctx.vars             the values that get reassigned, behind accessors.
 *                        Capturing `let nestDrag` by value would leave the
 *                        module writing to its own copy while the app read the
 *                        original, so every read and write goes through here.
 *   ctx.hooks            functions that differ per site, resolved when called,
 *                        not when this module loads - so declaration order in
 *                        app.js does not matter.
 *   ctx.fn               the shared functions every module publishes. Modules
 *                        call each other through it, so no module has to be
 *                        created before another one that uses it.
 */
(function () {
  const $ = (id) => document.getElementById(id);

  function create(app) {
    const { els, state } = app;
    const V = app.vars, H = app.hooks, F = app.fn, IM = window.OutlineImaging;

  function drawNestingPreview() {
    if (!V.lastNesting) return;
    const box = $('nestingPreview');
    if (!box) return;
    // Every sheet the job needs, stacked: the pack fills sheet 1, the leftovers
    // become sheet 2, and so on. Each svg edits its own sheet.
    box.innerHTML = V.lastNesting.sheets.map((s, i) =>
      `<div class="nest-sheet${i === V.lastNesting.active ? ' active' : ''}"><h4>시트 ${i + 1}/${V.lastNesting.sheets.length}</h4>` +
      window.OutlineNesting.nestingPreviewSvg(s.result, {
        labels: s.labels, baseGeometry: s.baseGeometry, thumbnails: s.thumbnails,
      }) + '</div>').join('');
    box.classList.remove('hidden');
    box.querySelectorAll('svg').forEach((svg, i) => {
      svg.dataset.sheet = String(i);
      svg.classList.add('nest-svg');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', `네스팅 시트 ${i + 1} 미리보기 · 끌어서 이동`);
      svg.addEventListener('pointerdown', H.nestPointerDown);
      svg.addEventListener('pointermove', nestPointerMove);
      svg.addEventListener('pointerup', nestPointerUp);
      svg.addEventListener('pointercancel', nestPointerUp);
    });
    H.updateNestButtons();
  }

  function hitTestNest(mm, sheet) {
    if (!sheet) sheet = activeSheet();
    if (!sheet) return null;
    const { placements, bases } = sheet.result;
    for (let i = placements.length - 1; i >= 0; i--) {
      const p = placements[i];
      if (mm.x >= p.xMm - V.NEST_PAD_MM && mm.x <= p.xMm + p.widthMm + V.NEST_PAD_MM
        && mm.y >= p.yMm - V.NEST_PAD_MM && mm.y <= p.yMm + p.heightMm + V.NEST_PAD_MM) return { kind: 'item', index: i };
    }
    for (let i = bases.length - 1; i >= 0; i--) {
      const b = bases[i];
      if (mm.x >= b.xMm - V.NEST_PAD_MM && mm.x <= b.xMm + 35 + V.NEST_PAD_MM
        && mm.y >= b.yMm - V.NEST_PAD_MM && mm.y <= b.yMm + 35 + V.NEST_PAD_MM) return { kind: 'base', index: i };
    }
    return null;
  }

  function markNestEdited(sheet) {
    if (!sheet) sheet = selectionSheet();
    if (!sheet) return;
    sheet.edited = true;
    const hint = $('nestSummaryText');
    if (hint) hint.textContent = '수동 수정됨 · 그대로 저장됩니다';
  }

  function nestPointerMove(evt) {
    if (!V.nestDrag) return;
    evt.preventDefault();
    const svg = evt.currentTarget;
    const sheet = sheetAt(V.nestDrag.sheet);
    if (!sheet) return;
    const mm = svgPointToMm(svg, evt);
    const { w, h } = nestingSheetRect(sheet);
    const dx = mm.x - V.nestDrag.start.x, dy = mm.y - V.nestDrag.start.y;
    const target = V.nestDrag.hit.kind === 'item'
      ? sheet.result.placements[V.nestDrag.hit.index]
      : sheet.result.bases[V.nestDrag.hit.index];
    const size = V.nestDrag.hit.kind === 'item' ? { w: target.widthMm, h: target.heightMm } : { w: 35, h: 35 };
    target.xMm = Math.max(0, Math.min(w - size.w, V.nestDrag.origin.x + dx));
    target.yMm = Math.max(0, Math.min(h - size.h, V.nestDrag.origin.y + dy));
    if (V.nestDrag.hit.kind === 'item') IM.refreshPlacementMatrix(target);
    markNestEdited(sheet);
    drawNestingPreview();
  }

  function nestPointerUp() {
    if (!V.nestDrag) return;
    V.nestDrag = null;
    document.querySelectorAll('.nest-svg').forEach((s) => s.classList.remove('dragging'));
  }

  function nestingSheetRect(sheet) {
    const s = sheet || selectionSheet() || activeSheet();
    const r = s && s.result;
    if (r && Number.isFinite(r.sheetWidthMm) && Number.isFinite(r.sheetHeightMm)) {
      return { w: r.sheetWidthMm, h: r.sheetHeightMm };
    }
    const opt = H.nestingOptions();
    return { w: opt.sheetWidthMm, h: opt.sheetHeightMm };
  }

  function nestingStatusText(packed){
    const tail=packed.unplaced.length?` · 미배치 ${packed.unplaced.length}개: ${packed.unplaced.map(u=>u.name).join(', ')}`:'';
    if(packed.sheets.length<=1){
      const s=packed.sheets[0];
      return s?H.nestingSummary(s.result,s.subset.length)+tail:'배치할 수 있는 이미지가 없습니다.'+tail;
    }
    return `시트 ${packed.sheets.length}개 · `+packed.sheets.map((s,i)=>`${i+1}: ${H.nestingSummary(s.result,s.subset.length)}`).join(' / ')+tail;
  }

  function selectedPlacement() {
    const sheet = V.nestSelection && V.nestSelection.kind === 'item' ? sheetAt(V.nestSelection.sheet) : null;
    if (!sheet) return null;
    return sheet.result.placements[V.nestSelection.index] || null;
  }

  function selectionSheet() {
    return V.nestSelection ? sheetAt(V.nestSelection.sheet) : activeSheet();
  }

  function sheetAt(index) {
    return V.lastNesting ? V.lastNesting.sheets[index] || null : null;
  }

  function activeSheet() {
    return sheetAt(V.lastNesting ? V.lastNesting.active : 0);
  }

  function svgPointToMm(svg, evt) {
    const r = svg.getBoundingClientRect();
    const w = nestingSheetRect(sheetAt(Number(svg.dataset.sheet))).w;
    if (!r.width) return { x: 0, y: 0 };
    return { x: (evt.clientX - r.left) * (w / r.width), y: (evt.clientY - r.top) * (w / r.width) };
  }
    Object.assign(F, {
      drawNestingPreview,
      hitTestNest,
      markNestEdited,
      nestPointerMove,
      nestPointerUp,
      nestingSheetRect,
      nestingStatusText,
      selectedPlacement,
      selectionSheet,
      sheetAt,
      activeSheet,
      svgPointToMm,
    });
    return F;
  }

  window.OutlineNestView = { create };
})();
