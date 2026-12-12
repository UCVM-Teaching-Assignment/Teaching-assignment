:ON ERROR EXIT
/*
  060 synthetic acceptance (PAWS_DOE_BASE_ALLOCATION_060). Runs only in the
  labeled disposable container prepared by tools/test-doe-base-allocation-sql.ps1,
  after its pre-060 fixture (dbo.Doe060TotalsBefore, dbo.Doe060TargetsBefore).
*/
SET NOCOUNT ON;
-- Expected THROWs are caught below; they must not abort the script.
SET XACT_ABORT OFF;
IF DB_NAME()<>N'VetMed-Ops' OR OBJECT_DEFINITION(OBJECT_ID(N'paws_api.ApplyFacultyBaseAllocationChange')) NOT LIKE N'%PAWS_DOE_BASE_ALLOCATION_060%'
   OR OBJECT_ID(N'dbo.Doe060TotalsBefore',N'U') IS NULL
  THROW 53068,'060 acceptance requires its prepared disposable target.',1;

DECLARE @A uniqueidentifier='0a060000-0000-4000-8000-00000000000a', @B uniqueidentifier='0a060000-0000-4000-8000-00000000000b';
DECLARE @R1 uniqueidentifier='0a060000-0000-4000-8000-000000000101';
DECLARE @R2 uniqueidentifier='0a060000-0000-4000-8000-000000000102', @R3 uniqueidentifier='0a060000-0000-4000-8000-000000000103',
        @R4 uniqueidentifier='0a060000-0000-4000-8000-000000000104', @R5 uniqueidentifier='0a060000-0000-4000-8000-000000000105',
        @R6 uniqueidentifier='0a060000-0000-4000-8000-000000000106', @R7 uniqueidentifier='0a060000-0000-4000-8000-000000000107';
DECLARE @T1 uniqueidentifier='0a060000-0000-4000-8000-000000000201', @T2 uniqueidentifier='0a060000-0000-4000-8000-000000000202',
        @S1 uniqueidentifier='0a060000-0000-4000-8000-000000000203', @S2 uniqueidentifier='0a060000-0000-4000-8000-000000000204',
        @C1 uniqueidentifier='0a060000-0000-4000-8000-000000000205', @T3 uniqueidentifier='0a060000-0000-4000-8000-000000000206';
DECLARE @Err int, @Json nvarchar(max), @Ops nvarchar(max), @Rows int, @Rev bigint;
-- A table variable must be declared on its own.
DECLARE @Out TABLE(j nvarchar(max));
DECLARE @PublicationBefore int=(SELECT COUNT(*) FROM paws.DoePolicyPublication), @CalcBefore int=(SELECT COUNT(*) FROM paws.DoeCalculationRecord);
DECLARE @ShaA char(64)=REPLICATE('a',64), @ShaB char(64)=REPLICATE('b',64);

-- 1. Imported rows: marked as additive, dated to their own year, totals unchanged.
IF EXISTS(SELECT 1 FROM paws.DoeFacultyAllocation WHERE LegacyAdditive<>1 OR EffectiveFrom<>DATEFROMPARTS(CONVERT(int,LEFT(AcademicYear,4)),5,1) OR EffectiveTo<>DATEFROMPARTS(CONVERT(int,LEFT(AcademicYear,4))+1,4,30))
  THROW 53068,'060 did not mark imported rows as additive over their own year.',1;
IF EXISTS(SELECT FacultyId,AcademicYear,Total,RowsCount FROM dbo.Doe060TotalsBefore EXCEPT SELECT FacultyId,AcademicYear,SUM(AllocationDoe),COUNT(*) FROM paws.DoeFacultyAllocation WHERE Active=1 GROUP BY FacultyId,AcademicYear)
   OR EXISTS(SELECT FacultyId,AcademicYear,SUM(AllocationDoe),COUNT(*) FROM paws.DoeFacultyAllocation WHERE Active=1 GROUP BY FacultyId,AcademicYear EXCEPT SELECT FacultyId,AcademicYear,Total,RowsCount FROM dbo.Doe060TotalsBefore)
   OR EXISTS(SELECT * FROM dbo.Doe060TargetsBefore EXCEPT SELECT FacultyId,AcademicYear,ContractTeachingDoe,EffectiveTargetDoe FROM paws.DoeFacultyTarget WHERE Active=1)
  THROW 53068,'060 changed existing DOE totals or Teaching targets.',1;
