'use strict';

// AD-03: Faculty base DOE in Azure SQL (migration 060). Every read and write
// goes through paws_api procedures that check the actor's role from
// paws.UserProfile; the write procedure is the only way to change base DOE
// and runs as one transaction (retry check, revision, reversal rules, one
// value per day per category, Teaching target, receipt and audit).

const { createHash } = require('node:crypto');

const ERRORS = {
  53003: ['FORBIDDEN', 403, 'This account cannot change Faculty base DOE.'],
  53041: ['FACULTY_NOT_FOUND', 404, 'Faculty record was not found.'],
  53060: ['BASE_DOE_INVALID', 422, 'The base DOE change is not valid.'],
  53061: ['BASE_DOE_RECEIPT_CONFLICT', 409, 'This request was already used for a different change. Reload and try again.'],
  53062: ['BASE_DOE_CHANGED', 409, 'Base DOE changed since this page loaded. Reload and try again.'],
  53063: ['DOE_POLICY_REQUIRED', 400, 'A DOE policy version for this academic year is required before base DOE can be recorded.'],
  53064: ['BASE_DOE_OVERLAP', 409, 'Two values of the same category cover the same day.'],
  53065: ['BASE_DOE_REVERSAL_INVALID', 409, 'That change cannot be reversed.'],
  53066: ['BASE_DOE_REVERSAL_BLOCKED', 409, 'A later change to the same category still stands. Reverse the later change first, or record a new change.']
};

function mapError(error) {
  const known = ERRORS[Number(error?.number)];
  if (!known) throw error;
  throw Object.assign(new Error(known[2]), { code: known[0], status: known[1], cause: error });
}

function parse(rows, fallback) {
  const raw = rows?.[0]?.responseJson;
  if (raw === null || raw === undefined) return fallback;
  return JSON.parse(raw);
}

