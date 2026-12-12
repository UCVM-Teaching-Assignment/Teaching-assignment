'use strict';

// AD-01..AD-03: Faculty base DOE allocations by academic year and category.
//
// View: every administrator role (Developer, Owner / ADFA General,
// Administrator / ADFA Regular). Edit: Developer and Owner / ADFA General only
// (isGeneralRole). Teaching Assignments are never read or written here.
//
// The annual Teaching base (calendar-day weighted) becomes the Faculty DOE
// target's ContractTeachingDoe in the same transaction. A whole-year Office
// override still replaces the effective Teaching target. Published DOE is never
// changed here.
//
// AD-03 write rules:
//  - Every change is one receipt (requestId). Retrying the same request
//    returns the saved result; the same requestId with a different request is
//    refused. A per Faculty-year revision refuses stale pages.
//  - Values are never edited in place. A change ends, trims or adds dated
//    values; the earlier values stay in the history.
//  - "save" records a value only where nothing is recorded for those dates.
//    Changing a recorded value is one of:
//      amend   - contract amendment from an effective date (earlier values kept);
//      correct - data-entry correction of one value, over its original dates;
//      reverse - undo one saved change, unless a later change still stands on
//                the same categories;
//    and, like remove, needs a reason, a document reference, a preview and
//    explicit confirmation (confirm: true).

const { randomUUID, createHash } = require('node:crypto');
const { InvalidAcademicYearError, resolveAcademicYear } = require('../data/academic-year');
const { isAdministratorRole, isGeneralRole } = require('../auth/role-policy');
const policy = require('../../../frontend/scripts/doe-base-allocation-policy.js');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = value => String(value ?? '').trim();
const doeError = (code, message, status = 422, details) => Object.assign(new Error(message), { code, status, ...(details ? { details } : {}) });
const MODES = ['save', 'amend', 'correct'];
const NEEDS_REASON = new Set(['amend', 'correct', 'remove', 'reverse']);
const DEACTIVATED = { save: 'superseded', amend: 'superseded', correct: 'corrected', remove: 'removed', reverse: 'reversed', confirm: 'superseded' };
const ROW_FIELDS = ['allocationId', 'categoryCode', 'allocationDoe', 'effectiveFrom', 'effectiveTo', 'documentReference', 'sourceReference', 'attachmentUrl', 'notes', 'sourceAcademicYear', 'continuedFromAllocationId', 'legacyAdditive', 'synthetic', 'active'];
const publicRow = row => Object.fromEntries(ROW_FIELDS.filter(k => row[k] !== undefined).map(k => [k, k === 'active' ? row.active !== false : row[k]]));
const sameId = (a, b) => text(a).toLowerCase() === text(b).toLowerCase();

// Operations that turn the stored rows into the next rows. Values are never
// updated in place; a synthesized Teaching row (from the existing contract
// value) is stored the first time it is kept.
function diffOperations(current, next, action) {
  const byId = new Map(current.map(r => [text(r.allocationId).toLowerCase(), r]));
  const ops = [];
  for (const n of next) {
    const c = byId.get(text(n.allocationId).toLowerCase());
    const nextActive = n.active !== false;
    if (!c || c.synthetic) {
      if (nextActive) ops.push({ op: 'insert', allocationId: n.allocationId, categoryCode: n.categoryCode, allocationDoe: n.allocationDoe, effectiveFrom: n.effectiveFrom, effectiveTo: n.effectiveTo,
        documentReference: n.documentReference || null, sourceReference: n.sourceReference || null, attachmentUrl: n.attachmentUrl || null, notes: n.notes || null,
        sourceAcademicYear: n.sourceAcademicYear || null, continuedFromAllocationId: n.continuedFromAllocationId || null,
        ...(action === 'confirm' && n.legacyAdditive === true ? { legacyAdditive: true } : {}) });
      continue;
    }
    const currentActive = c.active !== false;
    if (currentActive && !nextActive) ops.push({ op: 'deactivate', allocationId: c.allocationId, deactivatedReason: n.deactivatedReason || DEACTIVATED[action] });
    else if (!currentActive && nextActive) ops.push({ op: 'reactivate', allocationId: c.allocationId, effectiveFrom: n.effectiveFrom, effectiveTo: n.effectiveTo });
    else if (currentActive && nextActive && (c.effectiveFrom !== n.effectiveFrom || c.effectiveTo !== n.effectiveTo)) ops.push({ op: 'trim', allocationId: c.allocationId, effectiveFrom: n.effectiveFrom, effectiveTo: n.effectiveTo });
  }
  return ops;
}