PRINT 'DOE_BASE_060_TOTALS_UNCHANGED';

-- 2. The import script's insert (013 columns only) still works and stays additive.
INSERT paws.DoeFacultyAllocation(DoeFacultyAllocationId,FacultyId,AcademicYear,CategoryCode,AllocationDoe,SourceReference,PolicyVersionId,Active)
SELECT NEWID(),@B,N'2026-27',N'onboarding',5,N'Synthetic import 060',(SELECT TOP(1) PolicyVersionId FROM paws.DoePolicyVersion WHERE AcademicYear=N'2026-27'),1;
IF NOT EXISTS(SELECT 1 FROM paws.DoeFacultyAllocation WHERE FacultyId=@B AND CategoryCode=N'onboarding' AND LegacyAdditive=1)
  THROW 53068,'060 broke the additive import insert.',1;
PRINT 'DOE_BASE_060_IMPORT_COMPATIBLE';

-- 3. Roles: ADFA Regular and Administrator view only; Faculty neither.
BEGIN TRY EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-regular',@ReceiptId=@R7,@RequestSha256=@ShaA,@FacultyId=@A,@AcademicYear=N'2026-27',@ExpectedRevision=0,@Action=N'save',@OperationsJson=N'[]',@CategoriesJson=N'[]',@BeforeJson=N'[]',@AfterJson=N'[]'; SET @Err=0; END TRY BEGIN CATCH SET @Err=ERROR_NUMBER(); END CATCH;
IF @Err<>53003 THROW 53068,'ADFA Regular was not refused.',1;
BEGIN TRY EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-admin',@ReceiptId=@R7,@RequestSha256=@ShaA,@FacultyId=@A,@AcademicYear=N'2026-27',@ExpectedRevision=0,@Action=N'save',@OperationsJson=N'[]',@CategoriesJson=N'[]',@BeforeJson=N'[]',@AfterJson=N'[]'; SET @Err=0; END TRY BEGIN CATCH SET @Err=ERROR_NUMBER(); END CATCH;
IF @Err<>53003 THROW 53068,'Administrator was not refused.',1;
BEGIN TRY EXEC paws_api.GetFacultyBaseAllocations @ActorFirebaseUid=N'ad03-faculty',@FacultyId=@A,@AcademicYear=N'2026-27'; SET @Err=0; END TRY BEGIN CATCH SET @Err=ERROR_NUMBER(); END CATCH;
IF @Err<>53003 THROW 53068,'Faculty read was not refused.',1;
DELETE @Out; INSERT @Out EXEC paws_api.GetFacultyBaseAllocations @ActorFirebaseUid=N'ad03-regular',@FacultyId=@A,@AcademicYear=N'2026-27';
IF (SELECT TOP(1) JSON_VALUE(j,'$.faculty.facultyId') FROM @Out)<>CONVERT(nvarchar(36),@A) THROW 53068,'ADFA Regular could not view base DOE.',1;
PRINT 'DOE_BASE_060_ROLES_OK';

-- 4. Contract amendment on Teaching: 40% to Dec 31, 30% from Jan 1. The target follows in the same transaction.
SET @Ops=N'[{"op":"insert","allocationId":"'+CONVERT(nvarchar(36),@T1)+N'","categoryCode":"teaching","allocationDoe":40,"effectiveFrom":"2026-05-01","effectiveTo":"2026-12-31","sourceReference":"DoeFacultyTarget.ContractTeachingDoe"},'
         +N'{"op":"insert","allocationId":"'+CONVERT(nvarchar(36),@T2)+N'","categoryCode":"teaching","allocationDoe":30,"effectiveFrom":"2027-01-01","effectiveTo":"2027-04-30","documentReference":"Amendment 2026-031"}]';
