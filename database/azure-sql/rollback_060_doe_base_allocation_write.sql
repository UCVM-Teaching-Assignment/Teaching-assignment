:ON ERROR EXIT
/*
  Rollback for 060 (PAWS_DOE_BASE_ALLOCATION_060).
  Refuses when any base DOE was written through 060 (rows with LegacyAdditive=0,
  receipts or confirmations): those are business records and are never dropped.
  Otherwise restores paws.DoeFacultyAllocation to its 013 shape. Imported values
  and sources are untouched.
*/
SET NOCOUNT ON;
SET XACT_ABORT ON;
IF DB_NAME()<>N'VetMed-Ops' THROW 53060,'060 rollback requires VetMed-Ops.',1;
IF OBJECT_ID(N'paws.DoeBaseAllocationReceipt',N'U') IS NULL OR COL_LENGTH(N'paws.DoeFacultyAllocation',N'LegacyAdditive') IS NULL
  THROW 53060,'060 rollback found no 060 objects.',1;
IF OBJECT_DEFINITION(OBJECT_ID(N'paws_api.ApplyFacultyBaseAllocationChange')) NOT LIKE N'%PAWS_DOE_BASE_ALLOCATION_060%'
  THROW 53060,'060 rollback refuses an unknown write-procedure definition.',1;
IF EXISTS(SELECT 1 FROM paws.DoeBaseAllocationReceipt) OR EXISTS(SELECT 1 FROM paws.DoeBaseAllocationSet)
   OR EXISTS(SELECT 1 FROM paws.DoeFacultyAllocation WHERE LegacyAdditive=0 OR CategoryCode=N'teaching')
  THROW 53067,'060 rollback refuses: base DOE written through 060 is business data and must not be dropped.',1;
BEGIN TRANSACTION;
GO
DROP PROCEDURE paws_api.ApplyFacultyBaseAllocationChange;
DROP PROCEDURE paws_api.GetFacultyBaseAllocations;
DROP PROCEDURE paws_api.ListBaseAllocationFaculty;
DROP PROCEDURE paws_api.ListFacultyBaseAllocationReceipts;
DROP PROCEDURE paws_api.ListFacultyBaseAllocationDiscrepancies;
DROP FUNCTION paws_api.BaseDoeActorCan;
DROP TABLE paws.DoeBaseAllocationReceipt;
DROP TABLE paws.DoeBaseAllocationSet;
REVOKE SELECT ON OBJECT::paws.DoeFacultyAllocation (LegacyAdditive) FROM [paws_runtime_read];
DROP INDEX UX_DoeFacultyAllocation_FacultyYearCategoryStartActive ON paws.DoeFacultyAllocation;
ALTER TABLE paws.DoeFacultyAllocation DROP CONSTRAINT CK_DoeFacultyAllocation_EffectiveDates, CK_DoeFacultyAllocation_TeachingNotAdditive,
  CK_DoeFacultyAllocation_DeactivatedReason, CK_DoeFacultyAllocation_CategoryCode, DF_DoeFacultyAllocation_LegacyAdditive;
ALTER TABLE paws.DoeFacultyAllocation DROP COLUMN EffectiveFrom, EffectiveTo, DocumentReference, AttachmentUrl, Notes, LegacyAdditive,
  SourceAcademicYear, ContinuedFromAllocationId, ReceiptId, DeactivatedReason, CreatedBy, UpdatedBy;
ALTER TABLE paws.DoeFacultyAllocation ADD CONSTRAINT CK_DoeFacultyAllocation_CategoryCode CHECK (CategoryCode IN (
  N'scholarly_activity', N'ppvm_cost_share', N'clinical_unsorted',
  N'clinical_teaching', N'clinical_activity_ppvm', N'research',
  N'contract_admin', N'service_admin', N'other', N'onboarding'
));
CREATE UNIQUE INDEX UX_DoeFacultyAllocation_FacultyYearCategoryActive
  ON paws.DoeFacultyAllocation(FacultyId, AcademicYear, CategoryCode) WHERE Active = 1;
GO
COMMIT;
GO
