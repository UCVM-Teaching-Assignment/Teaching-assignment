'use strict';

// AD-04: Faculty DOE by category (Teaching, Research, Service) with Base,
// Assigned, Manual, Special Leave, Effective and Remaining, each traceable to
// its source; missing values never shown as zero.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createStore } = require('../tools/pages-demo-api/store.js');
const { createDemoRuntime } = require('../tools/pages-demo-api/runtime.js');
const { createAfcWriteRepository } = require('../tools/pages-demo-api/repos/admin-write.js');
const { baseCategorySource, baseAllocationRows } = require('../tools/pages-demo-api/repos/doe.js');
const { isAdministratorRole } = require('../server/src/auth/role-policy.js');
const { uuidFor } = require('../tools/pages-demo-api/ids.js');
const { createWorksheetService } = require('../server/src/doe/doe-worksheet-service.js');
const { createSqlDoeWorksheetRepository } = require('../server/src/data/sql-doe-worksheet-repository.js');

function setup() {
  const store = createStore({ autoLoadFixture: true });
  const route = createDemoRuntime(store);
  const call = async (uid, url) => {
    const r = await route(new Request('https://pages-demo.invalid' + url, { method: 'GET', headers: { authorization: 'Bearer demo-token-' + uid } }));
    return { status: r.status, body: r.jsonBody };
  };
  const member = legacy => store.tables.faculty.find(f => f.legacyId === legacy);
  const worksheet = async (legacy, uid = 'uid-owner') => (await call(uid, `/api/v1/doe/worksheet?facultyId=${member(legacy).facultyId}&academicYear=2026-27`)).body.worksheet;
  const writer = createAfcWriteRepository(store);
  const admin = store.tables.users.find(u => u.active === true && isAdministratorRole(u.baseRole));
  const leave = (legacy, key, { startDate = '2026-11-10', endDate = '2026-11-20', fteDeduction = 0.25, allocation = { teaching: 15, service: 5, research: 5 }, year = '2026-27' } = {}) =>
    writer.createAfcRecord({ afcRecordId: uuidFor('ad04-' + key), facultyId: member(legacy).facultyId, startDate, endDate, reasonCode: 'special', notes: 'Approved leave', availability: 'available',
      specialLeave: { fteDeduction, allocationsByYear: { [year]: allocation } }, actorFirebaseUid: admin.firebaseUid });
  return { store, call, member, worksheet, leave };
}
const cat = (w, code) => w.byCategory.categories.find(c => c.categoryCode === code);

test('Teaching, Research and Service show Base with its source; Assigned and Manual are N/A for Research and Service', async () => {
  const { worksheet } = setup();
  const w = await worksheet('fac-005');
  assert.deepEqual(w.byCategory.categories.map(c => c.label), ['Teaching', 'Research', 'Service']);
  const t = cat(w, 'teaching'), r = cat(w, 'research'), s = cat(w, 'service_admin');
  assert.deepEqual([t.base.value, t.base.source, t.base.entries.length > 0, t.base.entries[0].documentReference.length > 0], [40, 'base_allocation', true, true]);
  assert.deepEqual([r.base.value, s.base.value], [10, 50]);
  assert.match(r.base.entries[0].documentReference, /AD-02/);
  for (const c of [r, s]) {
    assert.deepEqual([c.assigned.applicable, c.assigned.value, c.manual.applicable, c.manual.value], [false, null, false, null], 'N/A, never 0');
    assert.equal(c.remaining, undefined);
  }
  assert.equal(t.manual.applicable, true);
  // The eight Teaching sub-categories are a breakdown, not added again.
  assert.equal(w.byCategory.teachingBreakdown.length, 8);
  assert.equal(w.byCategory.summary.totalDoe, 100);
});