DELETE @Out; INSERT @Out EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-owner',@ReceiptId=@R1,@RequestSha256=@ShaA,@FacultyId=@A,@AcademicYear=N'2026-27',@ExpectedRevision=0,@Action=N'amend',
  @Reason=N'Contract amendment from January 1',@DocumentReference=N'Amendment 2026-031',@OperationsJson=@Ops,@CategoriesJson=N'["teaching"]',@BeforeJson=N'[]',@AfterJson=@Ops,@SyncTeaching=1,@TeachingAnnualDoe=36.712329;
IF (SELECT TOP(1) JSON_VALUE(j,'$.revision') FROM @Out)<>N'1' THROW 53068,'Amendment did not advance the revision.',1;
IF NOT EXISTS(SELECT 1 FROM paws.DoeFacultyTarget WHERE FacultyId=@A AND AcademicYear=N'2026-27' AND ContractTeachingDoe=36.712329 AND EffectiveTargetDoe=36.712329)
  THROW 53068,'Teaching target did not follow the dated Teaching base.',1;
PRINT 'DOE_BASE_060_AMENDMENT_OK';

-- 5. Retry of the same request: same result, no duplicate rows, no new revision.
SET @Rows=(SELECT COUNT(*) FROM paws.DoeFacultyAllocation WHERE FacultyId=@A);
DELETE @Out; INSERT @Out EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-owner',@ReceiptId=@R1,@RequestSha256=@ShaA,@FacultyId=@A,@AcademicYear=N'2026-27',@ExpectedRevision=0,@Action=N'amend',
  @Reason=N'Contract amendment from January 1',@DocumentReference=N'Amendment 2026-031',@OperationsJson=@Ops,@CategoriesJson=N'["teaching"]',@BeforeJson=N'[]',@AfterJson=@Ops,@SyncTeaching=1,@TeachingAnnualDoe=36.712329;
IF (SELECT TOP(1) JSON_VALUE(j,'$.idempotentReplay') FROM @Out)<>N'true' OR (SELECT COUNT(*) FROM paws.DoeFacultyAllocation WHERE FacultyId=@A)<>@Rows
   OR (SELECT Revision FROM paws.DoeBaseAllocationSet WHERE FacultyId=@A AND AcademicYear=N'2026-27')<>1 OR (SELECT COUNT(*) FROM paws.DoeBaseAllocationReceipt)<>1
  THROW 53068,'A retried request was saved twice.',1;
PRINT 'DOE_BASE_060_RETRY_IDEMPOTENT';

-- 6. Same receipt with a different request is refused.
BEGIN TRY EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-owner',@ReceiptId=@R1,@RequestSha256=@ShaB,@FacultyId=@A,@AcademicYear=N'2026-27',@ExpectedRevision=1,@Action=N'amend',
  @Reason=N'x',@DocumentReference=N'x',@OperationsJson=@Ops,@CategoriesJson=N'["teaching"]',@BeforeJson=N'[]',@AfterJson=@Ops; SET @Err=0; END TRY BEGIN CATCH SET @Err=ERROR_NUMBER(); END CATCH;
IF @Err<>53061 THROW 53068,'A reused receipt with a different request was not refused.',1;
-- 7. A stale page (old revision) is refused.
BEGIN TRY EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-owner',@ReceiptId=@R7,@RequestSha256=@ShaB,@FacultyId=@A,@AcademicYear=N'2026-27',@ExpectedRevision=0,@Action=N'save',
  @OperationsJson=N'[{"op":"deactivate","allocationId":"0a060000-0000-4000-8000-000000000202"}]',@CategoriesJson=N'["teaching"]',@BeforeJson=N'[]',@AfterJson=N'[]'; SET @Err=0; END TRY BEGIN CATCH SET @Err=ERROR_NUMBER(); END CATCH;
