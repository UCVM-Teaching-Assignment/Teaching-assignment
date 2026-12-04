// AD-01: Base DOE allocations in Edit Faculty.
// Shows every category's dated base values, the calendar-day weighted annual
// base, the value in effect on a chosen date, and the annual Teaching target.
// Developer and Owner / ADFA General may add or remove dated values; every
// change needs a document reference. Administrator / ADFA Regular view only.
(() => {
  'use strict';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[c]));
  const text = value => String(value ?? '').trim();
  const pct = value => value === null || value === undefined ? '' : `${Number(value).toFixed(2)}%`;
  function annualLabel(annual) {
    if (!annual || annual.missing) return '<span class="p4-base-missing">Missing</span>';
    if (!annual.complete) return `<span class="p4-base-missing">Incomplete · covers ${esc(annual.coveredDays)} of ${esc(annual.totalDays)} days</span>`;
    return esc(pct(annual.value));
  }
  function create({ api, academicYear, onSaved = () => {}, canWrite = () => false } = {}) {
    function shell(id, extraClass, year) {
      const section = document.createElement('section');
      section.id = id; section.className = extraClass + ' p4-doe-base-section';
      section.innerHTML = `<div class="section-title">Base DOE allocations · ${esc(year)}</div><div class="p4-base-body"><div class="empty">Loading base DOE…</div></div>`;
      return section;
    }
    // Editor inside Edit Faculty (Developer and Owner / ADFA General may edit).
    function mount(form, faculty) {
      form.querySelector('#p4-doe-base-section')?.remove();
      const year = text(academicYear()), facultyId = text(faculty.facultyId);
      const section = shell('p4-doe-base-section', 'p4-doe-edit-section', year);
      const before = form.querySelector('#p4-doe-edit-section') || form.querySelector('.form-actions');
      if (before) form.insertBefore(section, before); else form.appendChild(section);
      attach({ section, root: form, year, facultyId, readOnly: false, isCurrent: () => text(form.dataset.facultyId).toLowerCase() === facultyId.toLowerCase() });
    }
    // Read-only view in the Faculty profile, for every administrator role.
    function view(host, faculty) {
      if (!host) return;
      host.querySelector('#faculty-base-doe-view')?.remove();
      const year = text(academicYear()), facultyId = text(faculty.facultyId);
      const section = shell('faculty-base-doe-view', 'section wide', year);
      host.appendChild(section);
      attach({ section, root: host, year, facultyId, readOnly: true, isCurrent: () => true });
    }
    function attach({ section, root, year, facultyId, readOnly, isCurrent }) {
      let data = null, asOf = '', disposed = false;
      const current = () => !disposed && section.isConnected && isCurrent();
      const body = () => section.querySelector('.p4-base-body');
      const status = (message, error = false) => { const node = section.querySelector('.p4-base-status'); if (node) { node.textContent = message; node.classList.toggle('error', error); } };
      // Enter inside this section must not submit the Edit Faculty form.
      section.addEventListener('keydown', event => { if (event.key === 'Enter' && event.target.matches('input')) event.preventDefault(); });

      function render() {
        const editable = !readOnly && data.canEdit === true && canWrite();
        const t = data.teachingTarget || {};
        const target = t.overrideDoe !== null && t.overrideDoe !== undefined
          ? `Annual Teaching target <strong>${esc(pct(t.effectiveTargetDoe))}</strong> · Office override${t.overrideReason ? ` (${esc(t.overrideReason)})` : ''}. Teaching base ${t.annualBaseDoe === null ? 'is incomplete' : esc(pct(t.annualBaseDoe))}.`
          : t.annualBaseDoe === null ? 'Annual Teaching target <strong>Needs Review</strong> · the Teaching base does not cover the whole year.'
          : `Annual Teaching target <strong>${esc(pct(t.effectiveTargetDoe))}</strong> = Teaching base (no Office override).`;
        const rowFor = c => `<tr data-category="${esc(c.categoryCode)}"><td>${esc(c.label)}</td><td>${annualLabel(c.annual)}</td><td>${c.asOfDoe === null ? '<span class="p4-base-missing">None</span>' : esc(pct(c.asOfDoe))}</td><td>${c.entries.length ? c.entries.map(e => `<div class="p4-base-entry" data-allocation-id="${esc(e.allocationId)}"><span>${esc(pct(e.allocationDoe))} · ${esc(e.effectiveFrom)} → ${esc(e.effectiveTo)}</span> <span class="p4-base-ref">${esc(e.documentReference)}${e.attachmentUrl ? ` · <a href="${esc(e.attachmentUrl)}" target="_blank" rel="noopener noreferrer">document</a>` : ''}${e.notes ? ` · ${esc(e.notes)}` : ''}</span>${editable ? ' <button type="button" class="btn btn-small" data-base-remove>Remove</button>' : ''}</div>`).join('') : '<span class="p4-base-missing">No recorded value</span>'}</td></tr>`;
        const cat = code => data.categories.find(c => c.categoryCode === code);
        const subs = data.categories.filter(c => c.categoryCode !== 'teaching' && c.categoryCode !== 'research' && c.categoryCode !== 'service_admin');
        const legacy = new Set(data.legacyAdditive || []);
        const sum = data.summary || { flags: [] };
        const rows = [rowFor(cat('teaching')),
          `<tr class="p4-base-group"><td colspan="4">Teaching breakdown · part of Teaching, not added to the total${data.summary?.teachingBreakdownDoe !== null && data.summary?.teachingBreakdownDoe !== undefined ? ` (recorded ${esc(pct(data.summary.teachingBreakdownDoe))})` : ''}</td></tr>`,
          ...subs.map(c => rowFor(c).replace('<tr data-category=', '<tr class="p4-base-sub" data-category=').replace(`<td>${esc(c.label)}</td>`, `<td>↳ ${esc(c.label)}${legacy.has(c.categoryCode) ? ' <span class="p4-base-ref">(imported as additive)</span>' : ''}</td>`).replace('<span class="p4-base-missing">Missing</span>', '<span class="p4-base-ref">Not broken down</span>').replace('<span class="p4-base-missing">No recorded value</span>', '<span class="p4-base-ref">—</span>').replace('<span class="p4-base-missing">None</span>', '<span class="p4-base-ref">—</span>')),
          rowFor(cat('research')), rowFor(cat('service_admin')),
          `<tr class="p4-base-total"><td>Total base DOE</td><td>${sum.totalDoe === null || sum.totalDoe === undefined ? '<span class="p4-base-missing">Not available</span>' : esc(pct(sum.totalDoe))}</td><td colspan="2">FTE ${esc(data.fte ?? 'not recorded')} × 100 = ${sum.expectedDoe === null || sum.expectedDoe === undefined ? '—' : esc(pct(sum.expectedDoe))} · Teaching + Research + Service</td></tr>`].join('');
        const flags = sum.flags?.length ? `<div class="warn-box p4-base-flags" role="alert"><strong>Check base DOE:</strong><ul>${sum.flags.map(f => `<li>${esc(f.message)}</li>`).join('')}</ul></div>` : '';
        const conf = data.confirmation || {}, sug = conf.suggestion;
        const valuesText = values => Object.entries(values || {}).map(([code, v]) => `${esc(cat(code)?.label || code)} ${esc(pct(v))}`).join(' · ') || 'none';
        const confirmBlock = conf.status === 'confirmed' || conf.status === 'modified'
          ? `<p class="p4-base-confirm-state"><span class="p4-base-pill ${conf.status === 'confirmed' ? 'ok' : 'warn'}">${conf.status === 'confirmed' ? 'Confirmed' : 'Confirmed, then edited'}</span> Same as ${esc(conf.sourceAcademicYear)} · confirmed by ${esc(conf.confirmedByName || conf.confirmedBy)} on ${esc(String(conf.confirmedAtUtc || '').slice(0, 10))} · ${esc(conf.reference)}</p>`
          : conf.status === 'not_confirmed' ? `<div class="p4-base-confirm"><p class="p4-base-confirm-state"><span class="p4-base-pill warn">Not Confirmed</span> No base DOE is recorded for ${esc(data.academicYear)} yet.</p>${sug && !(sug.reasons || []).some(r => r.code === 'NO_PREVIOUS_VALUES') ? `<p class="aux-note">Suggested from ${esc(sug.sourceAcademicYear)} (value on ${esc(sug.valueDate)}), read-only: ${valuesText(sug.values)}. Office overrides and amendment dates are not carried.</p>${sug.eligible ? (!readOnly && data.canEdit === true && canWrite() ? `<div class="p4-base-confirm-row"><label class="field p4-base-wide"><span class="field-label">Reference · required</span><input class="input" maxlength="512" data-base-confirm-ref value="Confirmed same as ${esc(sug.sourceAcademicYear)}"></label><button type="button" class="btn btn-primary" data-base-confirm>Confirm same as ${esc(sug.sourceAcademicYear)}</button></div><p class="aux-note">If the values differ, record them below instead. Confirming is not publishing.</p>` : '') : `<div class="warn-box"><strong>Cannot confirm as is:</strong><ul>${(sug.reasons || []).map(r => `<li>${esc(r.message)}</li>`).join('')}</ul></div>`}` : `<p class="aux-note">There is no ${esc(sug?.sourceAcademicYear || 'previous-year')} base DOE to suggest; record the values below.</p>`}</div>`
          : '';
        const options = [cat('teaching'), cat('research'), cat('service_admin'), ...subs].map(c => `<option value="${esc(c.categoryCode)}">${subs.includes(c) ? 'Teaching › ' : ''}${esc(c.label)}</option>`).join('');
        body().innerHTML = `<p class="aux-note">The Faculty member's official base allocation by category. Each value has effective dates and a document reference. Annual values are weighted by calendar days (${esc(data.yearStart)} to ${esc(data.yearEnd)}); a category without values for every day is Incomplete, never zero.${editable ? '' : readOnly ? (data.canEdit ? ' To change a value, open <strong>Edit Faculty</strong>.' : ' <strong>View only</strong> · only Developer and Owner / ADFA General can edit base DOE.') : ' <strong>View only</strong> · only Developer and Owner / ADFA General can edit base DOE.'}</p>
          ${confirmBlock}
          <p class="p4-base-target" role="status">${target}</p>
          ${flags}
          <label class="field p4-base-asof"><span class="field-label">In effect on</span><input type="date" class="input" data-base-asof min="${esc(data.yearStart)}" max="${esc(data.yearEnd)}" value="${esc(data.asOf)}"></label>
          <div class="table-scroll"><table class="doe-breakdown-table p4-base-table"><thead><tr><th>Category</th><th>Annual base</th><th>In effect on ${esc(data.asOf)}</th><th>Dated values · document reference</th></tr></thead><tbody>${rows}</tbody></table></div>
          ${editable ? `<div class="p4-doe-new p4-base-new"><h4>Record a base DOE value</h4><p class="aux-note">The new value applies only to its own dates. Values already recorded for other dates are kept; for example, a contract amendment effective January 1 ends the earlier value on December 31.</p>
            <div class="p4-base-fields">
              <label class="field"><span class="field-label">Category</span><select class="select" data-base-field="categoryCode">${options}</select></label>
              <label class="field"><span class="field-label">DOE %</span><input class="input" type="number" min="0" max="100" step="any" data-base-field="allocationDoe" placeholder="0 to 100"></label>
              <label class="field"><span class="field-label">Effective from</span><input class="input" type="date" data-base-field="effectiveFrom" min="${esc(data.yearStart)}" max="${esc(data.yearEnd)}" value="${esc(data.yearStart)}"></label>
              <label class="field"><span class="field-label">Effective to</span><input class="input" type="date" data-base-field="effectiveTo" min="${esc(data.yearStart)}" max="${esc(data.yearEnd)}" value="${esc(data.yearEnd)}"></label>
              <label class="field p4-base-wide"><span class="field-label">Document reference · required</span><input class="input" maxlength="512" data-base-field="documentReference" placeholder="e.g. Contract amendment 2026-031, signed 2026-12-15"></label>
              <label class="field p4-base-wide"><span class="field-label">Link to document · optional</span><input class="input" type="url" maxlength="1024" data-base-field="attachmentUrl" placeholder="https://…"></label>
              <label class="field p4-base-wide"><span class="field-label">Notes · optional</span><input class="input" maxlength="1000" data-base-field="notes"></label>
            </div>
            <div class="p4-doe-row-footer"><span class="toolbar-note p4-base-status" role="status" aria-live="polite"></span><button type="button" class="btn btn-primary" data-base-save>Save base DOE</button></div></div>`
          : '<p class="toolbar-note p4-base-status" role="status" aria-live="polite"></p>'}`;
      }

      async function load() {
        try {
          const result = await api.doeBaseAllocations(facultyId, { academicYear: year, ...(asOf ? { asOf } : {}) });
          if (!current()) return;
          data = result; render();
        } catch (error) {
          if (current()) body().innerHTML = `<div class="warn-box" role="alert">${esc(error.code === 'ROLE_DENIED' || error.status === 403 ? 'Base DOE is available to administrators only.' : (error.message || 'Base DOE could not be loaded.'))}</div>`;
        }
      }
      async function apply(work, success) {
        section.querySelectorAll('button').forEach(b => { b.disabled = true; });
        try {
          const result = await work();
          if (!current()) return;
          data = result; render(); status(success);
          await onSaved(facultyId);
        } catch (error) {
          if (!current()) return;
          section.querySelectorAll('button').forEach(b => { b.disabled = false; });
          status(error.code === 'BASE_DOE_CHANGED' ? 'Base DOE changed since this page loaded. Reopen Edit Faculty and try again.' : error.code === 'BASE_DOE_ALREADY_RECORDED' ? 'Base DOE is already recorded for this year. Edit the values instead.' : (error.message || 'Base DOE could not be saved.'), true);
        }
      }

      section.addEventListener('change', event => {
        if (event.target.matches('[data-base-asof]') && data) { asOf = event.target.value; load(); }
      });
      section.addEventListener('click', event => {
        const save = event.target.closest('[data-base-save]');
        if (save) {
          const field = name => section.querySelector(`[data-base-field="${name}"]`)?.value ?? '';
          const change = { categoryCode: field('categoryCode'), allocationDoe: field('allocationDoe'), effectiveFrom: field('effectiveFrom'), effectiveTo: field('effectiveTo'), documentReference: field('documentReference'), attachmentUrl: field('attachmentUrl'), notes: field('notes') };
          if (text(change.allocationDoe) === '') { status('Enter the DOE %. Use 0 for an explicit zero.', true); return; }
          if (text(change.documentReference).length < 3) { status('A document reference is required.', true); return; }
          apply(() => api.saveDoeBaseAllocation(facultyId, { academicYear: year, expectedVersion: data.versionToken, change }), 'Base DOE saved.');
          return;
        }
        const confirmButton = event.target.closest('[data-base-confirm]');
        if (confirmButton) {
          const reference = section.querySelector('[data-base-confirm-ref]')?.value || '';
          if (text(reference).length < 3) { status('A reference is required to confirm.', true); return; }
          apply(() => api.confirmDoeBaseAllocation(facultyId, { academicYear: year, expectedVersion: data.versionToken, reference }), `Confirmed same as ${data.confirmation?.suggestion?.sourceAcademicYear || 'last year'}.`);
          return;
        }
        const remove = event.target.closest('[data-base-remove]');
        if (remove) {
          const entry = remove.closest('[data-allocation-id]');
          if (entry.querySelector('.p4-base-remove-confirm')) return;
          entry.insertAdjacentHTML('beforeend', '<div class="p4-base-remove-confirm"><input class="input" maxlength="512" data-base-remove-ref placeholder="Document reference for removing this value"> <button type="button" class="btn btn-small" data-base-remove-confirm>Confirm remove</button> <button type="button" class="btn btn-small" data-base-remove-cancel>Cancel</button></div>');
          entry.querySelector('[data-base-remove-ref]').focus();
          return;
        }
        if (event.target.closest('[data-base-remove-cancel]')) { event.target.closest('.p4-base-remove-confirm').remove(); return; }
        const confirm = event.target.closest('[data-base-remove-confirm]');
        if (confirm) {
          const entry = confirm.closest('[data-allocation-id]'), reference = entry.querySelector('[data-base-remove-ref]').value;
          if (text(reference).length < 3) { status('A document reference is required to remove a value.', true); return; }
          apply(() => api.removeDoeBaseAllocation(facultyId, entry.dataset.allocationId, { academicYear: year, expectedVersion: data.versionToken, documentReference: reference }), 'Base DOE value removed. Its dates are now uncovered.');
        }
      });
      const observer = new MutationObserver(() => { if (!section.isConnected) { disposed = true; observer.disconnect(); } });
      observer.observe(root, { childList: true, subtree: true });
      load();
    }
    // AD-02: bulk "same as last year" confirmation for the selected year, with a
    // preview. Only records with nothing recorded yet and a complete, valid
    // previous year can be selected. Developer and Owner / ADFA General only.
    let lastBulk = { year: '', message: '', error: false };
    function mountBulk(outer) {
      if (!outer) return;
      const year = text(academicYear());
      // A fresh element per mount, so listeners never stack when the overview reloads.
      const host = document.createElement('div');
      outer.replaceChildren(host);
      let preview = null, busy = false, message = lastBulk.year === year ? lastBulk.message : '', messageError = lastBulk.year === year && lastBulk.error;
      const selected = new Set();
      const short = values => ['teaching', 'research', 'service_admin'].map(code => values?.[code] === undefined ? `${code === 'service_admin' ? 'S' : code[0].toUpperCase()} —` : `${code === 'service_admin' ? 'S' : code[0].toUpperCase()} ${Number(values[code]).toFixed(0)}`).join(' · ');
      const statusLabel = s => ({ not_confirmed: 'Not Confirmed', confirmed: 'Confirmed', modified: 'Confirmed, then edited', entered: 'Recorded directly' }[s] || s);
      function render() {
        const rows = preview.faculty || [];
        // Nothing to confirm from: hide the panel (for example the first year).
        if (!rows.some(r => r.status === 'not_confirmed' && !(r.reasons || []).some(x => x.code === 'NO_PREVIOUS_VALUES'))) { host.innerHTML = ''; return; }
        const editable = preview.canEdit === true && canWrite();
        const eligible = rows.filter(r => r.eligible);
        host.innerHTML = `<section class="section wide p4-doe-base-section p4-base-bulk"><div class="section-title">Base DOE · confirm same as ${esc(preview.sourceAcademicYear)} for ${esc(year)}</div>
          <p class="aux-note">Each category's value on the last day of ${esc(preview.sourceAcademicYear)} applies for the whole of ${esc(year)}. Office overrides and amendment dates are not carried. Records already entered, incomplete or invalid are excluded. Confirming is not publishing.${editable ? '' : ' <strong>View only</strong> · only Developer and Owner / ADFA General can confirm.'}</p>
          <div class="table-scroll"><table class="doe-breakdown-table"><thead><tr>${editable ? '<th><span class="sr-only">Select</span></th>' : ''}<th>Faculty</th><th>${esc(year)} status</th><th>${esc(preview.sourceAcademicYear)} year-end (T · R · S)</th><th>Total / FTE × 100</th><th>Note</th></tr></thead><tbody>
          ${rows.map(r => `<tr data-bulk-faculty="${esc(r.facultyId)}">${editable ? `<td><input type="checkbox" data-bulk-select aria-label="Select ${esc(r.displayName)}" ${r.eligible ? '' : 'disabled'} ${selected.has(r.facultyId) ? 'checked' : ''}></td>` : ''}<td>${esc(r.displayName)}</td><td><span class="p4-base-pill ${r.status === 'confirmed' ? 'ok' : r.status === 'not_confirmed' ? 'warn' : ''}">${esc(statusLabel(r.status))}</span></td><td>${esc(short(r.values))}</td><td>${r.totalDoe === null || r.totalDoe === undefined ? '—' : esc(Number(r.totalDoe).toFixed(2))} / ${r.expectedDoe === null || r.expectedDoe === undefined ? '—' : esc(Number(r.expectedDoe).toFixed(2))}</td><td>${r.eligible ? 'Ready to confirm' : esc((r.reasons || []).map(x => x.message).join(' '))}</td></tr>`).join('')}
          </tbody></table></div>
          ${editable ? `<div class="p4-base-confirm-row"><button type="button" class="btn" data-bulk-all ${eligible.length && !busy ? '' : 'disabled'}>Select all ready (${eligible.length})</button><label class="field p4-base-wide"><span class="field-label">Reference · required</span><input class="input" maxlength="512" data-bulk-ref value="Confirmed same as ${esc(preview.sourceAcademicYear)}"></label><button type="button" class="btn btn-primary" data-bulk-confirm ${selected.size && !busy ? '' : 'disabled'}>Confirm selected (${selected.size})</button></div>` : ''}
          <p class="toolbar-note p4-base-status ${messageError ? 'error' : ''}" role="status" aria-live="polite">${esc(message)}</p></section>`;
      }
      async function load() {
        try { preview = await api.doeBaseConfirmationPreview({ academicYear: year }); if (!host.isConnected) return; for (const id of [...selected]) if (!preview.faculty.some(r => r.facultyId === id && r.eligible)) selected.delete(id); render(); }
        catch (error) { if (error.status === 403 || error.status === 501) host.innerHTML = ''; else host.innerHTML = `<div class="warn-box" role="alert">${esc(error.message || 'Base DOE confirmation could not be loaded.')}</div>`; }
      }
      host.addEventListener('change', event => {
        const box = event.target.closest('[data-bulk-select]'); if (!box) return;
        const id = box.closest('[data-bulk-faculty]').dataset.bulkFaculty;
        if (box.checked) selected.add(id); else selected.delete(id);
        const ref = host.querySelector('[data-bulk-ref]')?.value; render(); if (ref !== undefined) host.querySelector('[data-bulk-ref]').value = ref;
      });
      host.addEventListener('click', async event => {
        if (event.target.closest('[data-bulk-all]')) { const ref = host.querySelector('[data-bulk-ref]')?.value; preview.faculty.filter(r => r.eligible).forEach(r => selected.add(r.facultyId)); render(); host.querySelector('[data-bulk-ref]').value = ref; return; }
        if (!event.target.closest('[data-bulk-confirm]') || busy) return;
        const reference = host.querySelector('[data-bulk-ref]')?.value || '';
        if (text(reference).length < 3) { message = 'A reference is required to confirm.'; messageError = true; render(); return; }
        busy = true; message = 'Confirming…'; messageError = false; render(); host.querySelector('[data-bulk-ref]').value = reference;
        try {
          const faculty = preview.faculty.filter(r => selected.has(r.facultyId)).map(r => ({ facultyId: r.facultyId, expectedVersion: r.versionToken }));
          const result = await api.confirmDoeBaseAllocations({ academicYear: year, reference, faculty });
          preview = result.preview || preview; selected.clear();
          message = `Confirmed ${result.confirmed.length}.` + (result.skipped.length ? ` Skipped ${result.skipped.length}: ${result.skipped.map(x => x.message).join(' ')}` : '');
          messageError = result.skipped.length > 0;
          lastBulk = { year, message, error: messageError };
          busy = false; render();
          await onSaved(null);
          return;
        } catch (error) { message = error.message || 'Base DOE could not be confirmed.'; messageError = true; }
        busy = false; render();
      });
      load();
    }
    return Object.freeze({ mount, view, mountBulk });
  }
  window.UCVM_FACULTY_DOE_BASE = Object.freeze({ create });
})();
