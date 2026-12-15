param([Parameter(Mandatory=$true)][string]$ContainerName)
$ErrorActionPreference='Stop'
# AD-03 (060) acceptance in the labeled disposable SQL container only.
# The inherited launcher refuses remote Docker, unlabeled containers and any Server parameter,
# and rebuilds VetMed-Ops from the reviewed baseline (which includes the DOE migrations 008-029).
$fixture=@'
SET NOCOUNT ON;
DECLARE @Batch uniqueidentifier=NEWID(),@A uniqueidentifier='0a060000-0000-4000-8000-00000000000a',@B uniqueidentifier='0a060000-0000-4000-8000-00000000000b';
DECLARE @Policy uniqueidentifier=(SELECT TOP(1) PolicyVersionId FROM paws.DoePolicyVersion WHERE AcademicYear=N'2026-27' ORDER BY Active DESC,CreatedAtUtc DESC);
IF @Policy IS NULL BEGIN SET @Policy=NEWID(); INSERT paws.DoePolicyVersion(PolicyVersionId,AcademicYear,VersionLabel,SourceReference,Active,Status,Revision,UpdatedBy) VALUES(@Policy,N'2026-27',N'AD03 synthetic 2026-27',N'Synthetic 060 fixture',0,N'draft',0,N'ad03'); END;
INSERT staging.ImportBatch(ImportBatchId,StartedAtUtc,Status,SourceManifestSha256,ImporterVersion,ValidationSummaryJson) VALUES(@Batch,SYSUTCDATETIME(),N'synthetic',REPLICATE('C',64),N'doe-base-060',N'{}');
INSERT paws.Faculty(FacultyId,RecordType,DisplayName,PreferredFirstName,PreferredLastName,Active,SourceImportBatchId,Fte) VALUES
 (@A,N'faculty',N'Avery Lindqvist',N'Avery',N'Lindqvist',1,@Batch,1.0),(@B,N'faculty',N'Kwame Baptiste',N'Kwame',N'Baptiste',1,@Batch,0.8);
INSERT paws.UserProfile(FirebaseUid,Email,DisplayName,BaseRole,FacultyId,Active,MustChangePassword) VALUES
 (N'ad03-owner',N'owner@example.test',N'Synthetic Owner',N'owner',NULL,1,0),
 (N'ad03-general',N'general@example.test',N'Synthetic ADFA General',N'adfa_general',NULL,1,0),
 (N'ad03-dev',N'dev@example.test',N'Synthetic Developer',N'developer',NULL,1,0),
 (N'ad03-regular',N'regular@example.test',N'Synthetic ADFA Regular',N'adfa_regular',NULL,1,0),
 (N'ad03-admin',N'admin@example.test',N'Synthetic Administrator',N'administrator',NULL,1,0),
 (N'ad03-faculty',N'faculty@example.test',N'Avery Lindqvist',N'faculty',@A,1,0);
INSERT paws.DoeFacultyTarget(DoeFacultyTargetId,FacultyId,AcademicYear,ContractTeachingDoe,Source,PolicyVersionId,Active) VALUES(NEWID(),@A,N'2026-27',40,N'Synthetic Faculty Master List',@Policy,1);
INSERT paws.DoeFacultyAllocation(DoeFacultyAllocationId,FacultyId,AcademicYear,CategoryCode,AllocationDoe,SourceReference,PolicyVersionId,Active) VALUES
 (NEWID(),@A,N'2026-27',N'research',30,N'Synthetic import',@Policy,1),(NEWID(),@A,N'2026-27',N'service_admin',30,N'Synthetic import',@Policy,1),
 (NEWID(),@B,N'2026-27',N'clinical_teaching',10,N'Synthetic import',@Policy,1),(NEWID(),@B,N'2026-27',N'research',20,N'Synthetic import',@Policy,1);
SELECT FacultyId,AcademicYear,SUM(AllocationDoe) AS Total,COUNT(*) AS RowsCount INTO dbo.Doe060TotalsBefore FROM paws.DoeFacultyAllocation WHERE Active=1 GROUP BY FacultyId,AcademicYear;
SELECT FacultyId,AcademicYear,ContractTeachingDoe,EffectiveTargetDoe INTO dbo.Doe060TargetsBefore FROM paws.DoeFacultyTarget WHERE Active=1;
PRINT 'DOE_BASE_060_FIXTURE_READY';
'@

