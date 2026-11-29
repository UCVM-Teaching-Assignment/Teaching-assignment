'use strict';
// Browser entry for the Frontend Demo PAWS API.
//
// Installs a fetch interceptor for the PAWS API origin. Each request runs
// through the real Beta API code (server/src) against the demo's in-memory,
// browser-persisted data. Sign-in comes from the existing Frontend Demo
// Firebase runtime (tools/pages-demo-runtime.js), which issues demo tokens.
const { createStore } = require('./store.js');
const { createDemoRuntime } = require('./runtime.js');
const fsShim = require('./shims/fs.js');
const { Buffer } = require('buffer');

(function install(root) {
  if (!root || root.UCVM_PAWS_DEMO_API) return;
  // The Testing Pages site now opens with the optional PR #108 synthetic density
  // already visible. ?emptyCalendar=1 keeps a clean ADC bootstrapping lane for QA.
  // This remains browser-local and never imports institutional Beta/SQL records.
  const search = new URLSearchParams(root.location?.search || '');
  const store = createStore({ storage: root.localStorage, autoLoadFixture: !search.has('emptyCalendar') });
  store.accountOverlay = uid => { try { return root.UCVM_PAGES_DEMO && typeof root.UCVM_PAGES_DEMO.account === 'function' ? root.UCVM_PAGES_DEMO.account(uid) : null; } catch (_) { return null; } };
  const annual = require('./annual-workspace').connectAnnualWorkspace(store, root.localStorage);
  store.annual = annual;
  const route = createDemoRuntime(store);
  const workspaceLock = require('../../frontend/scripts/multi-year-demo-model').STORAGE_KEY;
  function readOrWrite(request) {
    const run=()=>{store.sync();return route(request);};
    return request.method!=='GET'&&request.method!=='HEAD'&&root.navigator?.locks
      ?root.navigator.locks.request(workspaceLock,run):run();
  }
  const nativeFetch = root.fetch.bind(root);
  const origin = () => { const value = root.PAWS_API_ORIGIN_CONFIG && root.PAWS_API_ORIGIN_CONFIG.apiOrigin; try { return value ? new URL(value).origin : null; } catch (_) { return null; } };

  async function ensureTemplate() {
    if (fsShim.existsSync('absence-from-campus-app.pdf')) return;
    const response = await nativeFetch('absence-from-campus-app.pdf', { cache: 'force-cache' });
    if (response.ok) fsShim.__preload('absence-from-campus-app.pdf', Buffer.from(new Uint8Array(await response.arrayBuffer())));
  }

  function toResponse(result) {
    const status = Number.isInteger(result && result.status) ? result.status : 503;
    const headers = new Headers({ 'X-PAWS-Frontend-Demo': '1' });
    for (const [name, value] of Object.entries((result && result.headers) || {})) if (value != null) headers.set(name, String(value));
    if (result && result.binaryBody) { headers.set('Content-Type', 'application/pdf'); headers.set('Content-Disposition', headers.get('Content-Disposition') || 'attachment; filename="afc-approved.pdf"'); return new Response(new Uint8Array(result.binaryBody), { status, headers }); }
    if (result && result.body instanceof Uint8Array) { if (!headers.has('Content-Type')) headers.set('Content-Type', 'text/csv; charset=utf-8'); return new Response(new Uint8Array(result.body), { status, headers }); }
    if (status === 204 || status === 304) return new Response(null, { status, headers });
    headers.set('Content-Type', headers.get('Content-Type') || 'application/json; charset=utf-8');
    return new Response(JSON.stringify(result && result.jsonBody !== undefined ? result.jsonBody : {}), { status, headers });
  }

  // Excel downloads need ExcelJS, published as pages-demo-exceljs.js and loaded
  // only on the first Excel request so ordinary pages stay light.
  const scriptBase = (root.document && root.document.currentScript && root.document.currentScript.src) || (root.location && root.location.href) || '';
  let excelLoad = null;
  const needsExcel = url => /^\/api\/v1\/ccc-replacements\/template$/.test(url.pathname) || (/^\/api\/v1\/(reports|change-history)\/export$/.test(url.pathname) && url.searchParams.get('format') === 'xlsx');
  function ensureExcel() {
    if (root.ExcelJS) return Promise.resolve();
    if (!excelLoad) excelLoad = new Promise((resolve, reject) => {
      const script = root.document.createElement('script');
      script.src = new URL('pages-demo-exceljs.js', scriptBase).href;
      script.onload = () => (root.ExcelJS ? resolve() : reject(new Error('Excel support did not load.')));
      script.onerror = () => reject(new Error('Excel support could not be loaded.'));
      root.document.head.appendChild(script);
    }).catch(error => { excelLoad = null; throw error; });
    return excelLoad;
  }

  async function demoFetch(input, init) {
    const target = origin();
    const url = typeof input === 'string' ? input : input && input.url;
    if (!target || !url || !String(url).startsWith(target + '/')) return nativeFetch(input, init);
    const request = new Request(url, init || (typeof input === 'string' ? undefined : input));
    const path = new URL(request.url).pathname;
    if (/\/approved-artifact\/?$/.test(path)) await ensureTemplate();
    if (needsExcel(new URL(request.url))) { try { await ensureExcel(); } catch (error) { console.error('[PAWS Frontend Demo] Excel support', error); } }
    try {
      // Mirrors the University HTTP host: method and body pass through unchanged.
      const result = await readOrWrite(new Request('https://pages-demo.invalid' + new URL(request.url).pathname + new URL(request.url).search, { method: request.method, headers: request.headers, body: ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer() }));
      // Lets page widgets (for example the Demo session count) refresh after a saved change.
      if (!['GET', 'HEAD'].includes(request.method) && Number(result && result.status) < 400 && typeof root.dispatchEvent === 'function' && typeof root.CustomEvent === 'function') root.dispatchEvent(new root.CustomEvent('paws-demo-data-changed', { detail: { method: request.method, path } }));
      return toResponse(result);
    } catch (error) {
      console.error('[PAWS Frontend Demo] request failed', path, error);
      return toResponse({ status: 503, jsonBody: { error: { code: 'SERVICE_UNAVAILABLE', message: 'The Frontend Demo service could not complete this request.' } } });
    }
  }

  root.fetch = demoFetch;
  root.UCVM_PAWS_DEMO_API = Object.freeze({ store, reset: () => store.reset(),
    backend: 'browser-memory', authoritative: false,
    isReadOnlyAdministrator: require('./administrator-access').isReadOnlyAdministrator,
    testingOnly: require('./testing-only.js').createTestingOnly(store, () => root.firebase?.auth?.().currentUser?.uid),
    async officeWorkbook(table, academicYear) {
      await ensureExcel();
      return require('../../server/src/reports/report-export').renderReportExport([table], { format: 'xlsx', academicYear });
    }
  });
  // "Reset demo data" (UCVM_PAGES_DEMO.reset in pages-demo-runtime.js) calls
  // UCVM_PAWS_DEMO_API.reset, so the PAWS tables are cleared with the rest.
})(typeof window !== 'undefined' ? window : null);
