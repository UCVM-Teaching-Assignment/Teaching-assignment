'use strict';
// AD-02: synthetic Service and Research base DOE, the Teaching breakdown, and
// "same as last year" confirmation. Decisions (ADFAD Office / Alex, 2026-12-04):
// - Approved fictional 2026-27 Research / Service for all 14 active Faculty.
// - The eight other categories are a breakdown of Teaching, not added on top.
//   Rows imported as additive keep counting on top (no silent change).
// - Two Testing-only 2027-28 warning examples: Research missing; total not FTE x 100.
// - 2027-28 starts Not Confirmed with read-only suggestions from the value on
//   the last day of 2026-27; Office overrides and amendment dates are not carried.
//   Confirm one or many (preview, selection, exclusions). Edit: Developer and
//   Owner / ADFA General only. Confirmation is not publication.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const policy = require('../frontend/scripts/doe-base-allocation-policy.js');
const seed = require('../tools/pages-demo-api/base-doe-seed.js');
const { createStore } = require('../tools/pages-demo-api/store.js');
const { createDemoRuntime } = require('../tools/pages-demo-api/runtime.js');

test('the eight sub-categories break down Teaching and never add to the total', () => {
  const ok = policy.summarize({ teaching: 40, research: 30, service_admin: 30, clinical_teaching: 10, scholarly_activity: 5 }, 1);
  assert.deepEqual([ok.totalDoe, ok.teachingBreakdownDoe, ok.valid], [100, 15, true]);
  assert.deepEqual(policy.summarize({ teaching: 10, research: 60, service_admin: 30, clinical_teaching: 15 }, 1).flags.map(f => f.code), ['BREAKDOWN_EXCEEDS_TEACHING']);
  // An import that treated a sub-category as additive keeps its total.
  const legacy = policy.summarize({ teaching: 30, research: 40, service_admin: 20, clinical_teaching: 10 }, 1, { legacyAdditive: ['clinical_teaching'] });
  assert.deepEqual([legacy.totalDoe, legacy.valid], [100, true]);
  assert.equal(policy.SUB_CODES.length, 8);
  assert.deepEqual(policy.BASE_CODES, ['teaching', 'research', 'service_admin']);
});

test('missing is not zero, and totals are checked against FTE x 100', () => {
  assert.deepEqual(policy.summarize({ teaching: 35, service_admin: 10 }, 1).flags.map(f => f.code), ['MISSING']);
  assert.deepEqual(policy.summarize({ teaching: 35, research: 0, service_admin: 65 }, 1).flags, []);
  assert.deepEqual(policy.summarize({ teaching: 40, research: 50, service_admin: 20 }, 1).flags.map(f => f.code), ['TOTAL_NOT_FTE']);
  assert.deepEqual(policy.summarize({ teaching: 32, research: 32, service_admin: 16 }, 0.8).flags, []);
});

test('carry-forward uses each value on the last day of the previous year', () => {
  const rows = [
    { categoryCode: 'teaching', allocationDoe: 40, effectiveFrom: '2026-05-01', effectiveTo: '2026-12-31' },
    { categoryCode: 'teaching', allocationDoe: 30, effectiveFrom: '2027-01-01', effectiveTo: '2027-04-30' },
    { categoryCode: 'research', allocationDoe: 0, effectiveFrom: '2026-05-01', effectiveTo: '2027-04-30' }
  ];
  assert.deepEqual(policy.yearEndValues(rows, '2026-27'), { teaching: 30, research: 0 });
  assert.equal(policy.previousYear('2027-28'), '2026-27');
});

