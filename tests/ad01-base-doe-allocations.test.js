'use strict';
// AD-01: Admin edits each Faculty member's base DOE by category and year.
// Decisions (ADFAD Office / Alex):
// - Teaching plus the ten DoeFacultyAllocation categories, as dated values.
// - Annual base is weighted by calendar days over May 1 - April 30; the
//   annual Teaching base is the Teaching target unless a whole-year Office
//   override is set. An as-of view shows the value on any date.
// - Every change needs a document reference; a link is optional.
// - View: Developer, Owner / ADFA General, Administrator / ADFA Regular.
//   Edit: Developer and Owner / ADFA General only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const policy = require('../frontend/scripts/doe-base-allocation-policy.js');
const { createStore } = require('../tools/pages-demo-api/store.js');
const { createDemoRuntime } = require('../tools/pages-demo-api/runtime.js');

const row = (id, code, value, from, to) => ({ allocationId: id, categoryCode: code, allocationDoe: value, effectiveFrom: from, effectiveTo: to, active: true });

test('annual base is weighted by calendar days over May 1 - April 30', () => {
  const amended = [row('a', 'teaching', 40, '2026-05-01', '2026-12-31'), row('b', 'teaching', 30, '2027-01-01', '2027-04-30')];
  const annual = policy.annualBase(amended, '2026-27');
  assert.equal(annual.totalDays, 365);
  assert.equal(annual.value.toFixed(2), '36.71');
  assert.equal(policy.valueOn(amended, '2026-12-31'), 40);
  assert.equal(policy.valueOn(amended, '2027-01-01'), 30);
  // 2027-28 includes 29 February 2028.
  assert.equal(policy.yearBounds('2027-28').days, 366);
});

test('a category that does not cover the whole year is Incomplete or Missing, never zero', () => {
  const partial = policy.annualBase([row('b', 'teaching', 30, '2027-01-01', '2027-04-30')], '2026-27');
  assert.deepEqual([partial.value, partial.complete, partial.coveredDays, partial.missing], [null, false, 120, false]);
  const none = policy.annualBase([], '2026-27');
  assert.deepEqual([none.value, none.missing], [null, true]);
  const zero = policy.annualBase([row('z', 'research', 0, '2026-05-01', '2027-04-30')], '2026-27');
  assert.deepEqual([zero.value, zero.complete], [0, true]);
});

test('a dated value trims, splits or supersedes only the dates it covers', () => {
  const full = [row('x', 'teaching', 40, '2026-05-01', '2027-04-30')];
  assert.deepEqual(policy.planChange(full, { categoryCode: 'teaching', effectiveFrom: '2027-01-01', effectiveTo: '2027-04-30' }),
    [{ type: 'trim', allocationId: 'x', effectiveFrom: '2026-05-01', effectiveTo: '2026-12-31' }]);
  assert.deepEqual(policy.planChange(full, { categoryCode: 'teaching', effectiveFrom: '2027-01-01', effectiveTo: '2027-02-28' }).map(op => op.type), ['trim', 'continue']);
  assert.deepEqual(policy.planChange(full, { categoryCode: 'teaching', effectiveFrom: '2026-05-01', effectiveTo: '2027-04-30' }), [{ type: 'supersede', allocationId: 'x' }]);
  assert.deepEqual(policy.planChange(full, { categoryCode: 'research', effectiveFrom: '2026-05-01', effectiveTo: '2027-04-30' }), []);
});

test('changes are validated: category, 0-100, dates inside the year, document reference', () => {
  const bad = policy.validateChange({ categoryCode: 'service', allocationDoe: 120, effectiveFrom: '2026-04-30', documentReference: '' }, '2026-27');
  assert.equal(bad.errors.length, 4);
  const ok = policy.validateChange({ categoryCode: 'service_admin', allocationDoe: '0', documentReference: 'Contract letter 2026-07-01' }, '2026-27');
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.change.allocationDoe, 0);
  assert.equal(ok.change.effectiveFrom, '2026-05-01');
  assert.equal(ok.change.effectiveTo, '2027-04-30');
  assert.equal(policy.CATEGORIES.length, 11);
});