IF @Err<>53062 THROW 53068,'A stale revision was not refused.',1;
-- 8. An overlap rolls back everything, including the Teaching target.
BEGIN TRY EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-owner',@ReceiptId=@R7,@RequestSha256=@ShaB,@FacultyId=@A,@AcademicYear=N'2026-27',@ExpectedRevision=1,@Action=N'save',
  @OperationsJson=N'[{"op":"insert","allocationId":"0a060000-0000-4000-8000-000000000299","categoryCode":"research","allocationDoe":12,"effectiveFrom":"2026-09-01","effectiveTo":"2026-12-31","documentReference":"Overlap test"}]',
  @CategoriesJson=N'["research"]',@BeforeJson=N'[]',@AfterJson=N'[]',@SyncTeaching=1,@TeachingAnnualDoe=99; SET @Err=0; END TRY BEGIN CATCH SET @Err=ERROR_NUMBER(); END CATCH;
IF @Err<>53064 OR EXISTS(SELECT 1 FROM paws.DoeFacultyAllocation WHERE DoeFacultyAllocationId='0a060000-0000-4000-8000-000000000299')
   OR NOT EXISTS(SELECT 1 FROM paws.DoeFacultyTarget WHERE FacultyId=@A AND AcademicYear=N'2026-27' AND ContractTeachingDoe=36.712329)
   OR (SELECT Revision FROM paws.DoeBaseAllocationSet WHERE FacultyId=@A AND AcademicYear=N'2026-27')<>1 OR EXISTS(SELECT 1 FROM paws.DoeBaseAllocationReceipt WHERE ReceiptId=@R7)
  THROW 53068,'An overlapping change was not rolled back completely.',1;
-- 9. Corrections, amendments and reversals need a reason and a document reference.
BEGIN TRY EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-owner',@ReceiptId=@R7,@RequestSha256=@ShaB,@FacultyId=@A,@AcademicYear=N'2026-27',@ExpectedRevision=1,@Action=N'correct',
  @OperationsJson=N'[{"op":"trim","allocationId":"0a060000-0000-4000-8000-000000000202","effectiveFrom":"2027-02-01","effectiveTo":"2027-04-30"}]',@CategoriesJson=N'["teaching"]',@BeforeJson=N'[]',@AfterJson=N'[]'; SET @Err=0; END TRY BEGIN CATCH SET @Err=ERROR_NUMBER(); END CATCH;
IF @Err<>53060 OR EXISTS(SELECT 1 FROM paws.DoeFacultyAllocation WHERE DoeFacultyAllocationId=@T2 AND EffectiveFrom<>'2027-01-01') THROW 53068,'A correction without a reason was saved.',1;
PRINT 'DOE_BASE_060_GUARDS_OK';

-- 10. Reverse the amendment: the earlier state returns; the original and the reversal stay in history.
SET @Json=N'[{"op":"deactivate","allocationId":"'+CONVERT(nvarchar(36),@T1)+N'","deactivatedReason":"reversed"},{"op":"deactivate","allocationId":"'+CONVERT(nvarchar(36),@T2)+N'","deactivatedReason":"reversed"}]';
EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-general',@ReceiptId=@R2,@RequestSha256=@ShaA,@FacultyId=@A,@AcademicYear=N'2026-27',@ExpectedRevision=1,@Action=N'reverse',
  @Reason=N'Amendment was entered for the wrong person',@DocumentReference=N'Email 2026-12-09',@OperationsJson=@Json,@CategoriesJson=N'["teaching"]',@BeforeJson=@Ops,@AfterJson=N'[]',@SyncTeaching=1,@TeachingAnnualDoe=40,@ReversesReceiptId=@R1;