test('Effective Teaching = Office override (replacing the base) minus approved Special Leave; Remaining = Effective - Assigned', async () => {
  const { worksheet, leave } = setup();
  const before = await worksheet('fac-005');
  assert.deepEqual([cat(before, 'teaching').targetDoe, cat(before, 'teaching').override.value, cat(before, 'teaching').effective.value], [35, 35, 35]);
  await leave('fac-005', 'override', { allocation: { teaching: 10, service: 10, research: 5 } });
  const w = await worksheet('fac-005');
  const t = cat(w, 'teaching');
  assert.equal(t.specialLeave.value, 10);
  assert.equal(t.effective.value, 25, '35 override - 10 leave, not 40 base - 10');
  assert.deepEqual([cat(w, 'research').effective.value, cat(w, 'service_admin').effective.value], [5, 40]);
  assert.equal(w.totals.effectiveTargetDoe, 35, 'the original target stays visible');
  assert.equal(w.totals.effectiveTeachingDoe, 25);
  assert.equal(w.totals.specialLeaveTeachingDoe, 10);
  if (w.totals.assignedTeachingDoe !== null) assert.equal(w.totals.remainingDoe, Number((25 - w.totals.assignedTeachingDoe).toFixed(6)));
  else assert.equal(w.totals.remainingDoe, null);
  assert.equal(t.remaining.value, w.totals.remainingDoe);
});

test('Approved leave reduces each category for its own academic year only', async () => {
  const { worksheet, leave } = setup();
  await leave('fac-001', 'approved');
  await leave('fac-001', 'next-year', { startDate: '2027-06-01', endDate: '2027-06-10', year: '2027-28', allocation: { teaching: 5, service: 0, research: 0 }, fteDeduction: 0.05 });
  const w = await worksheet('fac-001');
  assert.deepEqual(['teaching', 'research', 'service_admin'].map(code => cat(w, code).specialLeave.value), [15, 5, 5]);
  assert.deepEqual(['teaching', 'research', 'service_admin'].map(code => cat(w, code).effective.value), [25, 25, 25]);
  assert.equal(w.byCategory.specialLeave.applied.length, 1);
});

test('Pending or held leave is listed but not deducted', async () => {
  const { worksheet, leave, store, member } = setup();
  // No Research base: the deduction cannot be checked, so the leave stays Pending Deduction.
  for (const r of baseAllocationRows(store)) if (r.facultyId === member('fac-002').facultyId && r.academicYear === '2026-27' && r.categoryCode === 'research') r.active = false;
  await leave('fac-002', 'pending');
  const w = await worksheet('fac-002');
  assert.equal(w.byCategory.specialLeave.applied.length, 0);
  assert.equal(w.byCategory.specialLeave.held[0].status, 'Pending Deduction');
  assert.equal(cat(w, 'teaching').specialLeave.value, 0);
  assert.equal(cat(w, 'teaching').effective.value, cat(w, 'teaching').targetDoe);
  assert.ok(w.byCategory.flags.some(f => f.code === 'SPECIAL_LEAVE_HELD'));
  // Missing Research is Missing, never 0.
  assert.deepEqual([cat(w, 'research').base.value, cat(w, 'research').base.state, cat(w, 'research').effective.value], [null, 'missing', null]);
  assert.ok(w.byCategory.flags.some(f => f.code === 'BASE_MISSING' && f.category === 'research'));
});

test('SQL: Special Leave deductions not available -> affected Effective and Remaining are incomplete, never treated as zero', async () => {
  const source = (records) => ({
    facultyId: 'f1', academicYear: '2026-27', displayName: 'Synthetic', stream: 'clinical', policyStatus: 'consistent', supervisionDataAvailable: true,
    target: { contractTeachingDoe: 40, overrideDoe: null, effectiveTargetDoe: 40 }, reservePolicy: { splitThreshold: 20, splitRatio: 0.5, highTeachingTraineeCeiling: 15, teachingFocusedTraineeCeiling: 20, rollingAverageYears: 3 },
    lines: [{ lineId: 'l1', sourceEntityId: 'l1', sourceEntityType: 'session_assignment', category: 'teaching', resultDoe: 30, status: 'calculated' },
      { lineId: 's1', sourceEntityId: 's1', sourceEntityType: 'supervision_source_snapshot', category: 'supervision', resultDoe: 0, status: 'source_snapshot' }],
    fte: 1, baseAllocations: [
      { allocationId: 'r', categoryCode: 'research', allocationDoe: 30, effectiveFrom: '2026-05-01', effectiveTo: '2027-04-30', sourceReference: 'Import', legacyAdditive: true, active: true },
      { allocationId: 's', categoryCode: 'service_admin', allocationDoe: 30, effectiveFrom: '2026-05-01', effectiveTo: '2027-04-30', sourceReference: 'Import', legacyAdditive: true, active: true }],
    specialLeave: { supported: false, records }
  });
  const build = async records => createWorksheetService({ repository: { getFacultyWorksheetSource: async () => source(records) } }).buildFacultyWorksheet({ facultyId: 'f1', academicYear: '2026-27' });
  const affected = await build([{ afcRecordId: 'a1', startDate: '2026-11-01', endDate: '2026-11-10' }]);
  assert.equal(affected.totals.effectiveTeachingDoe, null);
  assert.equal(affected.totals.remainingDoe, null);
  assert.equal(cat(affected, 'teaching').effective.state, 'leave_unavailable');
  assert.equal(cat(affected, 'research').effective.value, null);
  assert.ok(affected.errors.some(e => e.code === 'SPECIAL_LEAVE_DEDUCTIONS_UNAVAILABLE' && e.blocking === false));
  assert.equal(affected.status, 'needs_review');
  // Without any Special Leave in the year there is nothing to deduct.
  const clear = await build([]);
  assert.equal(clear.totals.effectiveTeachingDoe, 40);
  assert.equal(clear.totals.remainingDoe, 10);
  assert.equal(cat(clear, 'teaching').base.source, 'contract_teaching_target', 'no dated Teaching yet: the contract target is the base');
});