function setup() {
  const store = createStore({ autoLoadFixture: true });
  const route = createDemoRuntime(store);
  const call = async (uid, method, url, body) => {
    const r = await route(new Request('https://pages-demo.invalid' + url, { method, headers: { authorization: 'Bearer demo-token-' + uid, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }));
    return { status: r.status, body: r.jsonBody };
  };
  return { store, call };
}
const base = f => '/api/v1/doe/base-allocations/' + f;
const get = (call, uid, f) => call(uid, 'GET', base(f) + '?academicYear=2026-27');
// AD-03: changing a recorded value is a contract amendment with a reason and explicit confirmation.
const save = (call, uid, f, version, change) => call(uid, 'POST', base(f), { academicYear: '2026-27', expectedVersion: version, mode: 'amend', reason: 'Synthetic test change', confirm: true, change });

test('view and edit permissions by role', async () => {
  const { store, call } = setup();
  const f = store.tables.faculty.find(x => x.active).facultyId;
  const expected = {
    'uid-developer': [200, true], 'uid-owner': [200, true], 'uid-adfa-general': [200, true],
    'uid-admin': [200, false], 'uid-adfa-regular': [200, false],
    'uid-fac-001': [403, false], 'uid-hicc-1': [403, false], 'uid-visc-1': [403, false], 'uid-adc-1': [403, false], 'uid-lab-1': [403, false], 'uid-otheroffice': [403, false]
  };
  for (const [uid, [viewStatus, canEdit]] of Object.entries(expected)) {
    const view = await get(call, uid, f);
    assert.equal(view.status, viewStatus, uid + ' view');
    if (viewStatus === 200) assert.equal(view.body.baseAllocations.canEdit, canEdit, uid + ' canEdit');
    const version = (await get(call, 'uid-owner', f)).body.baseAllocations.versionToken;
    const saved = await save(call, uid, f, version, { categoryCode: 'research', allocationDoe: 20, documentReference: 'Role check ' + uid });
    assert.equal(saved.status, canEdit ? 200 : 403, uid + ' save');
  }
});

test('contract amendment: dated Teaching base sets the annual Teaching target; Office override still wins', async () => {
  const { store, call } = setup();
  const target = store.tables.targets.find(t => t.overrideDoe === null && t.active);
  const withOverride = store.tables.targets.find(t => t.overrideDoe !== null && t.active);
  for (const t of [target, withOverride]) {
    const contract = t.contractTeachingDoe, override = t.overrideDoe;
    const view = (await get(call, 'uid-owner', t.facultyId)).body.baseAllocations;
    assert.equal(view.categories[0].annual.value, contract, 'seeded from the existing Teaching contract value');
    const r = await save(call, 'uid-owner', t.facultyId, view.versionToken, { categoryCode: 'teaching', allocationDoe: 30, effectiveFrom: '2027-01-01', documentReference: 'Contract amendment 2026-031' });
    assert.equal(r.status, 200);
    const expected = policy.round((contract * 245 + 30 * 120) / 365);
    assert.equal(r.body.baseAllocations.teachingTarget.annualBaseDoe, expected);
    const ws = (await call('uid-owner', 'GET', `/api/v1/doe/worksheet?facultyId=${t.facultyId}&academicYear=2026-27`)).body.worksheet.target;
    assert.equal(ws.contractTeachingDoe, expected);
    assert.equal(ws.effectiveTargetDoe, override ?? expected);
  }
});

test('explicit zero, removal (Incomplete -> Needs Review), stale page, audit and Teaching Assignments untouched', async () => {
  const { store, call } = setup();
  const t = store.tables.targets.find(x => x.overrideDoe === null && x.active);
  const sessionsBefore = JSON.stringify(store.tables.sessions);
  let view = (await get(call, 'uid-adfa-general', t.facultyId)).body.baseAllocations;
  const zero = await save(call, 'uid-adfa-general', t.facultyId, view.versionToken, { categoryCode: 'research', allocationDoe: 0, documentReference: 'Contract letter 2026-07-01' });
  assert.equal(zero.status, 200);
  assert.equal(zero.body.baseAllocations.categories.find(c => c.categoryCode === 'research').annual.value, 0);
  const stale = await save(call, 'uid-adfa-general', t.facultyId, view.versionToken, { categoryCode: 'research', allocationDoe: 5, documentReference: 'Stale page' });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, 'BASE_DOE_CHANGED');
  view = zero.body.baseAllocations;
  const teaching = view.categories[0].entries[0];
  const removed = await call('uid-adfa-general', 'DELETE', base(t.facultyId) + '/' + teaching.allocationId, { academicYear: '2026-27', expectedVersion: view.versionToken, documentReference: 'Contract withdrawn 2026-12-01', reason: 'Contract withdrawn', confirm: true });
  assert.equal(removed.status, 200);
  const after = removed.body.baseAllocations;
  assert.equal(after.categories[0].annual.missing, true);
  assert.equal(after.teachingTarget.effectiveTargetDoe, null);
  assert.equal(after.teachingTarget.source, 'needs_review');
  const noRef = await call('uid-adfa-general', 'DELETE', base(t.facultyId) + '/' + teaching.allocationId, { academicYear: '2026-27', expectedVersion: after.versionToken, documentReference: '', reason: 'No reference', confirm: true });
  assert.equal(noRef.status, 422);
  const history = (await call('uid-owner', 'GET', '/api/v1/change-history?scope=dashboard&academicYear=2026-27')).body;
  const entries = JSON.stringify(history.rows);
  assert.match(entries, /Base DOE values/);
  assert.match(entries, /Contract letter 2026-07-01/);
  assert.match(entries, /Contract withdrawn 2026-12-01/);
  // Base DOE history is for administrators only, not the Faculty member.
  const facultyUid = store.tables.users.find(u => u.facultyId === t.facultyId && u.active)?.firebaseUid;
  if (facultyUid) {
    const own = (await call(facultyUid, 'GET', '/api/v1/change-history?scope=dashboard&academicYear=2026-27')).body;
    assert.doesNotMatch(JSON.stringify(own), /Base DOE values/);
  }
  assert.equal(JSON.stringify(store.tables.sessions), sessionsBefore, 'Teaching Assignments are unchanged');
});