function setup() {
  const store = createStore({ autoLoadFixture: true });
  const route = createDemoRuntime(store);
  const call = async (uid, method, url, body) => {
    const r = await route(new Request('https://pages-demo.invalid' + url, { method, headers: { authorization: 'Bearer demo-token-' + uid, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }));
    return { status: r.status, body: r.jsonBody };
  };
  const id = legacy => store.tables.faculty.find(f => f.legacyId === legacy).facultyId;
  const view = async (uid, legacy, year) => (await call(uid, 'GET', `/api/v1/doe/base-allocations/${id(legacy)}?academicYear=${year}`)).body.baseAllocations;
  return { store, call, id, view };
}

test('approved 2026-27 values: all 14 active Faculty have Teaching, Research and Service that add up to FTE x 100', async () => {
  const { store, view } = setup();
  const targetsBefore = JSON.stringify(store.tables.targets.filter(t => t.academicYear === '2026-27').map(t => [t.facultyId, t.contractTeachingDoe, t.overrideDoe, t.effectiveTargetDoe]));
  const active = store.tables.faculty.filter(f => f.active);
  assert.equal(active.length, 14);
  for (const f of active) {
    const v = await view('uid-owner', f.legacyId, '2026-27');
    const annual = code => v.categories.find(c => c.categoryCode === code).annual.value;
    const [research, service] = seed.APPROVED_2026_27[f.legacyId];
    assert.deepEqual([annual('research'), annual('service_admin')], [research, service], f.displayName);
    assert.equal(v.summary.valid, true, f.displayName + ' ' + JSON.stringify(v.summary.flags));
    assert.equal(v.summary.totalDoe, policy.round(f.fte * 100));
  }
  // Teaching targets and the Office override are unchanged.
  assert.equal(JSON.stringify(store.tables.targets.filter(t => t.academicYear === '2026-27').map(t => [t.facultyId, t.contractTeachingDoe, t.overrideDoe, t.effectiveTargetDoe])), targetsBefore);
  assert.equal(store.tables.targets.find(t => t.facultyId === store.tables.faculty.find(f => f.legacyId === 'fac-005').facultyId && t.academicYear === '2026-27').effectiveTargetDoe, 35);
  const weiss = await view('uid-owner', 'fac-013', '2026-27');
  assert.equal(weiss.categories.find(c => c.categoryCode === 'research').annual.value, 0, 'explicit zero, not missing');
});

test('2027-28 warning examples are Testing-only and keep Missing distinct from zero', async () => {
  const { view } = setup();
  const tobias = await view('uid-owner', 'fac-004', '2027-28');
  assert.equal(tobias.categories.find(c => c.categoryCode === 'research').annual.missing, true);
  assert.deepEqual(tobias.summary.flags.map(f => f.code), ['MISSING']);
  const hassan = await view('uid-owner', 'fac-011', '2027-28');
  assert.deepEqual(hassan.summary.flags.map(f => f.code), ['TOTAL_NOT_FTE']);
  assert.equal(hassan.summary.totalDoe, 110);
  assert.equal((await view('uid-owner', 'fac-002', '2027-28')).confirmation.status, 'not_confirmed');
  // The synthetic module is used by the Testing demo only, never by the Firebase / SQL seeds or the server.
  const users = [];
  const walk = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) { if (!['node_modules', '.git', '.deploy-static'].includes(e.name)) walk(p); } else if (/\.js$/.test(e.name) && /base-doe-seed/.test(fs.readFileSync(p, 'utf8'))) users.push(path.relative(path.join(__dirname, '..'), p).replace(/\\/g, '/')); } };
  for (const dir of ['server', 'tools', 'frontend', 'database']) walk(path.join(__dirname, '..', dir));
  assert.deepEqual(users.sort(), ['tools/pages-demo-api/repos/doe.js']);
});

test('confirm one Faculty: year-end values for the whole year, no Office override, recorded and audited', async () => {
  const { store, call, id, view } = setup();
  // Selin Aydin has a 35% Office override in 2026-27; amend her Teaching base to 30% from January 1.
  let v = await view('uid-owner', 'fac-005', '2026-27');
  assert.equal((await call('uid-owner', 'POST', `/api/v1/doe/base-allocations/${id('fac-005')}`, { academicYear: '2026-27', expectedVersion: v.versionToken, mode: 'amend', reason: 'Synthetic test change', confirm: true, change: { categoryCode: 'teaching', allocationDoe: 30, effectiveFrom: '2027-01-01', documentReference: 'Amendment 2026-044' } })).status, 200);
  v = await view('uid-owner', 'fac-005', '2026-27');
  // Keep 2026-27 valid for confirmation: Service takes the freed 10% from January 1.
  await call('uid-owner', 'POST', `/api/v1/doe/base-allocations/${id('fac-005')}`, { academicYear: '2026-27', expectedVersion: v.versionToken, mode: 'amend', reason: 'Synthetic test change', confirm: true, change: { categoryCode: 'service_admin', allocationDoe: 60, effectiveFrom: '2027-01-01', documentReference: 'Amendment 2026-044' } });
  const next = await view('uid-owner', 'fac-005', '2027-28');
  assert.equal(next.confirmation.status, 'not_confirmed');
  assert.deepEqual(next.confirmation.suggestion.values, { teaching: 30, research: 10, service_admin: 60 });
  assert.equal(next.confirmation.suggestion.eligible, true);
  const denied = await call('uid-adfa-regular', 'POST', `/api/v1/doe/base-allocations/${id('fac-005')}/confirm`, { academicYear: '2027-28', expectedVersion: next.versionToken, reference: 'Confirmed same as 2026-27' });
  assert.equal(denied.status, 403);
  const done = await call('uid-adfa-general', 'POST', `/api/v1/doe/base-allocations/${id('fac-005')}/confirm`, { academicYear: '2027-28', expectedVersion: next.versionToken, reference: 'Confirmed same as 2026-27' });
  assert.equal(done.status, 200);
  const c = done.body.baseAllocations;
  assert.equal(c.confirmation.status, 'confirmed');
  assert.equal(c.confirmation.sourceAcademicYear, '2026-27');
  assert.equal(c.confirmation.reference, 'Confirmed same as 2026-27');
  assert.ok(c.confirmation.confirmedBy && c.confirmation.confirmedAtUtc);
  const teaching = c.categories.find(x => x.categoryCode === 'teaching');
  assert.deepEqual(teaching.entries.map(e => [e.allocationDoe, e.effectiveFrom, e.effectiveTo]), [[30, '2027-05-01', '2028-04-30']], 'no amendment dates carried');
  assert.equal(c.teachingTarget.overrideDoe, null, 'Office override is not carried');
  assert.equal(c.teachingTarget.effectiveTargetDoe, 30);
  const again = await call('uid-owner', 'POST', `/api/v1/doe/base-allocations/${id('fac-005')}/confirm`, { academicYear: '2027-28', expectedVersion: c.versionToken, reference: 'again' });
  assert.deepEqual([again.status, again.body.error.code], [409, 'BASE_DOE_ALREADY_RECORDED']);
  // Editing after confirmation shows "Confirmed, then edited".
  const edited = await call('uid-owner', 'POST', `/api/v1/doe/base-allocations/${id('fac-005')}`, { academicYear: '2027-28', expectedVersion: c.versionToken, mode: 'amend', reason: 'Synthetic test change', confirm: true, change: { categoryCode: 'research', allocationDoe: 12, documentReference: 'Correction 2027-001' } });
  assert.equal(edited.body.baseAllocations.confirmation.status, 'modified');
  // Change History records the confirmation for administrators.
  const history = JSON.stringify((await call('uid-owner', 'GET', '/api/v1/change-history?scope=dashboard&academicYear=2027-28')).body);
  assert.match(history, /Confirmed from/);
  assert.match(history, /2026-27/);
  void store;
});