test('Research and Service have one source: base DOE; the target fields are retired', async () => {
  const { store } = setup();
  assert.ok(store.tables.targets.every(t => t.serviceDoe === undefined && t.researchDoe === undefined));
  const fac001 = store.tables.faculty.find(f => f.legacyId === 'fac-001');
  // The retired fac-001 values (Service 30, Research 30) match the approved base.
  assert.deepEqual(baseCategorySource(store, fac001.facultyId, '2026-27').doe, { teaching: 40, service: 30, research: 30 });
  const writer = fs.readFileSync(path.join(__dirname, '../tools/pages-demo-api/repos/admin-write.js'), 'utf8');
  assert.doesNotMatch(writer, /serviceDoe|researchDoe/);
  for (const dir of ['server/src', 'frontend/scripts']) for (const name of fs.readdirSync(path.join(__dirname, '..', dir), { recursive: true }))
    if (/\.js$/.test(name)) assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', dir, name), 'utf8'), /\b(?:serviceDoe|researchDoe)\b/, name);
});

test('SQL worksheet repository supplies base DOE and Special Leave per Faculty member', async () => {
  const db = { async query(sql) {
    if (/FROM paws\.Faculty AS f/.test(sql)) return [{ facultyId: 'F1', displayName: 'Synthetic', stream: 'clinical', fte: 0.8 }];
    if (/FROM paws\.DoeFacultyAllocation AS a/.test(sql)) return [{ allocationId: 'a', facultyId: 'f1', categoryCode: 'research', allocationDoe: 30, effectiveFrom: '2026-05-01', effectiveTo: '2027-04-30', sourceReference: 'Import', legacyAdditive: 1 }];
    if (/FROM paws\.vAfcRecordUnified AS r/.test(sql)) return [{ afcRecordId: 'x', facultyId: 'f1', startDate: '2026-11-01', endDate: '2026-11-03' }];
    return [];
  } };
  const [source] = await createSqlDoeWorksheetRepository(db).listFacultyWorksheetSources('2026-27');
  assert.equal(source.fte, 0.8);
  assert.deepEqual(source.baseAllocations.map(b => [b.categoryCode, b.allocationDoe, b.legacyAdditive]), [['research', 30, true]]);
  assert.deepEqual(source.specialLeave, { supported: false, records: [{ afcRecordId: 'x', startDate: '2026-11-01', endDate: '2026-11-03' }] });
});

test('The DOE worksheet screen shows the category table, N/A and the Teaching breakdown', () => {
  const ui = fs.readFileSync(path.join(__dirname, '../frontend/scripts/faculty-admin-doe-worksheet.js'), 'utf8');
  assert.match(ui, /function renderCategories\(view\)/);
  assert.match(ui, /title="Not applicable">N\/A</);
  assert.match(ui, /Teaching breakdown \(8 sub-categories · part of Teaching, not added again\)/);
  assert.match(ui, /Not available on this backend/);
});
