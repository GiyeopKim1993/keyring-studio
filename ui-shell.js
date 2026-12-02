'use strict';
/*
 * the status line, the toast, the enable/disable set.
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

  function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}

  function setEnabled(on){[els.brushTool,els.eraserTool,els.brushSize,els.undoBtn,els.resetEditsBtn,els.fitBtn,els.pdfBtn,els.svgBtn,els.pngBtn,els.jsonBtn,els.editWhiteTint].forEach(x=>x.disabled=!on);}

  function setStatus(text,kind=''){els.status.textContent=text;els.status.className='status-line '+kind;}

  function settingsKey(){return JSON.stringify(H.settings());}

  function toast(text){els.toast.textContent=text;els.toast.classList.add('show');clearTimeout(V.toastTimer);V.toastTimer=setTimeout(()=>els.toast.classList.remove('show'),2200);}

    Object.assign(F, {
      escapeHtml,
      setEnabled,
      setStatus,
      settingsKey,
      toast,
    });
    return F;
  }

  window.OutlineUiShell = { create };
})();
