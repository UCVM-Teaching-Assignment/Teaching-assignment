'use strict';

// AD-01: Faculty base DOE allocations by academic year and category.
//
// View: every administrator role (Developer, Owner / ADFA General,
// Administrator / ADFA Regular). Edit: Developer and Owner / ADFA General only
// (isGeneralRole). Every change needs a document reference and is audited with
// the category timeline before and after. Teaching Assignments are never read
// or written here.
//
// The annual Teaching base (calendar-day weighted) becomes the Faculty DOE
// target's ContractTeachingDoe. A whole-year Office override still replaces the
// effective Teaching target; when the base does not cover the whole year the
// target has no base (Needs Review) unless an override is set.

const { randomUUID } = require('node:crypto');
const { InvalidAcademicYearError, resolveAcademicYear } = require('../data/academic-year');
const { isAdministratorRole, isGeneralRole } = require('../auth/role-policy');
const policy = require('../../../frontend/scripts/doe-base-allocation-policy.js');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = value => String(value ?? '').trim();
const doeError = (code, message, status = 422, details) => Object.assign(new Error(message), { code, status, ...(details ? { details } : {}) });

function createDoeBaseAllocationService({ repository, idFactory = randomUUID, clock = () => new Date() } = {}) {
  if (!repository?.getFacultyBaseAllocations || !repository?.saveFacultyBaseAllocations) throw new TypeError('DOE base allocation repository is required.');

  function year(value) {
    try { return resolveAcademicYear(value); }
    catch (error) { if (error instanceof InvalidAcademicYearError) throw doeError('INVALID_ACADEMIC_YEAR', 'A valid Academic Year is required.', 400); throw error; }
  }
  function faculty(value) {
    const id = text(value);
    if (!UUID.test(id)) throw doeError('BASE_DOE_INVALID', 'A valid Faculty ID is required.', 400);
    return id;
  }
  async function load(facultyId, academicYear) {
    const source = await repository.getFacultyBaseAllocations(facultyId, academicYear);
    if (!source) throw doeError('FACULTY_NOT_FOUND', 'Faculty record was not found.', 404);
    return { rows: Array.isArray(source.rows) ? source.rows : [], target: source.target || null, fte: source.fte ?? null, displayName: source.displayName || '', confirmation: source.confirmation || null };
  }

  // AD-02: confirmation state for one Faculty member and year.
  //   not_confirmed: nothing recorded yet; confirmed: copied from the previous
  //   year and unchanged since; modified: confirmed, then edited; entered:
  //   values recorded directly (no confirmation).
  function confirmationState(rows, confirmation) {
    const active = rows.filter(r => r.active !== false);
    if (confirmation) return policy.versionToken(active) === confirmation.versionToken ? 'confirmed' : 'modified';
    return active.length ? 'entered' : 'not_confirmed';
  }
  const legacyAdditiveCodes = rows => [...new Set(rows.filter(r => r.active !== false && r.legacyAdditive === true && policy.SUB_CODES.includes(r.categoryCode)).map(r => r.categoryCode))];
  // Read-only suggestion from the previous academic year: each category's
  // value on its last day (amendment dates and Office overrides are not
  // carried), and whether it may be confirmed as is.
  async function suggestion(facultyId, academicYear, fte) {
    const sourceAcademicYear = policy.previousYear(academicYear);
    const previous = await repository.getFacultyBaseAllocations(facultyId, sourceAcademicYear);
    const prevRows = (previous?.rows || []).filter(r => r.active !== false);
    const valueDate = policy.yearBounds(sourceAcademicYear).end;
    const values = policy.yearEndValues(prevRows, sourceAcademicYear);
    // Match the row that supplied the year-end value, not any earlier row.
    const legacyAdditive = policy.SUB_CODES.filter(code => prevRows.find(row => row.categoryCode === code && row.effectiveFrom <= valueDate && row.effectiveTo >= valueDate)?.legacyAdditive === true);
    const summary = policy.summarize(values, fte, { legacyAdditive });
    const reasons = Object.keys(values).length ? summary.flags : [{ code: 'NO_PREVIOUS_VALUES', category: null, message: `No base DOE is recorded for ${sourceAcademicYear}.` }];
    return { sourceAcademicYear, valueDate, values, legacyAdditive, totalDoe: summary.totalDoe, expectedDoe: summary.expectedDoe, eligible: reasons.length === 0, reasons };
  }

  function view({ facultyId, academicYear, rows, target, asOf, canEdit, fte = null, displayName = '', confirmation = null, suggested = null }) {
    const bounds = policy.yearBounds(academicYear);
    const active = rows.filter(row => row.active !== false);
    const today = new Date().toISOString().slice(0, 10);
    const date = policy.validDate(asOf) ? asOf : (today >= bounds.start && today <= bounds.end ? today : bounds.start);
    const categories = policy.CATEGORIES.map(({ code, label }) => {
      const entries = active.filter(row => row.categoryCode === code).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
      return { categoryCode: code, label, annual: policy.annualBase(entries, academicYear), asOfDoe: policy.valueOn(entries, date), entries: entries.map(row => ({ ...row })) };
    });
    const teachingAnnual = categories[0].annual;
    const summary = policy.summarize(Object.fromEntries(categories.map(c => [c.categoryCode, c.annual])), fte, { legacyAdditive: legacyAdditiveCodes(active) });
    const status = confirmationState(rows, confirmation);
    const overrideDoe = target?.overrideDoe ?? null;
    return {
      facultyId, academicYear, yearStart: bounds.start, yearEnd: bounds.end, totalDays: bounds.days, asOf: date,
      versionToken: policy.versionToken(active), canEdit, displayName, fte,
      categories, summary, legacyAdditive: legacyAdditiveCodes(active),
      confirmation: { status, ...(confirmation ? { confirmedBy: confirmation.confirmedBy, confirmedByName: confirmation.confirmedByName || '', confirmedAtUtc: confirmation.confirmedAtUtc, sourceAcademicYear: confirmation.sourceAcademicYear, reference: confirmation.reference } : {}), suggestion: suggested },
      teachingTarget: {
        annualBaseDoe: teachingAnnual.value, overrideDoe,
        overrideReason: target?.overrideReason || null,
        effectiveTargetDoe: overrideDoe ?? teachingAnnual.value,
        source: overrideDoe !== null ? 'approved_override' : (teachingAnnual.complete ? 'base_allocation' : 'needs_review')
      }
    };
  }

  function assertCanView(actor) {
    if (!isAdministratorRole(text(actor?.role))) throw doeError('FORBIDDEN', 'This account cannot view Faculty base DOE.', 403);
  }
  function assertCanEdit(actor) {
    if (!isGeneralRole(text(actor?.role))) throw doeError('FORBIDDEN', 'Only Developer and Owner / ADFA General can edit Faculty base DOE.', 403);
  }

  async function list({ actor = {}, facultyId, academicYear, asOf } = {}) {
    assertCanView(actor);
    const id = faculty(facultyId), y = year(academicYear);
    const { rows, target, fte, displayName, confirmation } = await load(id, y);
    const suggested = confirmationState(rows, confirmation) === 'not_confirmed' ? await suggestion(id, y, fte) : null;
    return view({ facultyId: id, academicYear: y, rows, target, asOf: text(asOf), canEdit: isGeneralRole(text(actor.role)), fte, displayName, confirmation, suggested });
  }

  async function commit({ actor, id, y, rows, target, nextRows, categoryCode, action, documentReference, extra = {}, confirmation }) {
    const inScope = r => r.active !== false && (categoryCode === 'all' || r.categoryCode === categoryCode);
    const before = rows.filter(inScope);
    const after = nextRows.filter(inScope);
    const changedAt = (() => { const now = clock(); return now instanceof Date ? now.toISOString() : String(now); })();
    let teachingTarget = null;
    if (categoryCode === 'teaching' || categoryCode === 'all') {
      const annual = policy.annualBase(after.filter(r => r.categoryCode === 'teaching'), y);
      const overrideDoe = target?.overrideDoe ?? null;
      teachingTarget = { facultyId: id, academicYear: y, contractTeachingDoe: annual.value, effectiveTargetDoe: overrideDoe ?? annual.value, source: overrideDoe !== null ? 'approved_override' : (annual.complete ? 'base_allocation' : 'needs_review') };
    }
    const auditRecord = {
      auditEventId: idFactory(), academicYear: y, action, entityType: 'faculty_doe_base_allocation', entityId: `${id}--${y}--${categoryCode}`,
      facultyId: id, categoryCode, documentReference, actorUid: text(actor.uid), before, after, changedAt, ...extra
    };
    await repository.saveFacultyBaseAllocations({ facultyId: id, academicYear: y, rows: nextRows, teachingTarget, auditRecord, ...(confirmation !== undefined ? { confirmation } : {}) });
  }

  function checkVersion(rows, expectedVersion) {
    if (!/^[0-9a-f]{16}$/i.test(text(expectedVersion))) throw doeError('BASE_DOE_CHANGED', 'Reload the base DOE before saving.', 409);
    if (policy.versionToken(rows.filter(r => r.active !== false)) !== text(expectedVersion).toLowerCase()) throw doeError('BASE_DOE_CHANGED', 'Base DOE changed since this page loaded. Reload and try again.', 409);
  }

  // Adds a dated value. Earlier/later values of the same category are trimmed,
  // split or superseded around it (see planChange); nothing is deleted.
  async function save({ actor = {}, facultyId, academicYear, expectedVersion, change = {} } = {}) {
    assertCanEdit(actor);
    const id = faculty(facultyId), y = year(academicYear);
    const { errors, change: clean } = policy.validateChange(change, y);
    if (errors.length) throw doeError('BASE_DOE_INVALID', errors.join(' '), 422, errors);
    const { rows, target } = await load(id, y);
    checkVersion(rows, expectedVersion);
    const changedAt = (() => { const now = clock(); return now instanceof Date ? now.toISOString() : String(now); })();
    const next = rows.map(r => ({ ...r }));
    const find = allocationId => next.find(r => r.allocationId === allocationId);
    for (const op of policy.planChange(next, clean)) {
      if (op.type === 'trim') Object.assign(find(op.allocationId), { effectiveFrom: op.effectiveFrom, effectiveTo: op.effectiveTo, updatedAtUtc: changedAt, updatedBy: text(actor.uid) });
      else if (op.type === 'supersede') Object.assign(find(op.allocationId), { active: false, supersededAtUtc: changedAt, updatedBy: text(actor.uid) });
      else if (op.type === 'continue') {
        const from = find(op.fromAllocationId);
        next.push({ ...from, allocationId: idFactory(), effectiveFrom: op.effectiveFrom, effectiveTo: op.effectiveTo, continuedFromAllocationId: from.allocationId, createdAtUtc: changedAt, updatedAtUtc: changedAt, createdBy: text(actor.uid) });
      }
    }
    next.push({ allocationId: idFactory(), facultyId: id, academicYear: y, ...clean, active: true, createdAtUtc: changedAt, updatedAtUtc: changedAt, createdBy: text(actor.uid) });
    await commit({ actor, id, y, rows, target, nextRows: next, categoryCode: clean.categoryCode, action: 'faculty_doe_base_allocation_saved', documentReference: clean.documentReference });
    return list({ actor, facultyId: id, academicYear: y });
  }

  // Ends one dated value (it stays in the history as inactive). The days it
  // covered become uncovered, so the annual base for that category is
  // Incomplete until another value is recorded.
  async function remove({ actor = {}, facultyId, academicYear, expectedVersion, allocationId, documentReference } = {}) {
    assertCanEdit(actor);
    const id = faculty(facultyId), y = year(academicYear), reference = text(documentReference);
    if (reference.length < 3 || reference.length > 512) throw doeError('BASE_DOE_INVALID', 'A document reference is required to remove a base DOE value.', 422);
    const { rows, target } = await load(id, y);
    checkVersion(rows, expectedVersion);
    const row = rows.find(r => r.allocationId === text(allocationId) && r.active !== false);
    if (!row) throw doeError('BASE_DOE_NOT_FOUND', 'That base DOE value was not found.', 404);
    const changedAt = (() => { const now = clock(); return now instanceof Date ? now.toISOString() : String(now); })();
    const next = rows.map(r => r.allocationId === row.allocationId ? { ...r, active: false, removedAtUtc: changedAt, removedBy: text(actor.uid), removalDocumentReference: reference } : { ...r });
    await commit({ actor, id, y, rows, target, nextRows: next, categoryCode: row.categoryCode, action: 'faculty_doe_base_allocation_removed', documentReference: reference });
    return list({ actor, facultyId: id, academicYear: y });
  }

  // AD-02: "Same as last year". Copies each category's value on the last day
  // of the previous academic year into this year, for the whole year, and
  // records who confirmed it, when, from which year and with which reference.
  // Only for a year with nothing recorded yet; otherwise the values are edited.
  // Office overrides are not carried. Confirmation is not publication.
  async function confirm({ actor = {}, facultyId, academicYear, expectedVersion, reference } = {}) {
    assertCanEdit(actor);
    const id = faculty(facultyId), y = year(academicYear), ref = text(reference);
    if (ref.length < 3 || ref.length > 512) throw doeError('BASE_DOE_INVALID', 'A reference is required to confirm base DOE.', 422);
    const { rows, target, fte, confirmation } = await load(id, y);
    checkVersion(rows, expectedVersion);
    if (confirmationState(rows, confirmation) !== 'not_confirmed') throw doeError('BASE_DOE_ALREADY_RECORDED', 'Base DOE is already recorded for this year. Edit the values instead.', 409);
    const suggested = await suggestion(id, y, fte);
    if (!suggested.eligible) throw doeError('BASE_DOE_NOT_ELIGIBLE', suggested.reasons.map(r => r.message).join(' '), 422, suggested.reasons);
    const bounds = policy.yearBounds(y), changedAt = (() => { const now = clock(); return now instanceof Date ? now.toISOString() : String(now); })();
    const created = Object.entries(suggested.values).map(([categoryCode, allocationDoe]) => ({
      allocationId: idFactory(), facultyId: id, academicYear: y, categoryCode, allocationDoe, effectiveFrom: bounds.start, effectiveTo: bounds.end,
      documentReference: ref, attachmentUrl: null, notes: `Same as ${suggested.sourceAcademicYear} (value on ${suggested.valueDate})`,
      sourceAcademicYear: suggested.sourceAcademicYear, ...(suggested.legacyAdditive.includes(categoryCode) ? { legacyAdditive: true } : {}),
      active: true, createdAtUtc: changedAt, updatedAtUtc: changedAt, createdBy: text(actor.uid)
    }));
    const nextRows = [...rows.map(r => ({ ...r })), ...created];
    const record = { confirmedBy: text(actor.uid), confirmedByName: text(actor.name), confirmedAtUtc: changedAt, sourceAcademicYear: suggested.sourceAcademicYear, reference: ref, versionToken: policy.versionToken(nextRows.filter(r => r.active !== false)) };
    await commit({ actor, id, y, rows, target, nextRows, categoryCode: 'all', action: 'faculty_doe_base_confirmed', documentReference: ref, extra: { sourceAcademicYear: suggested.sourceAcademicYear }, confirmation: record });
    return list({ actor, facultyId: id, academicYear: y });
  }

  // Bulk preview: every active Faculty member's state for this year, the
  // previous-year values that would be confirmed, and why a record is
  // excluded (already recorded, incomplete or invalid).
  async function confirmationPreview({ actor = {}, academicYear } = {}) {
    assertCanView(actor);
    const y = year(academicYear);
    if (!repository.listBaseAllocationFaculty) throw doeError('BASE_DOE_NOT_SUPPORTED', 'Bulk confirmation requires a supported backend.', 501);
    const members = (await repository.listBaseAllocationFaculty()).filter(m => m.active !== false);
    const out = [];
    for (const member of members) {
      const { rows, fte, displayName, confirmation } = await load(member.facultyId, y);
      const status = confirmationState(rows, confirmation);
      const suggested = await suggestion(member.facultyId, y, fte);
      const reasons = status === 'not_confirmed' ? suggested.reasons : [{ code: 'ALREADY_RECORDED', category: null, message: status === 'confirmed' ? 'Already confirmed.' : status === 'modified' ? 'Confirmed, then edited.' : 'Values already recorded for this year.' }];
      out.push({ facultyId: member.facultyId, displayName: displayName || member.displayName || '', fte, status, eligible: reasons.length === 0, reasons, values: suggested.values, totalDoe: suggested.totalDoe, expectedDoe: suggested.expectedDoe, versionToken: policy.versionToken(rows.filter(r => r.active !== false)) });
    }
    out.sort((a, b) => a.displayName.localeCompare(b.displayName));
    return { academicYear: y, sourceAcademicYear: policy.previousYear(y), canEdit: isGeneralRole(text(actor.role)), faculty: out };
  }

  // Bulk confirmation of the selected Faculty. Each record is checked again at
  // the time of saving; any that is no longer eligible is skipped with a reason.
  async function confirmMany({ actor = {}, academicYear, reference, faculty: selected = [] } = {}) {
    assertCanEdit(actor);
    const y = year(academicYear);
    if (!Array.isArray(selected) || !selected.length || selected.length > 200) throw doeError('BASE_DOE_INVALID', 'Select between 1 and 200 Faculty to confirm.', 422);
    const confirmed = [], skipped = [];
    for (const item of selected) {
      try { await confirm({ actor, facultyId: item?.facultyId, academicYear: y, expectedVersion: item?.expectedVersion, reference }); confirmed.push(text(item?.facultyId)); }
      catch (error) { if (!error?.code || !Number.isInteger(error.status)) throw error; skipped.push({ facultyId: text(item?.facultyId), code: error.code, message: error.message }); }
    }
    return { academicYear: y, confirmed, skipped, preview: await confirmationPreview({ actor, academicYear: y }) };
  }

  return Object.freeze({ list, save, remove, confirm, confirmationPreview, confirmMany });
}

module.exports = { createDoeBaseAllocationService };