IF NOT EXISTS(SELECT 1 FROM paws.DoeFacultyTarget WHERE FacultyId=@A AND AcademicYear=N'2026-27' AND ContractTeachingDoe=40)
   OR (SELECT COUNT(*) FROM paws.DoeFacultyAllocation WHERE DoeFacultyAllocationId IN (@T1,@T2) AND Active=0 AND DeactivatedReason=N'reversed')<>2
   OR (SELECT ReversedByReceiptId FROM paws.DoeBaseAllocationReceipt WHERE ReceiptId=@R1)<>@R2
  THROW 53068,'Reversal did not restore the earlier state while keeping both records.',1;
BEGIN TRY EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-owner',@ReceiptId=@R7,@RequestSha256=@ShaB,@FacultyId=@A,@AcademicYear=N'2026-27',@ExpectedRevision=2,@Action=N'reverse',
  @Reason=N'again',@DocumentReference=N'again',@OperationsJson=N'[{"op":"reactivate","allocationId":"0a060000-0000-4000-8000-000000000201","effectiveFrom":"2026-05-01","effectiveTo":"2026-12-31"}]',@CategoriesJson=N'["teaching"]',@BeforeJson=N'[]',@AfterJson=N'[]',@ReversesReceiptId=@R1; SET @Err=0; END TRY BEGIN CATCH SET @Err=ERROR_NUMBER(); END CATCH;
IF @Err<>53065 THROW 53068,'A change was reversed twice.',1;
PRINT 'DOE_BASE_060_REVERSAL_OK';

-- 11. Data-entry correction keeps the original dates and record; a later change blocks reversing it.
DECLARE @LegacyResearch uniqueidentifier=(SELECT DoeFacultyAllocationId FROM paws.DoeFacultyAllocation WHERE FacultyId=@A AND AcademicYear=N'2026-27' AND CategoryCode=N'research' AND Active=1);
SET @Json=N'[{"op":"deactivate","allocationId":"'+CONVERT(nvarchar(36),@LegacyResearch)+N'","deactivatedReason":"corrected"},{"op":"insert","allocationId":"'+CONVERT(nvarchar(36),@S1)+N'","categoryCode":"research","allocationDoe":25,"effectiveFrom":"2026-05-01","effectiveTo":"2027-04-30","documentReference":"Contract letter 2026-07-01 (corrected)"}]';
EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-owner',@ReceiptId=@R3,@RequestSha256=@ShaA,@FacultyId=@A,@AcademicYear=N'2026-27',@ExpectedRevision=2,@Action=N'correct',
  @Reason=N'Typed 30 instead of 25',@DocumentReference=N'Contract letter 2026-07-01',@OperationsJson=@Json,@CategoriesJson=N'["research"]',@BeforeJson=N'[]',@AfterJson=@Json;
IF NOT EXISTS(SELECT 1 FROM paws.DoeFacultyAllocation WHERE DoeFacultyAllocationId=@LegacyResearch AND AllocationDoe=30 AND Active=0 AND DeactivatedReason=N'corrected' AND LegacyAdditive=1)
   OR NOT EXISTS(SELECT 1 FROM paws.DoeFacultyAllocation WHERE DoeFacultyAllocationId=@S1 AND AllocationDoe=25 AND EffectiveFrom='2026-05-01' AND EffectiveTo='2027-04-30' AND Active=1)
  THROW 53068,'Correction did not keep the original record and dates.',1;
SET @Json=N'[{"op":"trim","allocationId":"'+CONVERT(nvarchar(36),@S1)+N'","effectiveFrom":"2026-05-01","effectiveTo":"2026-12-31"},{"op":"insert","allocationId":"'+CONVERT(nvarchar(36),@S2)+N'","categoryCode":"research","allocationDoe":35,"effectiveFrom":"2027-01-01","effectiveTo":"2027-04-30","documentReference":"Amendment 2027-002"}]';
EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-owner',@ReceiptId=@R4,@RequestSha256=@ShaA,@FacultyId=@A,@AcademicYear=N'2026-27',@ExpectedRevision=3,@Action=N'amend',
  @Reason=N'Research increase from January',@DocumentReference=N'Amendment 2027-002',@OperationsJson=@Json,@CategoriesJson=N'["research"]',@BeforeJson=N'[]',@AfterJson=@Json;
