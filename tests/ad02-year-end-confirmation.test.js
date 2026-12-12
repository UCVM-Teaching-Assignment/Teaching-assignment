'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createStore } = require('../tools/pages-demo-api/store.js');
const { createDemoRuntime } = require('../tools/pages-demo-api/runtime.js');

const root = '/api/v1/doe/base-allocations';
const academicYear = '2027-28';

async function fixture({ additiveAtYearEnd }) {
  const store = createStore({ autoLoadFixture: true });
  const route = createDemoRuntime(store);
  const facultyId = store.tables.faculty.find(f => f.legacyId === 'fac-002').facultyId;
  const call = async (method, url, body) => {
    const r = await route(new Request('https://pages-demo.invalid' + url, {
      method, headers: { authorization: 'Bearer demo-token-uid-owner', 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {})
    }));
    assert.equal(r.status, 200, JSON.stringify(r.jsonBody));
    return r.jsonBody;
  };
  const byYear = (y) => call('GET', root + '/' + facultyId + '?academicYear=' + y);
  await byYear('2026-27');
  const rows = store.bag('doeBaseAllocations', () => []);
  const source = rows.filter(r => r.facultyId === facultyId && r.academicYear === '2026-27');
  const values = { teaching: 40, research: 30, service_admin: additiveAtYearEnd ? 20 : 30 };
  for (const [categoryCode, allocationDoe] of Object.entries(values)) {
    Object.assign(source.find(r => r.categoryCode === categoryCode), { allocationDoe });
  }
  const add = (effectiveFrom, effectiveTo, legacyAdditive) => rows.push({
    ...source.find(r => r.categoryCode === 'teaching'), allocationId: randomUUID(), categoryCode: 'clinical_teaching',
    effectiveFrom, effectiveTo, allocationDoe: 10, legacyAdditive
  });
  add('2026-05-01', '2026-12-31', !additiveAtYearEnd);
  add('2027-01-01', '2027-04-30', additiveAtYearEnd);
  return { call, facultyId, reload: async () => (await byYear(academicYear)).baseAllocations };
}

for (const { mode, additiveAtYearEnd } of [
  { mode: 'single', additiveAtYearEnd: true },
  { mode: 'bulk', additiveAtYearEnd: true },
  { mode: 'single', additiveAtYearEnd: false }
]) {
  test(mode + ' confirmation preserves the year-end counting mode: ' + (additiveAtYearEnd ? 'additive' : 'nested'), async () => {
    const { call, facultyId, reload } = await fixture({ additiveAtYearEnd });
    const before = await reload();
    const item = { facultyId, expectedVersion: before.versionToken };
    const reference = 'Fictional year-end confirmation';
    const preview = before.confirmation.suggestion;
    assert.deepEqual([preview.eligible, preview.totalDoe], [true, 100]);
    if (mode === 'bulk') {
      const { confirmationPreview } = await call('GET', root + '?academicYear=' + academicYear);
      const selected = confirmationPreview.faculty.find(row => row.facultyId === facultyId);
      assert.deepEqual([selected.eligible, selected.totalDoe], [true, 100]);
      const { confirmations } = await call('POST', root + '/confirmations', { academicYear, reference, faculty: [item] });
      assert.deepEqual(confirmations.confirmed, [facultyId]);
      assert.deepEqual(confirmations.skipped, []);
    } else {
      await call('POST', root + '/' + facultyId + '/confirm', { academicYear, reference, expectedVersion: item.expectedVersion });
    }
    const saved = await reload();
    assert.equal(saved.confirmation.status, 'confirmed');
    assert.equal(saved.summary.totalDoe, 100);
    assert.deepEqual(saved.summary.flags, []);
    assert.equal(saved.teachingTarget.effectiveTargetDoe, 40);
    const [entry] = saved.categories.find(c => c.categoryCode === 'clinical_teaching').entries;
    assert.equal(entry.legacyAdditive === true, additiveAtYearEnd);
    assert.deepEqual([entry.effectiveFrom, entry.effectiveTo], ['2027-05-01', '2028-04-30']);
  });
}
