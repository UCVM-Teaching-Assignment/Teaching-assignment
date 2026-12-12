'use strict';

// AD-03: base DOE write path. Safe retries, stale-page refusal, amendment,
// data-entry correction and reversal with reason, document reference, preview
// and explicit confirmation; role limits; discrepancies reported, not repaired;
// and the SQL repository contract for migration 060.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createStore } = require('../tools/pages-demo-api/store.js');
const { createDemoRuntime } = require('../tools/pages-demo-api/runtime.js');
const { diffOperations } = require('../server/src/doe/doe-base-allocation-service.js');
const { createSqlDoeBaseAllocationRepository } = require('../server/src/data/sql-doe-base-allocation-repository.js');

const REQ = n => `0a030000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function setup() {
  const store = createStore({ autoLoadFixture: true });
  const route = createDemoRuntime(store);
  const call = async (uid, method, url, body) => {
    const r = await route(new Request('https://pages-demo.invalid' + url, { method, headers: { authorization: 'Bearer demo-token-' + uid, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }));
    return { status: r.status, body: r.jsonBody };
  };
  const id = legacy => store.tables.faculty.find(f => f.legacyId === legacy).facultyId;
  const base = legacy => `/api/v1/doe/base-allocations/${id(legacy)}`;
  const view = async (legacy, uid = 'uid-owner') => (await call(uid, 'GET', `${base(legacy)}?academicYear=2026-27`)).body.baseAllocations;
  const history = async (legacy, uid = 'uid-owner') => (await call(uid, 'GET', `${base(legacy)}/history?academicYear=2026-27`)).body.baseAllocationHistory;
  return { store, call, id, base, view, history };
}
const amend = (v, extra = {}) => ({ academicYear: '2026-27', expectedVersion: v.versionToken, mode: 'amend', reason: 'Contract amendment from January', confirm: true,
  change: { categoryCode: 'teaching', allocationDoe: 30, effectiveFrom: '2027-01-01', documentReference: 'Amendment 2026-031' }, ...extra });

test('a recorded value is changed only by an amendment or a correction with a reason, a document reference and confirmation', async () => {
  const { call, base, view } = setup();
  const v = await view('fac-002');
  const plain = await call('uid-owner', 'POST', base('fac-002'), { academicYear: '2026-27', expectedVersion: v.versionToken, change: { categoryCode: 'teaching', allocationDoe: 30, effectiveFrom: '2027-01-01', documentReference: 'Amendment 2026-031' } });
  assert.deepEqual([plain.status, plain.body.error.code], [422, 'BASE_DOE_MODE_REQUIRED']);
  const noReason = await call('uid-owner', 'POST', base('fac-002'), amend(v, { reason: '' }));
  assert.deepEqual([noReason.status, noReason.body.error.code], [422, 'BASE_DOE_INVALID']);
  const noRef = await call('uid-owner', 'POST', base('fac-002'), amend(v, { change: { categoryCode: 'teaching', allocationDoe: 30, effectiveFrom: '2027-01-01', documentReference: '' } }));
  assert.equal(noRef.status, 422);
  const unconfirmed = await call('uid-owner', 'POST', base('fac-002'), amend(v, { confirm: false }));
  assert.deepEqual([unconfirmed.status, unconfirmed.body.error.code], [422, 'BASE_DOE_CONFIRMATION_REQUIRED']);
  assert.equal((await view('fac-002')).versionToken, v.versionToken, 'nothing was written');
});

test('preview shows before/after and the Teaching target effect without writing', async () => {
  const { call, base, view, store, id } = setup();
  const v = await view('fac-002');
  const targetBefore = JSON.stringify(store.tables.targets.find(t => t.facultyId === id('fac-002') && t.academicYear === '2026-27'));
  const p = await call('uid-owner', 'POST', base('fac-002'), amend(v, { preview: true, confirm: false }));
  assert.equal(p.status, 200);
  const preview = p.body.preview;
  assert.equal(preview.action, 'amend');
  assert.equal(preview.needsReason, true);
  assert.equal(preview.before.length, 1);
  assert.deepEqual(preview.after.map(r => [r.allocationDoe, r.effectiveFrom, r.effectiveTo]).sort(), [[30, '2027-01-01', '2027-04-30'], [v.teachingTarget.annualBaseDoe, '2026-05-01', '2026-12-31']].sort());
  assert.equal(preview.teachingTarget.before.annualBaseDoe, v.teachingTarget.annualBaseDoe);
  assert.equal(preview.teachingTarget.after.annualBaseDoe, Math.round(((v.teachingTarget.annualBaseDoe * 245 + 30 * 120) / 365) * 1e4) / 1e4);
  assert.equal((await view('fac-002')).versionToken, v.versionToken);
  assert.equal(JSON.stringify(store.tables.targets.find(t => t.facultyId === id('fac-002') && t.academicYear === '2026-27')), targetBefore);
  // ADFA Regular may look, not change: preview is a change in waiting, so it is refused too.
  assert.equal((await call('uid-adfa-regular', 'POST', base('fac-002'), amend(v, { preview: true }))).status, 403);
});

test('a retried request is saved once; the same request ID with a different change is refused; a stale page is refused', async () => {
  const { call, base, view, history } = setup();
  const v = await view('fac-002');
  const first = await call('uid-owner', 'POST', base('fac-002'), amend(v, { requestId: REQ(1) }));
  assert.equal(first.status, 200);
  assert.equal(first.body.baseAllocations.receipt.idempotentReplay, false);
  const retry = await call('uid-owner', 'POST', base('fac-002'), amend(v, { requestId: REQ(1) }));
  assert.equal(retry.status, 200, 'a retry after a lost response is not a stale page');
  assert.equal(retry.body.baseAllocations.receipt.idempotentReplay, true);
  assert.equal(retry.body.baseAllocations.versionToken, first.body.baseAllocations.versionToken);
  assert.equal((await history('fac-002')).changes.length, 1, 'one change, one receipt');
  const reused = await call('uid-owner', 'POST', base('fac-002'), amend(v, { requestId: REQ(1), reason: 'A different change' }));
  assert.deepEqual([reused.status, reused.body.error.code], [409, 'BASE_DOE_RECEIPT_CONFLICT']);
  const stale = await call('uid-owner', 'POST', base('fac-002'), amend(v, { requestId: REQ(2), change: { categoryCode: 'research', allocationDoe: 5, documentReference: 'Stale page' } }));
  assert.deepEqual([stale.status, stale.body.error.code], [409, 'BASE_DOE_CHANGED']);
});

test('data-entry correction keeps the original record and its dates; reversal restores the earlier state and keeps both records', async () => {
  const { call, base, view, history, store, id } = setup();
  let v = await view('fac-002');
  const research = v.categories.find(c => c.categoryCode === 'research').entries[0];
  const corrected = await call('uid-adfa-general', 'POST', base('fac-002'), { academicYear: '2026-27', expectedVersion: v.versionToken, mode: 'correct', allocationId: research.allocationId, reason: 'Typed the wrong value', confirm: true, requestId: REQ(3),
    change: { allocationDoe: research.allocationDoe + 5, documentReference: 'Contract letter 2026-07-01' } });
  assert.equal(corrected.status, 200);
  v = corrected.body.baseAllocations;
  const entries = v.categories.find(c => c.categoryCode === 'research').entries;
  assert.deepEqual(entries.map(e => [e.allocationDoe, e.effectiveFrom, e.effectiveTo]), [[research.allocationDoe + 5, research.effectiveFrom, research.effectiveTo]]);
  const kept = store.bag('doeBaseAllocations').find(r => r.allocationId === research.allocationId);
  assert.deepEqual([kept.active, kept.deactivatedReason, kept.allocationDoe], [false, 'corrected', research.allocationDoe], 'the original is kept, not overwritten');

  let h = await history('fac-002');
  assert.equal(h.changes[0].action, 'correct');
  assert.equal(h.changes[0].canReverse, true);
  const preview = await call('uid-owner', 'POST', `${base('fac-002')}/reverse`, { academicYear: '2026-27', expectedVersion: v.versionToken, receiptId: REQ(3), preview: true });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.preview.reverses.receiptId, REQ(3));
  const noConfirm = await call('uid-owner', 'POST', `${base('fac-002')}/reverse`, { academicYear: '2026-27', expectedVersion: v.versionToken, receiptId: REQ(3), reason: 'Correction was not needed', documentReference: 'Email 2026-12-09' });
  assert.equal(noConfirm.body.error.code, 'BASE_DOE_CONFIRMATION_REQUIRED');
  const reversed = await call('uid-owner', 'POST', `${base('fac-002')}/reverse`, { academicYear: '2026-27', expectedVersion: v.versionToken, receiptId: REQ(3), reason: 'Correction was not needed', documentReference: 'Email 2026-12-09', confirm: true, requestId: REQ(4) });
  assert.equal(reversed.status, 200);
  assert.deepEqual(reversed.body.baseAllocations.categories.find(c => c.categoryCode === 'research').entries.map(e => [e.allocationId, e.allocationDoe]), [[research.allocationId, research.allocationDoe]]);
  h = await history('fac-002');
  assert.deepEqual(h.changes.map(c => [c.action, c.reversedByReceiptId, c.reversesReceiptId]), [['reverse', null, REQ(3)], ['correct', REQ(4), null]], 'original and reversal both stay in history');
  assert.ok(h.changes.every(c => c.canReverse === false));
  const again = await call('uid-owner', 'POST', `${base('fac-002')}/reverse`, { academicYear: '2026-27', expectedVersion: reversed.body.baseAllocations.versionToken, receiptId: REQ(3), reason: 'again', documentReference: 'again', confirm: true });
  assert.equal(again.status, 409);
  const audit = JSON.stringify(store.tables.history);
  assert.match(audit, /faculty_doe_base_correct/);
  assert.match(audit, /faculty_doe_base_reverse/);
  assert.ok(id('fac-002'));
});

test('a reversal never overwrites a later change that still stands', async () => {
  const { call, base, view, history } = setup();
  let v = await view('fac-002');
  v = (await call('uid-owner', 'POST', base('fac-002'), amend(v, { requestId: REQ(5) }))).body.baseAllocations;
  const later = await call('uid-owner', 'POST', base('fac-002'), amend(v, { requestId: REQ(6), change: { categoryCode: 'teaching', allocationDoe: 25, effectiveFrom: '2027-03-01', documentReference: 'Amendment 2027-002' } }));
  assert.equal(later.status, 200);
  v = later.body.baseAllocations;
  const h = await history('fac-002');
  assert.deepEqual(h.changes.map(c => [c.receiptId, c.canReverse]), [[REQ(6), true], [REQ(5), false]]);
  const blocked = await call('uid-owner', 'POST', `${base('fac-002')}/reverse`, { academicYear: '2026-27', expectedVersion: v.versionToken, receiptId: REQ(5), reason: 'Undo first amendment', documentReference: 'Email', confirm: true });
  assert.deepEqual([blocked.status, blocked.body.error.code], [409, 'BASE_DOE_REVERSAL_BLOCKED']);
  // Reverse the later change first; the Teaching target follows each step.
  const back = await call('uid-owner', 'POST', `${base('fac-002')}/reverse`, { academicYear: '2026-27', expectedVersion: v.versionToken, receiptId: REQ(6), reason: 'Entered too early', documentReference: 'Email', confirm: true });
  assert.equal(back.status, 200);
  assert.equal(back.body.baseAllocations.teachingTarget.annualBaseDoe, (await call('uid-owner', 'GET', `${base('fac-002')}?academicYear=2026-27`)).body.baseAllocations.teachingTarget.annualBaseDoe);
});

test('roles: ADFA Regular and Administrator see values and history but cannot change, reverse or preview; Faculty see nothing', async () => {
  const { call, base, view, history } = setup();
  const v = await view('fac-002');
  await call('uid-owner', 'POST', base('fac-002'), amend(v, { requestId: REQ(7) }));
  for (const uid of ['uid-adfa-regular', 'uid-admin']) {
    const h = await history('fac-002', uid);
    assert.equal(h.canEdit, false);
    assert.equal(h.changes.length, 1);
    assert.equal(h.changes[0].reason, 'Contract amendment from January');
    const now = await view('fac-002', uid);
    assert.equal((await call(uid, 'POST', `${base('fac-002')}/reverse`, { academicYear: '2026-27', expectedVersion: now.versionToken, receiptId: REQ(7), reason: 'x x x', documentReference: 'x x x', confirm: true })).status, 403);
    assert.equal((await call(uid, 'POST', base('fac-002'), amend(now, { requestId: REQ(8) }))).status, 403);
  }
  assert.equal((await call('uid-fac-001', 'GET', `${base('fac-002')}/history?academicYear=2026-27`)).status, 403);
  assert.equal((await call('uid-developer', 'GET', `${base('fac-002')}/history?academicYear=2026-27`)).body.baseAllocationHistory.canEdit, true);
});

test('Teaching Assignments and Published DOE are untouched; discrepancies are reported, never repaired', async () => {
  const { call, base, view, store, id } = setup();
  const sessions = JSON.stringify(store.tables.sessions);
  const published = JSON.stringify(Object.entries(store.tables).filter(([k]) => /publication|calculation/i.test(k)));
  const v = await view('fac-002');
  await call('uid-owner', 'POST', base('fac-002'), amend(v, { requestId: REQ(9) }));
  assert.equal(JSON.stringify(store.tables.sessions), sessions);
  assert.equal(JSON.stringify(Object.entries(store.tables).filter(([k]) => /publication|calculation/i.test(k))), published);
  // Simulate an import that changes the Teaching target after dated Teaching exists.
  const target = store.tables.targets.find(t => t.facultyId === id('fac-002') && t.academicYear === '2026-27');
  target.contractTeachingDoe = 50;
  const r = await call('uid-adfa-regular', 'GET', '/api/v1/doe/base-allocations/discrepancies?academicYear=2026-27');
  assert.equal(r.status, 200);
  const found = r.body.baseAllocationDiscrepancies.discrepancies.find(d => d.facultyId === id('fac-002'));
  assert.equal(found.kind, 'teaching_target_mismatch');
  assert.equal(found.contractTeachingDoe, 50);
  assert.equal(target.contractTeachingDoe, 50, 'not repaired');
  assert.equal((await call('uid-fac-001', 'GET', '/api/v1/doe/base-allocations/discrepancies?academicYear=2026-27')).status, 403);
});

test('operations: values are never updated in place; a synthesized Teaching row is stored the first time it is kept', () => {
  const synthetic = { allocationId: 's', categoryCode: 'teaching', allocationDoe: 40, effectiveFrom: '2026-05-01', effectiveTo: '2027-04-30', synthetic: true, active: true };
  const legacy = { allocationId: 'r', categoryCode: 'research', allocationDoe: 30, effectiveFrom: '2026-05-01', effectiveTo: '2027-04-30', active: true };
  const next = [{ ...synthetic, effectiveTo: '2026-12-31' }, { ...legacy, active: false, deactivatedReason: 'corrected' },
    { allocationId: 'n', categoryCode: 'teaching', allocationDoe: 30, effectiveFrom: '2027-01-01', effectiveTo: '2027-04-30', active: true }];
  const ops = diffOperations([synthetic, legacy], next, 'amend');
  assert.deepEqual(ops.map(o => [o.op, o.allocationId]), [['insert', 's'], ['deactivate', 'r'], ['insert', 'n']]);
  assert.equal(ops[0].effectiveTo, '2026-12-31');
  assert.equal(ops[1].deactivatedReason, 'corrected');
  assert.ok(ops.every(o => o.op !== 'update'));
  assert.deepEqual(diffOperations([synthetic], [{ ...synthetic, active: false }], 'amend'), [], 'a superseded synthesized row is never stored');
});

test('SQL repository: procedures with the actor, Teaching synthesized from the contract value, errors mapped, values bound as text', async () => {
  const calls = [];
  const faculty = '11111111-2222-4333-8444-555555555555';
  const db = { async query(text, params) {
    calls.push({ text, params });
    if (/GetFacultyBaseAllocations/.test(text)) return [{ responseJson: JSON.stringify({ faculty: { facultyId: faculty, displayName: 'Synthetic', fte: 1, active: true }, revision: 3,
      target: { contractTeachingDoe: 40, overrideDoe: null, effectiveTargetDoe: 40, source: 'Faculty Master List' },
      rows: [{ allocationId: 'a', categoryCode: 'research', allocationDoe: 30, effectiveFrom: '2026-05-01', effectiveTo: '2027-04-30', legacyAdditive: true, active: true }] }) }];
    if (/ApplyFacultyBaseAllocationChange/.test(text)) { if (params.ExpectedRevision !== 3) throw Object.assign(new Error('BASE_DOE_CHANGED'), { number: 53062 }); return [{ responseJson: JSON.stringify({ receiptId: params.ReceiptId, revision: 4, idempotentReplay: false }) }]; }
    return [{ responseJson: '[]' }];
  } };
  const repo = createSqlDoeBaseAllocationRepository(db);
  const loaded = await repo.getFacultyBaseAllocations(faculty, '2026-27', { actorUid: 'owner-1' });
  assert.equal(calls[0].params.ActorFirebaseUid, 'owner-1');
  assert.equal(loaded.revision, 3);
  const teaching = loaded.rows.find(r => r.categoryCode === 'teaching');
  assert.deepEqual([teaching.synthetic, teaching.allocationDoe, teaching.effectiveFrom, teaching.effectiveTo], [true, 40, '2026-05-01', '2027-04-30']);
  assert.match(teaching.allocationId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal((await repo.getFacultyBaseAllocations(faculty, '2026-27', { actorUid: 'owner-1' })).rows.find(r => r.categoryCode === 'teaching').allocationId, teaching.allocationId, 'stable id');
  const input = { actorUid: 'owner-1', receiptId: REQ(1), requestSha256: 'a'.repeat(64), facultyId: faculty, academicYear: '2026-27', expectedRevision: 3, action: 'amend', reason: 'r', documentReference: 'd',
    operations: [], categories: ['teaching'], before: [], after: [], syncTeaching: true, teachingTarget: { contractTeachingDoe: 36.7123 } };
  const saved = await repo.applyBaseAllocationChange(input);
  assert.deepEqual(saved, { receiptId: REQ(1), revision: 4, idempotentReplay: false });
  const apply = calls.find(c => /ApplyFacultyBaseAllocationChange/.test(c.text));
  assert.equal(apply.params.TeachingAnnualDoe, '36.7123');
  assert.equal(apply.params.SyncTeaching, 1);
  await assert.rejects(repo.applyBaseAllocationChange({ ...input, expectedRevision: 2 }), e => e.code === 'BASE_DOE_CHANGED' && e.status === 409);
  for (const name of ['GetFacultyBaseAllocations', 'ApplyFacultyBaseAllocationChange']) assert.ok(calls.some(c => c.text.includes(`paws_api.${name}`)));
});

test('SQL runtime serves base DOE through the 060 procedures and the dashboard ignores dated Teaching rows', () => {
  const root = path.join(__dirname, '..');
  const runtime = fs.readFileSync(path.join(root, 'server/src/runtime/swa-sql-runtime.js'), 'utf8');
  assert.match(runtime, /baseAllocationService: createDoeBaseAllocationService\(\{ repository: createSqlDoeBaseAllocationRepository\(db\) \}\)/);
  const dashboard = fs.readFileSync(path.join(root, 'server/src/data/sql-dashboard-repository.js'), 'utf8');
  assert.equal((dashboard.match(/AND a\.CategoryCode <> N'teaching'/g) || []).length, 2);
  const sql = fs.readFileSync(path.join(root, 'database/azure-sql/060_doe_base_allocation_write.sql'), 'utf8');
  assert.doesNotMatch(sql, /(?:INSERT|UPDATE|DELETE|MERGE)\s+(?:INTO\s+)?paws\.(?:DoePolicyPublication|DoeCalculationRecord)/i, 'base DOE never writes Published DOE');
  assert.match(sql, /LegacyAdditive bit NOT NULL CONSTRAINT DF_DoeFacultyAllocation_LegacyAdditive DEFAULT\s*\(1\)/);
});