BEGIN TRY EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-owner',@ReceiptId=@R7,@RequestSha256=@ShaB,@FacultyId=@A,@AcademicYear=N'2026-27',@ExpectedRevision=4,@Action=N'reverse',
  @Reason=N'Undo correction',@DocumentReference=N'x',@OperationsJson=N'[{"op":"deactivate","allocationId":"0a060000-0000-4000-8000-000000000203","deactivatedReason":"reversed"}]',@CategoriesJson=N'["research"]',@BeforeJson=N'[]',@AfterJson=N'[]',@ReversesReceiptId=@R3; SET @Err=0; END TRY BEGIN CATCH SET @Err=ERROR_NUMBER(); END CATCH;
IF @Err<>53066 THROW 53068,'A reversal overwrote a later valid change.',1;
PRINT 'DOE_BASE_060_CORRECTION_OK';

-- 12. Confirmation for the next year needs that year's DOE policy version, then records who, when, source and reference.
SET @Json=N'[{"op":"insert","allocationId":"'+CONVERT(nvarchar(36),@C1)+N'","categoryCode":"teaching","allocationDoe":40,"effectiveFrom":"2027-05-01","effectiveTo":"2028-04-30","documentReference":"Confirmed same as 2026-27","sourceAcademicYear":"2026-27"}]';
BEGIN TRY EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-owner',@ReceiptId=@R5,@RequestSha256=@ShaA,@FacultyId=@A,@AcademicYear=N'2027-28',@ExpectedRevision=0,@Action=N'confirm',
  @DocumentReference=N'Confirmed same as 2026-27',@OperationsJson=@Json,@CategoriesJson=N'["all"]',@BeforeJson=N'[]',@AfterJson=@Json,@SyncTeaching=1,@TeachingAnnualDoe=40,@ConfirmationJson=N'{"sourceAcademicYear":"2026-27"}'; SET @Err=0; END TRY BEGIN CATCH SET @Err=ERROR_NUMBER(); END CATCH;
IF @Err<>53063 OR EXISTS(SELECT 1 FROM paws.DoeBaseAllocationSet WHERE FacultyId=@A AND AcademicYear=N'2027-28' AND Revision>0) THROW 53068,'Confirmation without a DOE policy version was not refused.',1;
INSERT paws.DoePolicyVersion(PolicyVersionId,AcademicYear,VersionLabel,SourceReference,Active,Status,Revision,UpdatedBy)
VALUES('0a060000-0000-4000-8000-000000000302',N'2027-28',N'AD03 synthetic 2027-28',N'Synthetic 060 acceptance',0,N'draft',0,N'ad03-owner');
EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-dev',@ReceiptId=@R5,@RequestSha256=@ShaA,@FacultyId=@A,@AcademicYear=N'2027-28',@ExpectedRevision=0,@Action=N'confirm',
  @DocumentReference=N'Confirmed same as 2026-27',@OperationsJson=@Json,@CategoriesJson=N'["all"]',@BeforeJson=N'[]',@AfterJson=@Json,@SyncTeaching=1,@TeachingAnnualDoe=40,@ConfirmationJson=N'{"sourceAcademicYear":"2026-27"}';
IF NOT EXISTS(SELECT 1 FROM paws.DoeBaseAllocationSet WHERE FacultyId=@A AND AcademicYear=N'2027-28' AND ConfirmedBy=N'ad03-dev' AND ConfirmedAtUtc IS NOT NULL
                AND ConfirmationSourceYear=N'2026-27' AND ConfirmationReference=N'Confirmed same as 2026-27' AND ConfirmationRevision=Revision AND ConfirmationReceiptId=@R5)
   OR NOT EXISTS(SELECT 1 FROM paws.DoeFacultyTarget WHERE FacultyId=@A AND AcademicYear=N'2027-28' AND ContractTeachingDoe=40 AND OverrideDoe IS NULL)
  THROW 53068,'Confirmation was not recorded with its source and reference.',1;
