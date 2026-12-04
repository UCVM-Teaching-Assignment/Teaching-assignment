'use strict';
// AD-02: synthetic base DOE for the Testing site (PAWS Frontend Demo) only.
// Fictional values approved by the ADFAD Office on 2026-12-04. Nothing here is
// University data, and this module is used only by tools/pages-demo-api: it is
// never part of the Firebase or SQL seeds, production, or Published data.
//
// 2026-27: Research and Service for every active Faculty member, so Teaching +
// Research + Service = FTE x 100. Teaching is the existing contract value.
// 2027-28 (Working, Testing only): two deliberate warning examples; everyone
// else starts Not Confirmed.

const APPROVED_REFERENCE = 'Synthetic demo allocation (AD-02, approved 2026-12-04)';
const WARNING_REFERENCE = 'Synthetic warning example (AD-02, Testing only)';

// legacyId: [research %, service %] for 2026-27.
const APPROVED_2026_27 = Object.freeze({
  'fac-001': [30, 30], 'fac-002': [40, 20], 'fac-003': [10, 50], 'fac-004': [55, 10], 'fac-005': [10, 50],
  'fac-006': [10, 50], 'fac-007': [45, 20], 'fac-008': [10, 50], 'fac-009': [32, 16], 'fac-010': [10, 55],
  'fac-011': [50, 10], 'fac-012': [10, 50], 'fac-013': [0, 30], 'fac-014': [45, 20]
});

// 2027-28 warning examples: Research missing; total not equal to FTE x 100.
const WARNINGS_2027_28 = Object.freeze({
  'fac-004': { teaching: 35, service_admin: 10 },
  'fac-011': { teaching: 40, research: 50, service_admin: 20 }
});

function baseDoeSeedRows({ faculty, uuidFor, stamp = '2026-12-04T17:00:00.000Z' }) {
  const rows = [], targets = [];
  const member = legacyId => faculty.find(f => f.legacyId === legacyId && f.active);
  const row = (f, academicYear, categoryCode, allocationDoe, documentReference) => {
    const start = Number(academicYear.slice(0, 4));
    rows.push({ allocationId: uuidFor(`base-doe:${f.facultyId}:${academicYear}:${categoryCode}`), facultyId: f.facultyId, academicYear, categoryCode, allocationDoe, effectiveFrom: `${start}-05-01`, effectiveTo: `${start + 1}-04-30`, documentReference, attachmentUrl: null, notes: null, active: true, createdAtUtc: stamp, updatedAtUtc: stamp, createdBy: 'seed' });
  };
  for (const [legacyId, [research, service]] of Object.entries(APPROVED_2026_27)) {
    const f = member(legacyId); if (!f) continue;
    row(f, '2026-27', 'research', research, APPROVED_REFERENCE);
    row(f, '2026-27', 'service_admin', service, APPROVED_REFERENCE);
  }
  for (const [legacyId, values] of Object.entries(WARNINGS_2027_28)) {
    const f = member(legacyId); if (!f) continue;
    for (const [code, value] of Object.entries(values)) row(f, '2027-28', code, value, WARNING_REFERENCE);
    targets.push({ doeFacultyTargetId: uuidFor(`target:${f.facultyId}:2027-28`), facultyId: f.facultyId, academicYear: '2027-28', active: true, contractTeachingDoe: values.teaching, effectiveTargetDoe: values.teaching, overrideDoe: null, overrideReason: null, overrideNotes: null, source: 'base_allocation', policyVersionId: null });
  }
  return { rows, targets };
}

module.exports = { baseDoeSeedRows, APPROVED_2026_27, WARNINGS_2027_28, APPROVED_REFERENCE, WARNING_REFERENCE };
