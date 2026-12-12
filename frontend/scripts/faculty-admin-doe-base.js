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
        const rows = data.categories.map(c => `<tr data-category="${esc(c.categoryCode)}"><td>${esc(c.label)}</td><td>${annualLabel(c.annual)}</td><td>${c.asOfDoe === null ? '<span class="p4-base-missing">None</span>' : esc(pct(c.asOfDoe))}</td><td>${c.entries.length ? c.entries.map(e => `<div class="p4-base-entry" data-allocation-id="${esc(e.allocationId)}"><span>${esc(pct(e.allocationDoe))} · ${esc(e.effectiveFrom)} → ${esc(e.effectiveTo)}</span> <span class="p4-base-ref">${esc(e.documentReference)}${e.attachmentUrl ? ` · <a href="${esc(e.attachmentUrl)}" target="_blank" rel="noopener noreferrer">document</a>` : ''}${e.notes ? ` · ${esc(e.notes)}` : ''}</span>${editable ? ' <button type="button" class="btn btn-small" data-base-remove>Remove</button>' : ''}</div>`).join('') : '<span class="p4-base-missing">No recorded value</span>'}</td></tr>`).join('');
        const options = data.categories.map(c => `<option value="${esc(c.categoryCode)}">${esc(c.label)}</option>`).join('');
        body().innerHTML = `<p class="aux-note">The Faculty member's official base allocation by category. Each value has effective dates and a document reference. Annual values are weighted by calendar days (${esc(data.yearStart)} to ${esc(data.yearEnd)}); a category without values for every day is Incomplete, never zero.${editable ? '' : readOnly ? (data.canEdit ? ' To change a value, open <strong>Edit Faculty</strong>.' : ' <strong>View only</strong> · only Developer and Owner / ADFA General can edit base DOE.') : ' <strong>View only</strong> · only Developer and Owner / ADFA General can edit base DOE.'}</p>
          <p class="p4-base-target" role="status">${target}</p>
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
          status(error.code === 'BASE_DOE_CHANGED' ? 'Base DOE changed since this page loaded. Reopen Edit Faculty and try again.' : (error.message || 'Base DOE could not be saved.'), true);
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
    return Object.freeze({ mount, view });
  }
  window.UCVM_FACULTY_DOE_BASE = Object.freeze({ create });
})();