-- Carry the additive counting mode only from a matching dated prior-year row.
UPDATE paws.DoeFacultyAllocation SET EffectiveFrom='2026-05-01',EffectiveTo='2027-04-30'
 WHERE FacultyId=@B AND AcademicYear=N'2026-27' AND CategoryCode=N'onboarding' AND LegacyAdditive=1;
DECLARE @RCarry uniqueidentifier='0a060000-0000-4000-8000-000000000108';
DECLARE @CarryRow uniqueidentifier='0a060000-0000-4000-8000-000000000207';
SET @Ops=N'[{"op":"insert","allocationId":"'+CONVERT(nvarchar(36),@CarryRow)+N'","categoryCode":"onboarding","allocationDoe":5,"effectiveFrom":"2027-05-01","effectiveTo":"2028-04-30","legacyAdditive":true,"sourceAcademicYear":"2026-27"}]';
BEGIN TRY EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-owner',@ReceiptId=@RCarry,@RequestSha256=@ShaA,@FacultyId=@B,@AcademicYear=N'2027-28',@ExpectedRevision=0,@Action=N'save',
  @DocumentReference=N'Synthetic document',@OperationsJson=@Ops,@CategoriesJson=N'["onboarding"]',@BeforeJson=N'[]',@AfterJson=@Ops; SET @Err=0; END TRY BEGIN CATCH SET @Err=ERROR_NUMBER(); END CATCH;
IF @Err<>53060 OR EXISTS(SELECT 1 FROM paws.DoeFacultyAllocation WHERE DoeFacultyAllocationId=@CarryRow)
  THROW 53068,'An ordinary save accepted an additive flag.',1;
SET @Json=REPLACE(@Ops,N'"allocationDoe":5',N'"allocationDoe":6');
BEGIN TRY EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-owner',@ReceiptId=@RCarry,@RequestSha256=@ShaA,@FacultyId=@B,@AcademicYear=N'2027-28',@ExpectedRevision=0,@Action=N'confirm',
  @DocumentReference=N'Confirmed same as 2026-27',@OperationsJson=@Json,@CategoriesJson=N'["all"]',@BeforeJson=N'[]',@AfterJson=@Json,@ConfirmationJson=N'{"sourceAcademicYear":"2026-27"}'; SET @Err=0; END TRY BEGIN CATCH SET @Err=ERROR_NUMBER(); END CATCH;
IF @Err<>53060 OR EXISTS(SELECT 1 FROM paws.DoeFacultyAllocation WHERE DoeFacultyAllocationId=@CarryRow)
  THROW 53068,'Confirmation accepted an additive value that did not match the source.',1;
EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-owner',@ReceiptId=@RCarry,@RequestSha256=@ShaA,@FacultyId=@B,@AcademicYear=N'2027-28',@ExpectedRevision=0,@Action=N'confirm',
  @DocumentReference=N'Confirmed same as 2026-27',@OperationsJson=@Ops,@CategoriesJson=N'["all"]',@BeforeJson=N'[]',@AfterJson=@Ops,@ConfirmationJson=N'{"sourceAcademicYear":"2026-27"}';
IF NOT EXISTS(SELECT 1 FROM paws.DoeFacultyAllocation WHERE DoeFacultyAllocationId=@CarryRow AND FacultyId=@B
              AND AllocationDoe=5 AND LegacyAdditive=1 AND SourceAcademicYear=N'2026-27' AND Active=1)
  THROW 53068,'Confirmation lost the additive counting mode.',1;
PRINT 'DOE_BASE_060_CONFIRMATION_OK';

