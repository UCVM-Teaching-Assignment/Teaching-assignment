:ON ERROR EXIT
/*
  061 synthetic acceptance. Runs only in the labeled disposable container
  prepared by tools/test-doe-base-allocation-sql.ps1, after 060 and its
  acceptance. Proves that the runtime read role can run the Faculty DOE
  worksheet's base DOE and Special Leave reads, and nothing more.
*/
SET NOCOUNT ON;
IF DB_NAME()<>N'VetMed-Ops' OR OBJECT_ID(N'dbo.Doe060TotalsBefore',N'U') IS NULL
  THROW 53071,'061 acceptance requires its prepared disposable target.',1;

-- 1. Exactly the three dated columns are added to the read role on this table.
IF EXISTS(SELECT COL_NAME(p.major_id,p.minor_id) FROM sys.database_permissions p
           WHERE p.major_id=OBJECT_ID(N'paws.DoeFacultyAllocation') AND p.grantee_principal_id=DATABASE_PRINCIPAL_ID(N'paws_runtime_read')
             AND p.permission_name=N'SELECT' AND p.state='G' AND p.minor_id>0
          EXCEPT SELECT name FROM (VALUES(N'DoeFacultyAllocationId'),(N'FacultyId'),(N'AcademicYear'),(N'CategoryCode'),(N'AllocationDoe'),(N'SourceReference'),
            (N'PolicyVersionId'),(N'Active'),(N'LegacyAdditive'),(N'EffectiveFrom'),(N'EffectiveTo'),(N'DocumentReference')) v(name))
   OR (SELECT COUNT(*) FROM sys.database_permissions p WHERE p.major_id=OBJECT_ID(N'paws.DoeFacultyAllocation') AND p.grantee_principal_id=DATABASE_PRINCIPAL_ID(N'paws_runtime_read')
         AND p.permission_name=N'SELECT' AND p.state='G' AND COL_NAME(p.major_id,p.minor_id) IN (N'EffectiveFrom',N'EffectiveTo',N'DocumentReference'))<>3
   OR EXISTS(SELECT 1 FROM sys.database_permissions p WHERE p.major_id=OBJECT_ID(N'paws.DoeFacultyAllocation') AND p.permission_name IN (N'INSERT',N'UPDATE',N'DELETE') AND p.state IN ('G','W'))
  THROW 53071,'061 granted more or less than the three dated base DOE columns.',1;
PRINT 'DOE_BASE_061_GRANT_EXACT';

-- 2. A member of the read role runs the worksheet reads (as the application does).
IF DATABASE_PRINCIPAL_ID(N'ad04-worksheet-reader') IS NULL CREATE USER [ad04-worksheet-reader] WITHOUT LOGIN;
ALTER ROLE [paws_runtime_read] ADD MEMBER [ad04-worksheet-reader];
DECLARE @Rows int, @Leave int, @Denied int=0;
EXECUTE AS USER=N'ad04-worksheet-reader';
SELECT @Rows=COUNT(*) FROM (
  SELECT a.DoeFacultyAllocationId AS allocationId, a.FacultyId AS facultyId, a.CategoryCode AS categoryCode,
         a.AllocationDoe AS allocationDoe, CONVERT(char(10),a.EffectiveFrom,23) AS effectiveFrom, CONVERT(char(10),a.EffectiveTo,23) AS effectiveTo,
         a.DocumentReference AS documentReference, a.SourceReference AS sourceReference, a.LegacyAdditive AS legacyAdditive
    FROM paws.DoeFacultyAllocation AS a WHERE a.AcademicYear=N'2026-27' AND a.Active=1) x;
SELECT @Leave=COUNT(*) FROM (
  SELECT r.AfcRecordId, r.FacultyId, CONVERT(char(10),r.StartDate,23) AS startDate, CONVERT(char(10),r.EndDate,23) AS endDate
    FROM paws.vAfcRecordUnified AS r
   WHERE r.Active=1 AND (r.ReasonCode=N'special' OR (r.ReasonCode IS NULL AND LOWER(LTRIM(RTRIM(r.LegacyPurpose))) IN (N'special', N'special leave')))) y;
-- The worksheet role still cannot see the base DOE receipts or change base DOE.
BEGIN TRY DECLARE @x int=(SELECT COUNT(*) FROM paws.DoeBaseAllocationReceipt); END TRY BEGIN CATCH SET @Denied=@Denied+1; END CATCH;
BEGIN TRY UPDATE paws.DoeFacultyAllocation SET Notes=N'x' WHERE 1=0; END TRY BEGIN CATCH SET @Denied=@Denied+1; END CATCH;
REVERT;
ALTER ROLE [paws_runtime_read] DROP MEMBER [ad04-worksheet-reader];
DROP USER [ad04-worksheet-reader];
IF @Rows<1 THROW 53071,'The worksheet base DOE read returned no rows.',1;
IF @Denied<>2 THROW 53071,'The worksheet read role can see receipts or change base DOE.',1;
PRINT 'DOE_BASE_061_WORKSHEET_READ_OK';
PRINT 'DOE_BASE_061_ACCEPTANCE_OK';
