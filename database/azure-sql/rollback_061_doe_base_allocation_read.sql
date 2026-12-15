:ON ERROR EXIT
/*
  Rollback for 061 (PAWS_DOE_BASE_ALLOCATION_READ_061): removes only the read
  grant on the three dated base DOE columns. No data is changed. The Faculty
  DOE worksheet on SQL needs this grant, so roll back the application first.
*/
SET NOCOUNT ON;
SET XACT_ABORT ON;
IF DB_NAME()<>N'VetMed-Ops' THROW 53070,'061 rollback requires VetMed-Ops.',1;
IF COL_LENGTH(N'paws.DoeFacultyAllocation',N'EffectiveFrom') IS NULL THROW 53070,'061 rollback found no 060 columns.',1;
BEGIN TRANSACTION;
GO
REVOKE SELECT ON OBJECT::paws.DoeFacultyAllocation (EffectiveFrom, EffectiveTo, DocumentReference) FROM [paws_runtime_read];
GO
COMMIT;
GO
