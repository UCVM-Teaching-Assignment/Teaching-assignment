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
    return { rows: Array.isArray(source.rows) ? source.rows : [], target: source.target || null };
  }

  function view({ facultyId, academicYear, rows, target, asOf, canEdit }) {
    const bounds = policy.yearBounds(academicYear);
    const active = rows.filter(row => row.active !== false);
    const today = new Date().toISOString().slice(0, 10);
    const date = policy.validDate(asOf) ? asOf : (today >= bounds.start && today <= bounds.end ? today : bounds.start);
    const categories = policy.CATEGORIES.map(({ code, label }) => {
      const entries = active.filter(row => row.categoryCode === code).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
      return { categoryCode: code, label, annual: policy.annualBase(entries, academicYear), asOfDoe: policy.valueOn(entries, date), entries: entries.map(row => ({ ...row })) };
    });
    const teachingAnnual = categories[0].annual;
    const overrideDoe = target?.overrideDoe ?? null;
    return {
      facultyId, academicYear, yearStart: bounds.start, yearEnd: bounds.end, totalDays: bounds.days, asOf: date,
      versionToken: policy.versionToken(active), canEdit,
      categories,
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
    const { rows, target } = await load(id, y);
    return view({ facultyId: id, academicYear: y, rows, target, asOf: text(asOf), canEdit: isGeneralRole(text(actor.role)) });
  }

  async function commit({ actor, id, y, rows, target, nextRows, categoryCode, action, documentReference, extra = {} }) {
    const before = rows.filter(r => r.active !== false && r.categoryCode === categoryCode);
    const after = nextRows.filter(r => r.active !== false && r.categoryCode === categoryCode);
    const changedAt = (() => { const now = clock(); return now instanceof Date ? now.toISOString() : String(now); })();
    let teachingTarget = null;
    if (categoryCode === 'teaching') {
      const annual = policy.annualBase(after, y);
      const overrideDoe = target?.overrideDoe ?? null;
      teachingTarget = { facultyId: id, academicYear: y, contractTeachingDoe: annual.value, effectiveTargetDoe: overrideDoe ?? annual.value, source: overrideDoe !== null ? 'approved_override' : (annual.complete ? 'base_allocation' : 'needs_review') };
    }
    const auditRecord = {
      auditEventId: idFactory(), academicYear: y, action, entityType: 'faculty_doe_base_allocation', entityId: `${id}--${y}--${categoryCode}`,
      facultyId: id, categoryCode, documentReference, actorUid: text(actor.uid), before, after, changedAt, ...extra
    };
    await repository.saveFacultyBaseAllocations({ facultyId: id, academicYear: y, rows: nextRows, teachingTarget, auditRecord });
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

  return Object.freeze({ list, save, remove });
}

module.exports = { createDoeBaseAllocationService };