test('SQL backend without a base allocation writer answers 501, not a silent success', async () => {
  const { createDoeApi } = require('../server/src/doe/doe-api.js');
  const api = createDoeApi({ verifyToken: async () => ({ uid: 'u1' }), findUser: async () => ({ active: true, baseRole: 'owner' }), repository: {}, calculationService: {}, writeGates: { doeAdmin: true } });
  const r = await api.baseAllocations('token', '00000000-0000-4000-8000-000000000001', { academicYear: '2026-27' });
  assert.equal(r.status, 501);
  assert.equal(r.body.error.code, 'BASE_DOE_NOT_SUPPORTED');
});

test('Faculty Dashboard loads the base DOE scripts on the Testing site', () => {
  const html = fs.readFileSync(path.join(__dirname, '../frontend/pages/faculty-admin.html'), 'utf8');
  assert.match(html, /doe-base-allocation-policy\.js"><\/script><script src="faculty-admin-doe-manual\.js"><\/script><script src="faculty-admin-doe-base\.js"/);
  const assets = JSON.parse(fs.readFileSync(path.join(__dirname, '../tools/static-assets.paws.json'), 'utf8'));
  for (const file of ['doe-base-allocation-policy.js', 'faculty-admin-doe-base.js']) assert.ok(assets.includes(file), file);
});