# 1. Forward migration and acceptance on a fresh database.
. (Join-Path $PSScriptRoot 'test-calendar-activity-sql.ps1') -ContainerName $ContainerName -Through '041'
$migration=Get-Content -LiteralPath (Join-Path $repoPath 'database/azure-sql/060_doe_base_allocation_write.sql') -Raw
$acceptance=Get-Content -LiteralPath (Join-Path $repoPath 'database/azure-sql/060_doe_base_allocation_write_acceptance.sql') -Raw
$rollback=Get-Content -LiteralPath (Join-Path $repoPath 'database/azure-sql/rollback_060_doe_base_allocation_write.sql') -Raw
# AD-04: read grant for the Faculty DOE worksheet.
$read061=Get-Content -LiteralPath (Join-Path $repoPath 'database/azure-sql/061_doe_base_allocation_read.sql') -Raw
$read061Acceptance=Get-Content -LiteralPath (Join-Path $repoPath 'database/azure-sql/061_doe_base_allocation_read_acceptance.sql') -Raw
$rollback061=Get-Content -LiteralPath (Join-Path $repoPath 'database/azure-sql/rollback_061_doe_base_allocation_read.sql') -Raw
Invoke-TestSql $fixture 'VetMed-Ops'
Invoke-TestSql $migration 'VetMed-Ops'
Invoke-TestSql $acceptance 'VetMed-Ops'
Invoke-TestSql $read061 'VetMed-Ops'
Invoke-TestSql $read061Acceptance 'VetMed-Ops'

# 2. Rollback refuses once base DOE exists (business data is never dropped).
$refused=$false
try { Invoke-TestSql $rollback 'VetMed-Ops' } catch { $refused=$true }
if(-not $refused){ throw 'DOE_BASE_060_ROLLBACK_DID_NOT_REFUSE' }
Write-Output 'DOE_BASE_060_ROLLBACK_REFUSES_WITH_DATA'

# 3. On a fresh database with only imported rows, rollback restores the 013 shape and totals.
. (Join-Path $PSScriptRoot 'test-calendar-activity-sql.ps1') -ContainerName $ContainerName -Through '041'
Invoke-TestSql $fixture 'VetMed-Ops'
Invoke-TestSql $migration 'VetMed-Ops'
Invoke-TestSql $read061 'VetMed-Ops'
Invoke-TestSql $rollback061 'VetMed-Ops'
Invoke-TestSql @'
IF EXISTS(SELECT 1 FROM sys.database_permissions p WHERE p.major_id=OBJECT_ID(N'paws.DoeFacultyAllocation') AND COL_NAME(p.major_id,p.minor_id) IN (N'EffectiveFrom',N'EffectiveTo',N'DocumentReference'))
  THROW 53071,'061 rollback left the dated column grants.',1;
PRINT 'DOE_BASE_061_ROLLBACK_OK';
'@ 'VetMed-Ops'
Invoke-TestSql $rollback 'VetMed-Ops'
Invoke-TestSql @'
IF COL_LENGTH(N'paws.DoeFacultyAllocation',N'LegacyAdditive') IS NOT NULL OR OBJECT_ID(N'paws.DoeBaseAllocationReceipt',N'U') IS NOT NULL
   OR OBJECT_ID(N'paws_api.ApplyFacultyBaseAllocationChange',N'P') IS NOT NULL
   OR NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'paws.DoeFacultyAllocation') AND name=N'UX_DoeFacultyAllocation_FacultyYearCategoryActive')
  THROW 53068,'060 rollback did not restore the 013 shape.',1;
IF EXISTS(SELECT FacultyId,AcademicYear,Total,RowsCount FROM dbo.Doe060TotalsBefore EXCEPT SELECT FacultyId,AcademicYear,SUM(AllocationDoe),COUNT(*) FROM paws.DoeFacultyAllocation WHERE Active=1 GROUP BY FacultyId,AcademicYear)
  THROW 53068,'060 rollback changed imported totals.',1;
PRINT 'DOE_BASE_060_ROLLBACK_OK';
'@ 'VetMed-Ops'