// Until the first dated Teaching value is stored, Teaching is the existing
// annual contract value (DoeFacultyTarget.ContractTeachingDoe) over the whole
// year. Its id is stable so a page's version token does not change on reload.
function syntheticTeaching(facultyId, academicYear, target) {
  if (!target || target.contractTeachingDoe === null || target.contractTeachingDoe === undefined) return null;
  const h = createHash('sha256').update(`base-doe-teaching:${String(facultyId).toLowerCase()}:${academicYear}`).digest('hex');
  const allocationId = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[parseInt(h[16], 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
  const start = Number(String(academicYear).slice(0, 4));
  return { allocationId, facultyId, academicYear, categoryCode: 'teaching', allocationDoe: Number(target.contractTeachingDoe), effectiveFrom: `${start}-05-01`, effectiveTo: `${start + 1}-04-30`,
    documentReference: target.source || 'Faculty Master List', sourceReference: 'DoeFacultyTarget.ContractTeachingDoe', attachmentUrl: null, notes: null, legacyAdditive: false, synthetic: true, active: true };
}

function createSqlDoeBaseAllocationRepository(db) {
  if (!db?.query) throw new TypeError('SQL query adapter required.');
  const exec = async (sql, params) => { try { return await db.query(sql, params); } catch (error) { return mapError(error); } };

  const repository = {
    async getFacultyBaseAllocations(facultyId, academicYear, { actorUid } = {}) {
      const data = parse(await exec('EXEC paws_api.GetFacultyBaseAllocations @ActorFirebaseUid=@ActorFirebaseUid,@FacultyId=@FacultyId,@AcademicYear=@AcademicYear',
        { ActorFirebaseUid: actorUid, FacultyId: facultyId, AcademicYear: academicYear }), null);
      if (!data || !data.faculty) return null;
      const target = data.target ? { ...data.target, contractTeachingDoe: data.target.contractTeachingDoe === null ? null : Number(data.target.contractTeachingDoe), overrideDoe: data.target.overrideDoe === null ? null : Number(data.target.overrideDoe), effectiveTargetDoe: data.target.effectiveTargetDoe === null ? null : Number(data.target.effectiveTargetDoe) } : null;
      const rows = (data.rows || []).map(r => ({ ...r, allocationDoe: Number(r.allocationDoe), legacyAdditive: r.legacyAdditive === true || r.legacyAdditive === 1, active: r.active === true || r.active === 1 }));
      if (!rows.some(r => r.categoryCode === 'teaching')) { const t = syntheticTeaching(facultyId, academicYear, target); if (t) rows.push(t); }
      const c = data.confirmation;
      return { rows, target, fte: data.faculty.fte === null ? null : Number(data.faculty.fte), displayName: data.faculty.displayName || '', revision: Number(data.revision || 0),
        confirmation: c ? { confirmedBy: c.confirmedBy, confirmedByName: c.confirmedByName || '', confirmedAtUtc: c.confirmedAtUtc, sourceAcademicYear: c.sourceAcademicYear, reference: c.reference, confirmationRevision: Number(c.confirmationRevision), receiptId: c.receiptId } : null };
    },
    async listBaseAllocationFaculty({ actorUid } = {}) {
      return parse(await exec('EXEC paws_api.ListBaseAllocationFaculty @ActorFirebaseUid=@ActorFirebaseUid', { ActorFirebaseUid: actorUid }), [])
        .map(m => ({ ...m, active: m.active === true || m.active === 1 }));
    },
    async listBaseAllocationReceipts(facultyId, academicYear, { actorUid } = {}) {
      return parse(await exec('EXEC paws_api.ListFacultyBaseAllocationReceipts @ActorFirebaseUid=@ActorFirebaseUid,@FacultyId=@FacultyId,@AcademicYear=@AcademicYear',
        { ActorFirebaseUid: actorUid, FacultyId: facultyId, AcademicYear: academicYear }), [])
        .map(r => ({ ...r, categories: r.categories || [], before: r.before || [], after: r.after || [], afterRevision: Number(r.afterRevision), beforeRevision: Number(r.beforeRevision) }));
    },
    async applyBaseAllocationChange(input) {
      const result = parse(await exec(`EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=@ActorFirebaseUid,@ReceiptId=@ReceiptId,@RequestSha256=@RequestSha256,
          @FacultyId=@FacultyId,@AcademicYear=@AcademicYear,@ExpectedRevision=@ExpectedRevision,@Action=@Action,@Reason=@Reason,@DocumentReference=@DocumentReference,
          @OperationsJson=@OperationsJson,@CategoriesJson=@CategoriesJson,@BeforeJson=@BeforeJson,@AfterJson=@AfterJson,@SyncTeaching=@SyncTeaching,
          @TeachingAnnualDoe=@TeachingAnnualDoe,@ConfirmationJson=@ConfirmationJson,@ReversesReceiptId=@ReversesReceiptId`, {
        ActorFirebaseUid: input.actorUid, ReceiptId: input.receiptId, RequestSha256: input.requestSha256, FacultyId: input.facultyId, AcademicYear: input.academicYear,
        ExpectedRevision: input.expectedRevision, Action: input.action, Reason: input.reason, DocumentReference: input.documentReference,
        // Values are bound as text inside JSON so SQL numeric inference cannot round them.
        OperationsJson: JSON.stringify(input.operations), CategoriesJson: JSON.stringify(input.categories),
        BeforeJson: JSON.stringify(input.before), AfterJson: JSON.stringify(input.after), SyncTeaching: input.syncTeaching ? 1 : 0,
        TeachingAnnualDoe: input.teachingTarget?.contractTeachingDoe === null || input.teachingTarget?.contractTeachingDoe === undefined ? null : String(input.teachingTarget.contractTeachingDoe),
        ConfirmationJson: input.confirmation ? JSON.stringify({ sourceAcademicYear: input.confirmation.sourceAcademicYear }) : null,
        ReversesReceiptId: input.reversesReceiptId || null
      }), null);
      if (!result) throw new Error('Base DOE save returned no receipt.');
      return { receiptId: result.receiptId, revision: Number(result.revision), idempotentReplay: result.idempotentReplay === true || result.idempotentReplay === 1 };
    },
    async listDiscrepancies(academicYear, { actorUid } = {}) {
      return parse(await exec('EXEC paws_api.ListFacultyBaseAllocationDiscrepancies @ActorFirebaseUid=@ActorFirebaseUid,@AcademicYear=@AcademicYear', { ActorFirebaseUid: actorUid, AcademicYear: academicYear }), []);
    }
  };
  return Object.freeze(repository);
}

module.exports = { createSqlDoeBaseAllocationRepository, syntheticTeaching };