-- 13. Discrepancies are reported, never repaired: an import-style change to the target after dated Teaching exists.
SET @Json=N'[{"op":"insert","allocationId":"'+CONVERT(nvarchar(36),@T3)+N'","categoryCode":"teaching","allocationDoe":35,"effectiveFrom":"2026-05-01","effectiveTo":"2027-04-30","documentReference":"Contract 2026"}]';
EXEC paws_api.ApplyFacultyBaseAllocationChange @ActorFirebaseUid=N'ad03-owner',@ReceiptId=@R6,@RequestSha256=@ShaA,@FacultyId=@A,@AcademicYear=N'2026-27',@ExpectedRevision=4,@Action=N'save',
  @DocumentReference=N'Contract 2026',@OperationsJson=@Json,@CategoriesJson=N'["teaching"]',@BeforeJson=N'[]',@AfterJson=@Json,@SyncTeaching=1,@TeachingAnnualDoe=35;
UPDATE paws.DoeFacultyTarget SET ContractTeachingDoe=50 WHERE FacultyId=@A AND AcademicYear=N'2026-27';
DELETE @Out; INSERT @Out EXEC paws_api.ListFacultyBaseAllocationDiscrepancies @ActorFirebaseUid=N'ad03-regular',@AcademicYear=N'2026-27';
IF NOT EXISTS(SELECT 1 FROM @Out CROSS APPLY OPENJSON(j) WITH (facultyId uniqueidentifier, kind nvarchar(64), baseDoe decimal(12,6), contractTeachingDoe decimal(12,6)) d
               WHERE d.facultyId=@A AND d.kind=N'teaching_target_mismatch' AND d.baseDoe=35 AND d.contractTeachingDoe=50)
   OR NOT EXISTS(SELECT 1 FROM paws.DoeFacultyTarget WHERE FacultyId=@A AND AcademicYear=N'2026-27' AND ContractTeachingDoe=50)
  THROW 53068,'A Teaching discrepancy was not reported as is.',1;
PRINT 'DOE_BASE_060_DISCREPANCY_REPORTED';

-- 14. Audit, published DOE and permissions.
IF (SELECT COUNT(*) FROM paws.DoeAuditEvent WHERE EntityType=N'faculty_doe_base_allocation')<>(SELECT COUNT(*) FROM paws.DoeBaseAllocationReceipt)
   OR (SELECT COUNT(*) FROM paws.DoeBaseAllocationReceipt)<>7
  THROW 53068,'Every change must have exactly one receipt and one audit event.',1;
IF (SELECT COUNT(*) FROM paws.DoePolicyPublication)<>@PublicationBefore OR (SELECT COUNT(*) FROM paws.DoeCalculationRecord)<>@CalcBefore
  THROW 53068,'Base DOE changed published DOE.',1;
IF EXISTS(SELECT 1 FROM sys.database_permissions p WHERE p.major_id IN (OBJECT_ID(N'paws.DoeBaseAllocationReceipt'),OBJECT_ID(N'paws.DoeBaseAllocationSet')) AND p.state IN ('G','W'))
   OR EXISTS(SELECT 1 FROM sys.database_permissions p WHERE p.major_id=OBJECT_ID(N'paws.DoeFacultyAllocation') AND p.permission_name IN (N'INSERT',N'UPDATE',N'DELETE') AND p.state IN ('G','W'))
   OR (SELECT COUNT(*) FROM sys.database_permissions p WHERE p.major_id=OBJECT_ID(N'paws_api.ApplyFacultyBaseAllocationChange') AND p.permission_name=N'EXECUTE' AND p.state='G')<>1
   OR NOT EXISTS(SELECT 1 FROM sys.database_permissions p WHERE p.major_id=OBJECT_ID(N'paws_api.ApplyFacultyBaseAllocationChange') AND p.permission_name=N'EXECUTE' AND p.state='G' AND USER_NAME(p.grantee_principal_id)=N'paws_runtime_doe_admin_write')
  THROW 53068,'060 permissions are wider than the write procedure for the DOE admin role.',1;
PRINT 'DOE_BASE_060_AUDIT_AND_GRANTS_OK';
PRINT 'DOE_BASE_060_ACCEPTANCE_OK';