function createDoeBaseAllocationService({ repository, idFactory = randomUUID, clock = () => new Date() } = {}) {
  if (!repository?.getFacultyBaseAllocations || !repository?.applyBaseAllocationChange) throw new TypeError('DOE base allocation repository is required.');
  const nowIso = () => { const now = clock(); return now instanceof Date ? now.toISOString() : String(now); };

  function year(value) {
    try { return resolveAcademicYear(value); }
    catch (error) { if (error instanceof InvalidAcademicYearError) throw doeError('INVALID_ACADEMIC_YEAR', 'A valid Academic Year is required.', 400); throw error; }
  }
  function faculty(value) {
    const id = text(value);
    if (!UUID.test(id)) throw doeError('BASE_DOE_INVALID', 'A valid Faculty ID is required.', 400);
    return id;
  }
  // The actor is passed to the repository so SQL procedures can check the role again.
  async function load(facultyId, academicYear, actor = {}) {
    const source = await repository.getFacultyBaseAllocations(facultyId, academicYear, { actorUid: text(actor.uid) });
    if (!source) throw doeError('FACULTY_NOT_FOUND', 'Faculty record was not found.', 404);
    return { rows: Array.isArray(source.rows) ? source.rows : [], target: source.target || null, fte: source.fte ?? null, displayName: source.displayName || '', confirmation: source.confirmation || null, revision: Number(source.revision || 0) };
  }
  async function receipts(facultyId, academicYear, actor = {}) {
    return repository.listBaseAllocationReceipts ? (await repository.listBaseAllocationReceipts(facultyId, academicYear, { actorUid: text(actor.uid) })) || [] : [];
  }

  // AD-02: confirmation state for one Faculty member and year.
  function confirmationState(rows, confirmation) {
    const active = rows.filter(r => r.active !== false);
    if (confirmation) return policy.versionToken(active) === confirmation.versionToken || (confirmation.confirmationRevision !== undefined && confirmation.confirmationRevision !== null && Number(confirmation.confirmationRevision) === Number(confirmation.currentRevision)) ? 'confirmed' : 'modified';
    return active.length ? 'entered' : 'not_confirmed';
  }
  const legacyAdditiveCodes = rows => [...new Set(rows.filter(r => r.active !== false && r.legacyAdditive === true && policy.SUB_CODES.includes(r.categoryCode)).map(r => r.categoryCode))];
  async function suggestion(facultyId, academicYear, fte, actor = {}) {
    const sourceAcademicYear = policy.previousYear(academicYear);
    const previous = await repository.getFacultyBaseAllocations(facultyId, sourceAcademicYear, { actorUid: text(actor.uid) });
    const prevRows = (previous?.rows || []).filter(r => r.active !== false);
    const valueDate = policy.yearBounds(sourceAcademicYear).end;
    const values = policy.yearEndValues(prevRows, sourceAcademicYear);
    // Match the row that supplied the year-end value, not any earlier row.
    const legacyAdditive = policy.SUB_CODES.filter(code => prevRows.find(row => row.categoryCode === code && row.effectiveFrom <= valueDate && row.effectiveTo >= valueDate)?.legacyAdditive === true);
    const summary = policy.summarize(values, fte, { legacyAdditive });
    const reasons = Object.keys(values).length ? summary.flags : [{ code: 'NO_PREVIOUS_VALUES', category: null, message: `No base DOE is recorded for ${sourceAcademicYear}.` }];
    return { sourceAcademicYear, valueDate, values, legacyAdditive, totalDoe: summary.totalDoe, expectedDoe: summary.expectedDoe, eligible: reasons.length === 0, reasons };
  }

  function teachingOf(rows, academicYear, target) {
    const annual = policy.annualBase(rows.filter(r => r.active !== false && r.categoryCode === 'teaching'), academicYear);
    const overrideDoe = target?.overrideDoe ?? null;
    return { annualBaseDoe: annual.value, overrideDoe, overrideReason: target?.overrideReason || null, effectiveTargetDoe: overrideDoe ?? annual.value,
      source: overrideDoe !== null ? 'approved_override' : (annual.complete ? 'base_allocation' : 'needs_review') };
  }

  function view({ facultyId, academicYear, rows, target, asOf, canEdit, fte = null, displayName = '', confirmation = null, suggested = null, revision = 0 }) {
    const bounds = policy.yearBounds(academicYear);
    const active = rows.filter(row => row.active !== false);
    const today = new Date().toISOString().slice(0, 10);
    const date = policy.validDate(asOf) ? asOf : (today >= bounds.start && today <= bounds.end ? today : bounds.start);
    const categories = policy.CATEGORIES.map(({ code, label }) => {
      const entries = active.filter(row => row.categoryCode === code).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
      return { categoryCode: code, label, annual: policy.annualBase(entries, academicYear), asOfDoe: policy.valueOn(entries, date), entries: entries.map(row => ({ ...row })) };
    });
    const summary = policy.summarize(Object.fromEntries(categories.map(c => [c.categoryCode, c.annual])), fte, { legacyAdditive: legacyAdditiveCodes(active) });
    const status = confirmationState(rows, confirmation ? { ...confirmation, currentRevision: revision } : null);
    return {
      facultyId, academicYear, yearStart: bounds.start, yearEnd: bounds.end, totalDays: bounds.days, asOf: date,
      versionToken: policy.versionToken(active), revision, canEdit, displayName, fte,
      categories, summary, legacyAdditive: legacyAdditiveCodes(active),
      confirmation: { status, ...(confirmation ? { confirmedBy: confirmation.confirmedBy, confirmedByName: confirmation.confirmedByName || '', confirmedAtUtc: confirmation.confirmedAtUtc, sourceAcademicYear: confirmation.sourceAcademicYear, reference: confirmation.reference } : {}), suggestion: suggested },
      teachingTarget: teachingOf(active, academicYear, target)
    };
  }

  function assertCanView(actor) {
    if (!isAdministratorRole(text(actor?.role))) throw doeError('FORBIDDEN', 'This account cannot view Faculty base DOE.', 403);
  }
  function assertCanEdit(actor) {
    if (!isGeneralRole(text(actor?.role))) throw doeError('FORBIDDEN', 'Only Developer and Owner / ADFA General can change Faculty base DOE.', 403);
  }

  async function list({ actor = {}, facultyId, academicYear, asOf } = {}) {
    assertCanView(actor);
    const id = faculty(facultyId), y = year(academicYear);
    const loaded = await load(id, y, actor);
    const suggested = confirmationState(loaded.rows, loaded.confirmation ? { ...loaded.confirmation, currentRevision: loaded.revision } : null) === 'not_confirmed' ? await suggestion(id, y, loaded.fte, actor) : null;
    return view({ facultyId: id, academicYear: y, ...loaded, asOf: text(asOf), canEdit: isGeneralRole(text(actor.role)), suggested });
  }

  function checkVersion(rows, expectedVersion) {
    if (!/^[0-9a-f]{16}$/i.test(text(expectedVersion))) throw doeError('BASE_DOE_CHANGED', 'Reload the base DOE before saving.', 409);
    if (policy.versionToken(rows.filter(r => r.active !== false)) !== text(expectedVersion).toLowerCase()) throw doeError('BASE_DOE_CHANGED', 'Base DOE changed since this page loaded. Reload and try again.', 409);
  }
  function auditFields({ reason, documentReference }, action) {
    const r = text(reason), d = text(documentReference), errors = [];
    if (NEEDS_REASON.has(action)) {
      if (r.length < 3 || r.length > 1000) errors.push('A reason (3 to 1000 characters) is required.');
      if (d.length < 3 || d.length > 512) errors.push('A document reference is required.');
    }
    if (errors.length) throw doeError('BASE_DOE_INVALID', errors.join(' '), 422, errors);
    return { reason: r || null, documentReference: d || null };
  }

  // ---- Plans: the next rows for each kind of change (no writes). ----------

  function planChangeRows({ actor, id, y, rows, change, mode, documentReference }) {
    const { errors, change: clean } = policy.validateChange({ ...change, documentReference: change?.documentReference ?? documentReference }, y);
    if (errors.length) throw doeError('BASE_DOE_INVALID', errors.join(' '), 422, errors);
    const ops = policy.planChange(rows.filter(r => r.active !== false), clean);
    if (mode === 'save' && ops.length) throw doeError('BASE_DOE_MODE_REQUIRED', 'A value is already recorded for these dates. Choose a contract amendment or a data-entry correction.', 422);
    const changedAt = nowIso(), next = rows.map(r => ({ ...r }));
    const find = allocationId => next.find(r => r.allocationId === allocationId);
    for (const op of ops) {
      if (op.type === 'trim') Object.assign(find(op.allocationId), { effectiveFrom: op.effectiveFrom, effectiveTo: op.effectiveTo, updatedAtUtc: changedAt, updatedBy: text(actor.uid) });
      else if (op.type === 'supersede') Object.assign(find(op.allocationId), { active: false, deactivatedReason: 'superseded', updatedAtUtc: changedAt, updatedBy: text(actor.uid) });
      else if (op.type === 'continue') {
        const from = find(op.fromAllocationId);
        next.push({ ...from, synthetic: undefined, allocationId: idFactory(), effectiveFrom: op.effectiveFrom, effectiveTo: op.effectiveTo, continuedFromAllocationId: from.allocationId, createdAtUtc: changedAt, updatedAtUtc: changedAt, createdBy: text(actor.uid) });
      }
    }
    next.push({ allocationId: idFactory(), facultyId: id, academicYear: y, ...clean, active: true, createdAtUtc: changedAt, updatedAtUtc: changedAt, createdBy: text(actor.uid) });
    return { nextRows: next, categories: [clean.categoryCode], documentReference: clean.documentReference };
  }

  // Data-entry correction: one recorded value was wrong. It is ended as
  // "corrected" and the right value is recorded over the same dates.
  function planCorrection({ actor, id, y, rows, allocationId, allocationDoe, documentReference }) {
    const row = rows.find(r => sameId(r.allocationId, allocationId) && r.active !== false);
    if (!row) throw doeError('BASE_DOE_NOT_FOUND', 'That base DOE value was not found.', 404);
    const { errors, change } = policy.validateChange({ categoryCode: row.categoryCode, allocationDoe, effectiveFrom: row.effectiveFrom, effectiveTo: row.effectiveTo, documentReference }, y);
    if (errors.length) throw doeError('BASE_DOE_INVALID', errors.join(' '), 422, errors);
    if (Number(change.allocationDoe) === Number(row.allocationDoe)) throw doeError('BASE_DOE_NOTHING_TO_CHANGE', 'The corrected value is the same as the recorded value.', 422);
    const changedAt = nowIso();
    const next = rows.map(r => r === row ? { ...r, active: false, deactivatedReason: 'corrected', updatedAtUtc: changedAt, updatedBy: text(actor.uid) } : { ...r });
    next.push({ allocationId: idFactory(), facultyId: id, academicYear: y, ...change, notes: row.notes || null, active: true, createdAtUtc: changedAt, updatedAtUtc: changedAt, createdBy: text(actor.uid) });
    return { nextRows: next, categories: [row.categoryCode], documentReference: change.documentReference };
  }

  function planRemoval({ actor, rows, allocationId }) {
    const row = rows.find(r => sameId(r.allocationId, allocationId) && r.active !== false);
    if (!row) throw doeError('BASE_DOE_NOT_FOUND', 'That base DOE value was not found.', 404);
    const changedAt = nowIso();
    return { nextRows: rows.map(r => r === row ? { ...r, active: false, deactivatedReason: 'removed', updatedAtUtc: changedAt, updatedBy: text(actor.uid) } : { ...r }), categories: [row.categoryCode] };
  }

  // Reversal: the rows the change added are ended as "reversed" and the rows
  // it ended or trimmed come back as they were. Refused when a later change
  // that still stands touched any of the same categories.
  async function planReversal({ actor, id, y, rows, receiptId }) {
    const all = await receipts(id, y, actor);
    const original = all.find(r => sameId(r.receiptId, receiptId));
    if (!original) throw doeError('BASE_DOE_REVERSAL_INVALID', 'That change was not found for this Faculty member and year.', 404);
    if (original.action === 'confirm') throw doeError('BASE_DOE_REVERSAL_INVALID', 'A confirmation cannot be reversed. Edit the values instead.', 422);
    if (original.action === 'reverse') throw doeError('BASE_DOE_REVERSAL_INVALID', 'A reversal cannot itself be reversed. Record the change again instead.', 422);
    if (original.reversedByReceiptId) throw doeError('BASE_DOE_REVERSAL_INVALID', 'That change was already reversed.', 409);
    const cats = original.categories || [];
    const touches = later => (later.categories || []).some(c => c === 'all' || cats.includes('all') || cats.includes(c));
    const blocking = all.filter(r => Number(r.afterRevision) > Number(original.afterRevision) && !r.reversedByReceiptId && touches(r));
    if (blocking.length) throw doeError('BASE_DOE_REVERSAL_BLOCKED', 'A later change to the same category still stands. Reverse the later change first, or record a new change.', 409, blocking.map(r => r.receiptId));
    const before = (original.before || []).filter(r => r.active !== false), after = (original.after || []).filter(r => r.active !== false);
    const beforeIds = new Set(before.map(r => text(r.allocationId).toLowerCase()));
    const next = rows.map(r => ({ ...r }));
    for (const r of after) if (!beforeIds.has(text(r.allocationId).toLowerCase())) {
      const row = next.find(x => sameId(x.allocationId, r.allocationId));
      if (row) Object.assign(row, { active: false, deactivatedReason: 'reversed' });
    }
    for (const r of before) {
      const row = next.find(x => sameId(x.allocationId, r.allocationId));
      if (row) Object.assign(row, { active: true, deactivatedReason: null, effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo });
      else next.push({ ...r, synthetic: undefined, facultyId: id, academicYear: y, active: true });
    }
    return { nextRows: next, categories: cats, reversesReceiptId: original.receiptId, original };
  }

  // ---- Commit -------------------------------------------------------------

  function changeSummary({ y, rows, target, plan, action }) {
    const cats = plan.categories;
    const inScope = r => r.active !== false && (cats.includes('all') || cats.includes(r.categoryCode));
    const before = rows.filter(inScope).map(publicRow), after = plan.nextRows.filter(inScope).map(publicRow);
    const operations = diffOperations(rows, plan.nextRows, action);
    const syncTeaching = cats.includes('teaching') || cats.includes('all');
    return {
      before, after, operations, syncTeaching,
      teaching: { before: teachingOf(rows.filter(r => r.active !== false), y, target), after: teachingOf(plan.nextRows.filter(r => r.active !== false), y, target) },
      categories: cats.map(c => c === 'all' ? { categoryCode: 'all', label: 'All categories' } : { categoryCode: c, label: policy.label(c), beforeAnnual: policy.annualBase(rows.filter(r => r.active !== false && r.categoryCode === c), y), afterAnnual: policy.annualBase(plan.nextRows.filter(r => r.active !== false && r.categoryCode === c), y) })
    };
  }

  function requestIdOf(value) {
    const id = text(value);
    if (!id) return null;
    if (!UUID.test(id)) throw doeError('BASE_DOE_INVALID', 'requestId must be a UUID.', 400);
    return id.toLowerCase();
  }
  const requestHash = request => createHash('sha256').update(JSON.stringify(request)).digest('hex');

  // Shared path for every change: role, retry check, load, version, plan,
  // preview or commit.
  async function change({ actor = {}, facultyId, academicYear, expectedVersion, requestId, action, request, previewOnly = false, confirm, plan: makePlan, audit = {}, confirmation }) {
    assertCanEdit(actor);
    const id = faculty(facultyId), y = year(academicYear);
    const receiptId = requestIdOf(requestId) || (previewOnly ? null : idFactory());
    const requestSha256 = requestHash({ facultyId: id.toLowerCase(), academicYear: y, action, request });
    if (!previewOnly && requestId) {
      const prior = (await receipts(id, y, actor)).find(r => sameId(r.receiptId, receiptId));
      if (prior) {
        if (prior.requestSha256 !== requestSha256 || text(prior.actorUid) !== text(actor.uid)) throw doeError('BASE_DOE_RECEIPT_CONFLICT', 'This request was already used for a different change. Reload and try again.', 409);
        return { ...(await list({ actor, facultyId: id, academicYear: y })), receipt: { receiptId: prior.receiptId, revision: Number(prior.afterRevision), idempotentReplay: true } };
      }
    }
    // A preview may come before the reason is written; saving requires it.
    const fields = previewOnly ? { reason: text(audit.reason) || null, documentReference: text(audit.documentReference) || null } : auditFields(audit, action);
    const loaded = await load(id, y, actor);
    checkVersion(loaded.rows, expectedVersion);
    const plan = await makePlan({ ...loaded, id, y, documentReference: fields.documentReference });
    const summary = changeSummary({ y, rows: loaded.rows, target: loaded.target, plan, action });
    if (!summary.operations.length && action !== 'confirm') throw doeError('BASE_DOE_NOTHING_TO_CHANGE', 'This change does not alter any value.', 422);
    if (previewOnly) {
      return { facultyId: id, academicYear: y, action, versionToken: policy.versionToken(loaded.rows.filter(r => r.active !== false)), revision: loaded.revision,
        before: summary.before, after: summary.after, categories: summary.categories, teachingTarget: summary.teaching,
        needsReason: NEEDS_REASON.has(action), ...(plan.original ? { reverses: { receiptId: plan.original.receiptId, action: plan.original.action, reason: plan.original.reason, documentReference: plan.original.documentReference, createdAtUtc: plan.original.createdAtUtc } } : {}) };
    }
    if (NEEDS_REASON.has(action) && confirm !== true) throw doeError('BASE_DOE_CONFIRMATION_REQUIRED', 'Review the preview and confirm the change.', 422);
    const documentReference = plan.documentReference || fields.documentReference;
    const changedAt = nowIso();
    const result = await repository.applyBaseAllocationChange({
      receiptId, requestSha256, facultyId: id, academicYear: y, expectedRevision: loaded.revision, action,
      actorUid: text(actor.uid), actorName: text(actor.name), reason: fields.reason, documentReference,
      categories: plan.categories, before: summary.before, after: summary.after, operations: summary.operations, nextRows: plan.nextRows,
      syncTeaching: summary.syncTeaching, teachingTarget: summary.syncTeaching ? { facultyId: id, academicYear: y, contractTeachingDoe: summary.teaching.after.annualBaseDoe, effectiveTargetDoe: summary.teaching.after.effectiveTargetDoe, source: summary.teaching.after.source } : null,
      reversesReceiptId: plan.reversesReceiptId || null, changedAt,
      ...(confirmation ? { confirmation: { ...confirmation(plan), confirmedAtUtc: changedAt } } : {})
    });
    return { ...(await list({ actor, facultyId: id, academicYear: y })), receipt: { receiptId: result?.receiptId || receiptId, revision: Number(result?.revision ?? loaded.revision + 1), idempotentReplay: result?.idempotentReplay === true } };
  }

  // ---- Public operations ----------------------------------------------------

  // Records a dated value (mode "save"), a contract amendment from an
  // effective date ("amend") or a data-entry correction of one value over its
  // original dates ("correct").
  async function save({ actor = {}, facultyId, academicYear, expectedVersion, requestId, mode = 'save', reason, confirm, change: input = {}, allocationId, preview = false } = {}) {
    const m = text(mode) || 'save';
    if (!MODES.includes(m)) throw doeError('BASE_DOE_INVALID', 'Mode must be save, amend or correct.', 400);
    const documentReference = input?.documentReference;
    return change({
      actor, facultyId, academicYear, expectedVersion, requestId, action: m, previewOnly: preview === true, confirm,
      audit: { reason, documentReference }, request: { mode: m, reason: text(reason), change: input, allocationId: text(allocationId), expectedVersion: text(expectedVersion) },
      plan: ctx => m === 'correct'
        ? planCorrection({ ...ctx, actor, allocationId, allocationDoe: input?.allocationDoe, documentReference })
        : planChangeRows({ ...ctx, actor, change: input, mode: m })
    });
  }

  // Ends one dated value (kept in the history as removed). The days it
  // covered become uncovered, so that category is Incomplete until another
  // value is recorded.
  async function remove({ actor = {}, facultyId, academicYear, expectedVersion, requestId, allocationId, documentReference, reason, confirm, preview = false } = {}) {
    return change({
      actor, facultyId, academicYear, expectedVersion, requestId, action: 'remove', previewOnly: preview === true, confirm,
      audit: { reason, documentReference }, request: { allocationId: text(allocationId), reason: text(reason), documentReference: text(documentReference), expectedVersion: text(expectedVersion) },
      plan: ctx => planRemoval({ ...ctx, actor, allocationId })
    });
  }

  async function reverse({ actor = {}, facultyId, academicYear, expectedVersion, requestId, receiptId, reason, documentReference, confirm, preview = false } = {}) {
    if (!UUID.test(text(receiptId))) throw doeError('BASE_DOE_INVALID', 'Choose the change to reverse.', 400);
    return change({
      actor, facultyId, academicYear, expectedVersion, requestId, action: 'reverse', previewOnly: preview === true, confirm,
      audit: { reason, documentReference }, request: { receiptId: text(receiptId).toLowerCase(), reason: text(reason), documentReference: text(documentReference), expectedVersion: text(expectedVersion) },
      plan: ctx => planReversal({ ...ctx, actor, receiptId })
    });
  }

  async function history({ actor = {}, facultyId, academicYear } = {}) {
    assertCanView(actor);
    const id = faculty(facultyId), y = year(academicYear);
    await load(id, y, actor);
    const all = await receipts(id, y, actor);
    const standing = all.filter(r => !r.reversedByReceiptId);
    return {
      facultyId: id, academicYear: y, canEdit: isGeneralRole(text(actor.role)),
      changes: all.slice().sort((a, b) => Number(b.afterRevision) - Number(a.afterRevision)).map(r => {
        const cats = r.categories || [];
        const blockedBy = standing.filter(l => Number(l.afterRevision) > Number(r.afterRevision) && (l.categories || []).some(c => c === 'all' || cats.includes('all') || cats.includes(c)));
        return {
          receiptId: r.receiptId, action: r.action, actorUid: r.actorUid, actorName: r.actorName || '', reason: r.reason || '', documentReference: r.documentReference || '',
          categories: cats, before: r.before || [], after: r.after || [], revision: Number(r.afterRevision), createdAtUtc: r.createdAtUtc,
          reversesReceiptId: r.reversesReceiptId || null, reversedByReceiptId: r.reversedByReceiptId || null,
          canReverse: !['confirm', 'reverse'].includes(r.action) && !r.reversedByReceiptId && blockedBy.length === 0
        };
      })
    };
  }

  // AD-02: "Same as last year". Copies each category's value on the last day
  // of the previous academic year into this year, for the whole year, and
  // records who confirmed it, when, from which year and with which reference.
  async function confirm({ actor = {}, facultyId, academicYear, expectedVersion, requestId, reference } = {}) {
    const ref = text(reference);
    if (ref.length < 3 || ref.length > 512) throw doeError('BASE_DOE_INVALID', 'A reference is required to confirm base DOE.', 422);
    let source = null;
    return change({
      actor, facultyId, academicYear, expectedVersion, requestId, action: 'confirm',
      audit: { documentReference: ref }, request: { reference: ref, expectedVersion: text(expectedVersion) },
      plan: async ({ id, y, rows, fte, confirmation, revision }) => {
        if (confirmationState(rows, confirmation ? { ...confirmation, currentRevision: revision } : null) !== 'not_confirmed') throw doeError('BASE_DOE_ALREADY_RECORDED', 'Base DOE is already recorded for this year. Edit the values instead.', 409);
        const suggested = await suggestion(id, y, fte, actor);
        if (!suggested.eligible) throw doeError('BASE_DOE_NOT_ELIGIBLE', suggested.reasons.map(r => r.message).join(' '), 422, suggested.reasons);
        source = suggested.sourceAcademicYear;
        const bounds = policy.yearBounds(y), changedAt = nowIso();
        const created = Object.entries(suggested.values).map(([categoryCode, allocationDoe]) => ({
          allocationId: idFactory(), facultyId: id, academicYear: y, categoryCode, allocationDoe, effectiveFrom: bounds.start, effectiveTo: bounds.end,
          documentReference: ref, attachmentUrl: null, notes: `Same as ${suggested.sourceAcademicYear} (value on ${suggested.valueDate})`,
          sourceAcademicYear: suggested.sourceAcademicYear, ...(suggested.legacyAdditive.includes(categoryCode) ? { legacyAdditive: true } : {}),
          active: true, createdAtUtc: changedAt, updatedAtUtc: changedAt, createdBy: text(actor.uid)
        }));
        // A synthesized Teaching row (no stored rows yet) is replaced by the confirmed value.
        const kept = rows.map(r => r.synthetic ? { ...r, active: false } : { ...r });
        return { nextRows: [...kept, ...created], categories: ['all'], documentReference: ref };
      },
      confirmation: plan => ({ confirmedBy: text(actor.uid), confirmedByName: text(actor.name), sourceAcademicYear: source, reference: ref, versionToken: policy.versionToken(plan.nextRows.filter(r => r.active !== false)) })
    });
  }

  // Bulk preview: every active Faculty member's state for this year, the
  // previous-year values that would be confirmed, and why a record is
  // excluded (already recorded, incomplete or invalid).
  async function confirmationPreview({ actor = {}, academicYear } = {}) {
    assertCanView(actor);
    const y = year(academicYear);
    if (!repository.listBaseAllocationFaculty) throw doeError('BASE_DOE_NOT_SUPPORTED', 'Bulk confirmation requires a supported backend.', 501);
    const members = (await repository.listBaseAllocationFaculty({ actorUid: text(actor.uid) })).filter(m => m.active !== false);
    const out = [];
    for (const member of members) {
      const { rows, fte, displayName, confirmation, revision } = await load(member.facultyId, y, actor);
      const status = confirmationState(rows, confirmation ? { ...confirmation, currentRevision: revision } : null);
      const suggested = await suggestion(member.facultyId, y, fte, actor);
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
      try { await confirm({ actor, facultyId: item?.facultyId, academicYear: y, expectedVersion: item?.expectedVersion, requestId: item?.requestId, reference }); confirmed.push(text(item?.facultyId)); }
      catch (error) { if (!error?.code || !Number.isInteger(error.status)) throw error; skipped.push({ facultyId: text(item?.facultyId), code: error.code, message: error.message }); }
    }
    return { academicYear: y, confirmed, skipped, preview: await confirmationPreview({ actor, academicYear: y }) };
  }

  // AD-03: differences between dated Teaching and the Teaching target, and
  // overlapping values, are reported for review. Nothing is repaired here.
  async function discrepancies({ actor = {}, academicYear } = {}) {
    assertCanView(actor);
    const y = year(academicYear);
    if (!repository.listDiscrepancies) throw doeError('BASE_DOE_NOT_SUPPORTED', 'Discrepancy review requires a supported backend.', 501);
    return { academicYear: y, discrepancies: (await repository.listDiscrepancies(y, { actorUid: text(actor.uid) })) || [] };
  }

  return Object.freeze({ list, save, remove, reverse, history, discrepancies, confirm, confirmationPreview, confirmMany });
}

module.exports = { createDoeBaseAllocationService, diffOperations };
