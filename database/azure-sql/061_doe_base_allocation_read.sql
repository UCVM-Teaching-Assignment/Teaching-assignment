:ON ERROR EXIT
/*
  AD-04: read access to dated base DOE for the Faculty DOE worksheet
  (PAWS_DOE_BASE_ALLOCATION_READ_061).

  The worksheet shows Teaching, Research and Service by source (Base, Assigned,
  Manual, Special Leave, Effective). It reads the active base DOE values with
  their dates and document reference. 017 already grants the base columns and
  060 grants LegacyAdditive; this adds only the three dated columns, read-only,
  to the existing runtime read role. No other permission, role or membership.
  Not applied to any live database by this change.
*/
SET NOCOUNT ON;
SET XACT_ABORT ON;
IF DB_NAME()<>N'VetMed-Ops' THROW 53070,'Migration 061 requires VetMed-Ops.',1;
IF COL_LENGTH(N'paws.DoeFacultyAllocation',N'EffectiveFrom') IS NULL OR COL_LENGTH(N'paws.DoeFacultyAllocation',N'DocumentReference') IS NULL
   OR OBJECT_DEFINITION(OBJECT_ID(N'paws_api.ApplyFacultyBaseAllocationChange')) NOT LIKE N'%PAWS_DOE_BASE_ALLOCATION_060%'
   OR DATABASE_PRINCIPAL_ID(N'paws_runtime_read') IS NULL
  THROW 53070,'Migration 061 requires migration 060 and the runtime read role.',1;
BEGIN TRANSACTION;
GO
-- PAWS_DOE_BASE_ALLOCATION_READ_061
GRANT SELECT ON OBJECT::paws.DoeFacultyAllocation (EffectiveFrom, EffectiveTo, DocumentReference) TO [paws_runtime_read];
GO
COMMIT;
GO