test('bulk confirmation: preview, selection and exclusions', async () => {
  const { call, id, view } = setup();
  // Make one previous year invalid and one incomplete.
  let v = await view('uid-owner', 'fac-008', '2026-27');
  await call('uid-owner', 'POST', `/api/v1/doe/base-allocations/${id('fac-008')}`, { academicYear: '2026-27', expectedVersion: v.versionToken, mode: 'amend', reason: 'Synthetic test change', confirm: true, change: { categoryCode: 'service_admin', allocationDoe: 70, documentReference: 'Test: invalid total' } });
  v = await view('uid-owner', 'fac-012', '2026-27');
  const research = v.categories.find(c => c.categoryCode === 'research').entries[0];
  await call('uid-owner', 'DELETE', `/api/v1/doe/base-allocations/${id('fac-012')}/${research.allocationId}`, { academicYear: '2026-27', expectedVersion: v.versionToken, documentReference: 'Test: incomplete', reason: 'Synthetic test removal', confirm: true });
  const preview = (await call('uid-owner', 'GET', '/api/v1/doe/base-allocations?academicYear=2027-28')).body.confirmationPreview;
  const row = legacy => preview.faculty.find(f => f.facultyId === id(legacy));
  assert.equal(preview.sourceAcademicYear, '2026-27');
  assert.equal(preview.canEdit, true);
  assert.deepEqual(row('fac-004').reasons.map(r => r.code), ['ALREADY_RECORDED']);
  assert.deepEqual(row('fac-008').reasons.map(r => r.code), ['TOTAL_NOT_FTE']);
  assert.deepEqual(row('fac-012').reasons.map(r => r.code), ['MISSING']);
  assert.equal(row('fac-002').eligible, true);
  const pick = ['fac-002', 'fac-008', 'fac-004'].map(l => ({ facultyId: id(l), expectedVersion: row(l).versionToken }));
  const result = (await call('uid-owner', 'POST', '/api/v1/doe/base-allocations/confirmations', { academicYear: '2027-28', reference: 'Bulk: confirmed same as 2026-27', faculty: pick })).body.confirmations;
  assert.deepEqual(result.confirmed, [id('fac-002')]);
  assert.deepEqual(result.skipped.map(s => s.code).sort(), ['BASE_DOE_ALREADY_RECORDED', 'BASE_DOE_NOT_ELIGIBLE']);
  const regular = await call('uid-adfa-regular', 'GET', '/api/v1/doe/base-allocations?academicYear=2027-28');
  assert.equal(regular.body.confirmationPreview.canEdit, false);
  assert.equal((await call('uid-adfa-regular', 'POST', '/api/v1/doe/base-allocations/confirmations', { academicYear: '2027-28', reference: 'x x x', faculty: pick })).status, 403);
  assert.equal((await call('uid-fac-001', 'GET', '/api/v1/doe/base-allocations?academicYear=2027-28')).status, 403);
});

test('SQL backend without the base allocation writer answers 501 for confirmation', async () => {
  const { createDoeApi } = require('../server/src/doe/doe-api.js');
  const api = createDoeApi({ verifyToken: async () => ({ uid: 'u1' }), findUser: async () => ({ active: true, baseRole: 'owner' }), repository: {}, calculationService: {}, writeGates: { doeAdmin: true } });
  assert.equal((await api.baseConfirmationPreview('t', { academicYear: '2027-28' })).status, 501);
  assert.equal((await api.confirmBaseAllocation('t', '00000000-0000-4000-8000-000000000001', { academicYear: '2027-28', expectedVersion: '0000000000000000', reference: 'abc' })).status, 501);
});
