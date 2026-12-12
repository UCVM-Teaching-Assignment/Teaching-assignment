:ON ERROR EXIT
/*
  AD-03: base DOE write path (PAWS_DOE_BASE_ALLOCATION_060).

  Extends paws.DoeFacultyAllocation instead of creating a second store:
  - dated values (EffectiveFrom/EffectiveTo within May 1 - April 30), Teaching
    as a category, document reference, notes, and LegacyAdditive.
  - Existing (imported) rows are marked LegacyAdditive=1 and dated to their own
    academic year; their values, sources and totals do not change. Rows added
    later by the import script default to LegacyAdditive=1 as well, so the
    import keeps its additive behaviour.
  - Teaching keeps one annual source of truth: paws.DoeFacultyTarget
    .ContractTeachingDoe. Dated Teaching rows record how it changes within the
    year and are kept in step with it in the same transaction. Mismatches are
    reported by paws_api.ListFacultyBaseAllocationDiscrepancies, never fixed
    silently.
  - Every change goes through paws_api.ApplyFacultyBaseAllocationChange: one
    transaction, role check (Developer, Owner / ADFA General), revision check,
    idempotent receipt (retry-safe), overlap check, audit in paws.DoeAuditEvent.
    Values are never edited or deleted in place; corrections add new rows.
  - No published DOE (paws.DoePolicyPublication, paws.DoeCalculationRecord) is
    read or written.
  Not applied to any live database by this change; release is a separate decision.
*/
SET NOCOUNT ON;
SET XACT_ABORT ON;
IF DB_NAME()<>N'VetMed-Ops' THROW 53060,'Migration 060 requires VetMed-Ops.',1;
IF OBJECT_ID(N'paws.DoeFacultyAllocation',N'U') IS NULL OR OBJECT_ID(N'paws.DoeFacultyTarget',N'U') IS NULL
   OR OBJECT_ID(N'paws.DoeAuditEvent',N'U') IS NULL OR OBJECT_ID(N'paws.DoePolicyVersion',N'U') IS NULL
   OR OBJECT_ID(N'paws.UserProfile',N'U') IS NULL OR OBJECT_ID(N'paws.Faculty',N'U') IS NULL
   OR DATABASE_PRINCIPAL_ID(N'paws_runtime_doe_admin_write') IS NULL OR DATABASE_PRINCIPAL_ID(N'paws_runtime_read') IS NULL
  THROW 53060,'Migration 060 requires the DOE allocation, target, audit and runtime roles (013, 017, 026, 027).',1;
IF COL_LENGTH(N'paws.DoeFacultyAllocation',N'LegacyAdditive') IS NOT NULL OR OBJECT_ID(N'paws.DoeBaseAllocationReceipt',N'U') IS NOT NULL
  THROW 53060,'Migration 060 is already applied; refusing to run it again.',1;
IF EXISTS(SELECT 1 FROM paws.DoeFacultyAllocation WHERE CategoryCode=N'teaching')
  THROW 53060,'Migration 060 refuses unexpected Teaching allocation rows.',1;
BEGIN TRANSACTION;
GO
ALTER TABLE paws.DoeFacultyAllocation ADD
  EffectiveFrom date NULL,
  EffectiveTo date NULL,
  DocumentReference nvarchar(512) NULL,
  AttachmentUrl nvarchar(1024) NULL,
  Notes nvarchar(1000) NULL,
  LegacyAdditive bit NOT NULL CONSTRAINT DF_DoeFacultyAllocation_LegacyAdditive DEFAULT (1),
  SourceAcademicYear nvarchar(32) NULL,
  ContinuedFromAllocationId uniqueidentifier NULL,
  ReceiptId uniqueidentifier NULL,
  DeactivatedReason nvarchar(32) NULL,
  CreatedBy nvarchar(128) NULL,
  UpdatedBy nvarchar(128) NULL;
GO
-- Imported rows: keep values and sources; cover their own academic year.
UPDATE paws.DoeFacultyAllocation
   SET EffectiveFrom=DATEFROMPARTS(CONVERT(int,LEFT(AcademicYear,4)),5,1),
       EffectiveTo=DATEFROMPARTS(CONVERT(int,LEFT(AcademicYear,4))+1,4,30)
 WHERE LegacyAdditive=1 AND EffectiveFrom IS NULL;
ALTER TABLE paws.DoeFacultyAllocation DROP CONSTRAINT CK_DoeFacultyAllocation_CategoryCode;
ALTER TABLE paws.DoeFacultyAllocation ADD CONSTRAINT CK_DoeFacultyAllocation_CategoryCode CHECK (CategoryCode IN (
  N'teaching', N'scholarly_activity', N'ppvm_cost_share', N'clinical_unsorted',
  N'clinical_teaching', N'clinical_activity_ppvm', N'research',
  N'contract_admin', N'service_admin', N'other', N'onboarding'
));
ALTER TABLE paws.DoeFacultyAllocation ADD
  CONSTRAINT CK_DoeFacultyAllocation_EffectiveDates CHECK (
    (EffectiveFrom IS NULL AND EffectiveTo IS NULL) OR
    (EffectiveFrom IS NOT NULL AND EffectiveTo IS NOT NULL AND EffectiveFrom<=EffectiveTo
     AND EffectiveFrom>=DATEFROMPARTS(TRY_CONVERT(int,LEFT(AcademicYear,4)),5,1)
     AND EffectiveTo<=DATEFROMPARTS(TRY_CONVERT(int,LEFT(AcademicYear,4))+1,4,30))),
  CONSTRAINT CK_DoeFacultyAllocation_TeachingNotAdditive CHECK (CategoryCode<>N'teaching' OR LegacyAdditive=0),
  CONSTRAINT CK_DoeFacultyAllocation_DeactivatedReason CHECK (DeactivatedReason IS NULL OR DeactivatedReason IN (N'superseded',N'removed',N'corrected',N'reversed'));
-- Dated values: several rows per category, one per start date.
DROP INDEX UX_DoeFacultyAllocation_FacultyYearCategoryActive ON paws.DoeFacultyAllocation;
CREATE UNIQUE INDEX UX_DoeFacultyAllocation_FacultyYearCategoryStartActive
  ON paws.DoeFacultyAllocation(FacultyId, AcademicYear, CategoryCode, EffectiveFrom) WHERE Active = 1;

CREATE TABLE paws.DoeBaseAllocationSet (
  FacultyId uniqueidentifier NOT NULL,
  AcademicYear nvarchar(32) NOT NULL,
  Revision bigint NOT NULL CONSTRAINT DF_DoeBaseAllocationSet_Revision DEFAULT (0),
  ConfirmedBy nvarchar(128) NULL,
  ConfirmedByName nvarchar(260) NULL,
  ConfirmedAtUtc datetime2(7) NULL,
  ConfirmationSourceYear nvarchar(32) NULL,
  ConfirmationReference nvarchar(512) NULL,
  ConfirmationReceiptId uniqueidentifier NULL,
  ConfirmationRevision bigint NULL,
  UpdatedAtUtc datetime2(7) NOT NULL CONSTRAINT DF_DoeBaseAllocationSet_UpdatedAtUtc DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_DoeBaseAllocationSet PRIMARY KEY (FacultyId, AcademicYear),
  CONSTRAINT FK_DoeBaseAllocationSet_Faculty FOREIGN KEY (FacultyId) REFERENCES paws.Faculty(FacultyId),
  CONSTRAINT CK_DoeBaseAllocationSet_Revision CHECK (Revision >= 0)
);
CREATE TABLE paws.DoeBaseAllocationReceipt (
  ReceiptId uniqueidentifier NOT NULL CONSTRAINT PK_DoeBaseAllocationReceipt PRIMARY KEY,
  FacultyId uniqueidentifier NOT NULL,
  AcademicYear nvarchar(32) NOT NULL,
  Action nvarchar(32) NOT NULL,
  RequestSha256 char(64) NOT NULL,
  ActorUid nvarchar(128) NOT NULL,
  ActorName nvarchar(260) NULL,
  Reason nvarchar(1000) NULL,
  DocumentReference nvarchar(512) NULL,
  CategoriesJson nvarchar(max) NOT NULL,
  BeforeJson nvarchar(max) NOT NULL,
  AfterJson nvarchar(max) NOT NULL,
  BeforeRevision bigint NOT NULL,
  AfterRevision bigint NOT NULL,
  ReversesReceiptId uniqueidentifier NULL,
  ReversedByReceiptId uniqueidentifier NULL,
  CreatedAtUtc datetime2(7) NOT NULL CONSTRAINT DF_DoeBaseAllocationReceipt_CreatedAtUtc DEFAULT SYSUTCDATETIME(),
  CONSTRAINT FK_DoeBaseAllocationReceipt_Set FOREIGN KEY (FacultyId, AcademicYear) REFERENCES paws.DoeBaseAllocationSet(FacultyId, AcademicYear),
  CONSTRAINT FK_DoeBaseAllocationReceipt_Reverses FOREIGN KEY (ReversesReceiptId) REFERENCES paws.DoeBaseAllocationReceipt(ReceiptId),
  CONSTRAINT CK_DoeBaseAllocationReceipt_Action CHECK (Action IN (N'save',N'remove',N'confirm',N'correct',N'amend',N'reverse')),
  CONSTRAINT CK_DoeBaseAllocationReceipt_Json CHECK (ISJSON(CategoriesJson)=1 AND ISJSON(BeforeJson)=1 AND ISJSON(AfterJson)=1),
  CONSTRAINT CK_DoeBaseAllocationReceipt_Sha CHECK (RequestSha256 NOT LIKE '%[^0-9a-f]%' AND LEN(RequestSha256)=64),
  CONSTRAINT CK_DoeBaseAllocationReceipt_Revisions CHECK (AfterRevision = BeforeRevision + 1),
  -- ISNULL: a NULL reason must fail the check, not pass it as unknown.
  CONSTRAINT CK_DoeBaseAllocationReceipt_ReverseReason CHECK (Action NOT IN (N'correct',N'amend',N'reverse',N'remove') OR (ISNULL(LEN(LTRIM(RTRIM(Reason))),0)>0 AND ISNULL(LEN(LTRIM(RTRIM(DocumentReference))),0)>0))
);
CREATE INDEX IX_DoeBaseAllocationReceipt_FacultyYear ON paws.DoeBaseAllocationReceipt(FacultyId, AcademicYear, CreatedAtUtc DESC);
GO
CREATE OR ALTER FUNCTION paws_api.BaseDoeActorCan(@ActorFirebaseUid nvarchar(128), @Need nvarchar(8)) RETURNS bit AS
BEGIN
  -- PAWS_DOE_BASE_ALLOCATION_060: edit = Developer, Owner / ADFA General; view adds Administrator / ADFA Regular.
  DECLARE @Role nvarchar(128)=(SELECT LOWER(LTRIM(RTRIM(BaseRole))) FROM paws.UserProfile WHERE FirebaseUid=@ActorFirebaseUid AND Active=1 AND MustChangePassword=0);
  IF @Role IS NULL RETURN 0;
  IF @Need=N'edit' RETURN IIF(@Role IN (N'developer',N'owner',N'adfa_general'),1,0);
  RETURN IIF(@Role IN (N'developer',N'owner',N'adfa_general',N'administrator',N'admin',N'adfa_regular'),1,0);
END;
GO
CREATE OR ALTER PROCEDURE paws_api.GetFacultyBaseAllocations @ActorFirebaseUid nvarchar(128), @FacultyId uniqueidentifier, @AcademicYear nvarchar(32) AS
BEGIN
  -- PAWS_DOE_BASE_ALLOCATION_060: read one Faculty member's base DOE for a year.
  SET NOCOUNT ON;
  IF paws_api.BaseDoeActorCan(@ActorFirebaseUid,N'view')<>1 THROW 53003,'BASE_DOE_ROLE_DENIED',1;
  IF NOT EXISTS(SELECT 1 FROM paws.Faculty WHERE FacultyId=@FacultyId) BEGIN SELECT CAST(NULL AS nvarchar(max)) AS responseJson; RETURN; END;
  SELECT (SELECT
    JSON_QUERY((SELECT f.FacultyId AS facultyId, f.DisplayName AS displayName, f.Fte AS fte, f.Active AS active FROM paws.Faculty f WHERE f.FacultyId=@FacultyId FOR JSON PATH,WITHOUT_ARRAY_WRAPPER,INCLUDE_NULL_VALUES)) AS faculty,
    ISNULL((SELECT s.Revision FROM paws.DoeBaseAllocationSet s WHERE s.FacultyId=@FacultyId AND s.AcademicYear=@AcademicYear),0) AS revision,
    JSON_QUERY((SELECT s.ConfirmedBy AS confirmedBy, s.ConfirmedByName AS confirmedByName, s.ConfirmedAtUtc AS confirmedAtUtc, s.ConfirmationSourceYear AS sourceAcademicYear,
                       s.ConfirmationReference AS reference, s.ConfirmationRevision AS confirmationRevision, s.ConfirmationReceiptId AS receiptId
                  FROM paws.DoeBaseAllocationSet s WHERE s.FacultyId=@FacultyId AND s.AcademicYear=@AcademicYear AND s.ConfirmedAtUtc IS NOT NULL
                   FOR JSON PATH,WITHOUT_ARRAY_WRAPPER,INCLUDE_NULL_VALUES)) AS confirmation,
    JSON_QUERY((SELECT t.DoeFacultyTargetId AS doeFacultyTargetId, t.ContractTeachingDoe AS contractTeachingDoe, t.OverrideDoe AS overrideDoe, t.OverrideReason AS overrideReason,
                       t.EffectiveTargetDoe AS effectiveTargetDoe, t.Source AS source
                  FROM paws.DoeFacultyTarget t WHERE t.FacultyId=@FacultyId AND t.AcademicYear=@AcademicYear AND t.Active=1
                   FOR JSON PATH,WITHOUT_ARRAY_WRAPPER,INCLUDE_NULL_VALUES)) AS target,
    JSON_QUERY(ISNULL((SELECT a.DoeFacultyAllocationId AS allocationId, a.FacultyId AS facultyId, a.AcademicYear AS academicYear, a.CategoryCode AS categoryCode,
                       a.AllocationDoe AS allocationDoe, CONVERT(char(10),a.EffectiveFrom,23) AS effectiveFrom, CONVERT(char(10),a.EffectiveTo,23) AS effectiveTo,
                       a.DocumentReference AS documentReference, a.SourceReference AS sourceReference, a.AttachmentUrl AS attachmentUrl, a.Notes AS notes,
                       a.LegacyAdditive AS legacyAdditive, a.SourceAcademicYear AS sourceAcademicYear, a.ContinuedFromAllocationId AS continuedFromAllocationId,
                       a.Active AS active, a.DeactivatedReason AS deactivatedReason, a.ReceiptId AS receiptId, a.CreatedAtUtc AS createdAtUtc, a.UpdatedAtUtc AS updatedAtUtc, a.CreatedBy AS createdBy
                  FROM paws.DoeFacultyAllocation a WHERE a.FacultyId=@FacultyId AND a.AcademicYear=@AcademicYear
                 ORDER BY a.CategoryCode, a.EffectiveFrom, a.DoeFacultyAllocationId FOR JSON PATH,INCLUDE_NULL_VALUES),N'[]')) AS rows
    FOR JSON PATH,WITHOUT_ARRAY_WRAPPER,INCLUDE_NULL_VALUES) AS responseJson;
END;
GO
CREATE OR ALTER PROCEDURE paws_api.ListBaseAllocationFaculty @ActorFirebaseUid nvarchar(128) AS
BEGIN
  -- PAWS_DOE_BASE_ALLOCATION_060
  SET NOCOUNT ON;
  IF paws_api.BaseDoeActorCan(@ActorFirebaseUid,N'view')<>1 THROW 53003,'BASE_DOE_ROLE_DENIED',1;
  SELECT JSON_QUERY(ISNULL((SELECT f.FacultyId AS facultyId, f.DisplayName AS displayName, f.Active AS active FROM paws.Faculty f
     WHERE f.RecordType=N'faculty' ORDER BY f.DisplayName, f.FacultyId FOR JSON PATH,INCLUDE_NULL_VALUES),N'[]')) AS responseJson;
END;
GO
CREATE OR ALTER PROCEDURE paws_api.ListFacultyBaseAllocationReceipts @ActorFirebaseUid nvarchar(128), @FacultyId uniqueidentifier, @AcademicYear nvarchar(32) AS
BEGIN
  -- PAWS_DOE_BASE_ALLOCATION_060: receipts for review, reversal and Change History.
  SET NOCOUNT ON;
  IF paws_api.BaseDoeActorCan(@ActorFirebaseUid,N'view')<>1 THROW 53003,'BASE_DOE_ROLE_DENIED',1;
  SELECT JSON_QUERY(ISNULL((SELECT r.ReceiptId AS receiptId, r.Action AS action, r.ActorUid AS actorUid, r.ActorName AS actorName, r.RequestSha256 AS requestSha256, r.Reason AS reason,
       r.DocumentReference AS documentReference, JSON_QUERY(r.CategoriesJson) AS categories, JSON_QUERY(r.BeforeJson) AS [before], JSON_QUERY(r.AfterJson) AS [after],
       r.BeforeRevision AS beforeRevision, r.AfterRevision AS afterRevision, r.ReversesReceiptId AS reversesReceiptId, r.ReversedByReceiptId AS reversedByReceiptId, r.CreatedAtUtc AS createdAtUtc
     FROM paws.DoeBaseAllocationReceipt r WHERE r.FacultyId=@FacultyId AND r.AcademicYear=@AcademicYear
    ORDER BY r.AfterRevision DESC FOR JSON PATH,INCLUDE_NULL_VALUES),N'[]')) AS responseJson;
END;
GO
CREATE OR ALTER PROCEDURE paws_api.ApplyFacultyBaseAllocationChange
  @ActorFirebaseUid nvarchar(128), @ReceiptId uniqueidentifier, @RequestSha256 char(64),
  @FacultyId uniqueidentifier, @AcademicYear nvarchar(32), @ExpectedRevision bigint, @Action nvarchar(32),
  @Reason nvarchar(1000) = NULL, @DocumentReference nvarchar(512) = NULL,
  @OperationsJson nvarchar(max), @CategoriesJson nvarchar(max), @BeforeJson nvarchar(max), @AfterJson nvarchar(max),
  @SyncTeaching bit = 0, @TeachingAnnualDoe decimal(12,6) = NULL, @ConfirmationJson nvarchar(max) = NULL,
  @ReversesReceiptId uniqueidentifier = NULL
AS
BEGIN
  -- PAWS_DOE_BASE_ALLOCATION_060: the only write path for base DOE.
  SET NOCOUNT ON;
  SET XACT_ABORT ON;
  IF paws_api.BaseDoeActorCan(@ActorFirebaseUid,N'edit')<>1 THROW 53003,'BASE_DOE_ROLE_DENIED',1;
  IF @ReceiptId IS NULL OR @RequestSha256 IS NULL OR @FacultyId IS NULL OR @ExpectedRevision IS NULL OR @ExpectedRevision<0
     OR ISJSON(@OperationsJson)<>1 OR ISJSON(@CategoriesJson)<>1 OR ISJSON(@BeforeJson)<>1 OR ISJSON(@AfterJson)<>1
     OR (@ConfirmationJson IS NOT NULL AND ISJSON(@ConfirmationJson)<>1)
     OR @Action NOT IN (N'save',N'remove',N'confirm',N'correct',N'amend',N'reverse')
     OR @AcademicYear NOT LIKE '[1-9][0-9][0-9][0-9]-[0-9][0-9]'
     OR TRY_CONVERT(int,RIGHT(@AcademicYear,2))<>(TRY_CONVERT(int,LEFT(@AcademicYear,4))+1)%100
     OR (@Action IN (N'correct',N'amend',N'reverse',N'remove') AND (ISNULL(LEN(LTRIM(RTRIM(@Reason))),0)=0 OR ISNULL(LEN(LTRIM(RTRIM(@DocumentReference))),0)=0))
    THROW 53060,'BASE_DOE_INVALID',1;
  DECLARE @YearStart date=DATEFROMPARTS(CONVERT(int,LEFT(@AcademicYear,4)),5,1), @YearEnd date=DATEFROMPARTS(CONVERT(int,LEFT(@AcademicYear,4))+1,4,30);
  DECLARE @ActorName nvarchar(260)=(SELECT DisplayName FROM paws.UserProfile WHERE FirebaseUid=@ActorFirebaseUid);
  BEGIN TRY
    BEGIN TRANSACTION;
    IF NOT EXISTS(SELECT 1 FROM paws.Faculty WITH (UPDLOCK,HOLDLOCK) WHERE FacultyId=@FacultyId) THROW 53041,'FACULTY_NOT_FOUND',1;
    -- Serialize every write for one Faculty member and year.
    IF NOT EXISTS(SELECT 1 FROM paws.DoeBaseAllocationSet WITH (UPDLOCK,HOLDLOCK) WHERE FacultyId=@FacultyId AND AcademicYear=@AcademicYear)
      INSERT paws.DoeBaseAllocationSet(FacultyId,AcademicYear,Revision) VALUES(@FacultyId,@AcademicYear,0);
    DECLARE @Revision bigint=(SELECT Revision FROM paws.DoeBaseAllocationSet WITH (UPDLOCK,HOLDLOCK) WHERE FacultyId=@FacultyId AND AcademicYear=@AcademicYear);
    -- Retry-safe: the same receipt with the same request returns the saved result.
    DECLARE @PriorSha char(64), @PriorFaculty uniqueidentifier, @PriorYear nvarchar(32), @PriorAfter bigint, @PriorActor nvarchar(128);
    SELECT @PriorSha=RequestSha256, @PriorFaculty=FacultyId, @PriorYear=AcademicYear, @PriorAfter=AfterRevision, @PriorActor=ActorUid
      FROM paws.DoeBaseAllocationReceipt WITH (UPDLOCK,HOLDLOCK) WHERE ReceiptId=@ReceiptId;
    IF @PriorSha IS NOT NULL
    BEGIN
      IF @PriorSha<>@RequestSha256 OR @PriorFaculty<>@FacultyId OR @PriorYear<>@AcademicYear OR @PriorActor<>@ActorFirebaseUid
        THROW 53061,'BASE_DOE_RECEIPT_CONFLICT',1;
      COMMIT TRANSACTION;
      SELECT (SELECT @ReceiptId AS receiptId, @PriorAfter AS revision, CAST(1 AS bit) AS idempotentReplay FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS responseJson;
      RETURN;
    END;
    IF @Revision<>@ExpectedRevision THROW 53062,'BASE_DOE_CHANGED',1;
    IF @ReversesReceiptId IS NOT NULL
    BEGIN
      DECLARE @OriginalRevision bigint, @OriginalReversedBy uniqueidentifier, @OriginalCategories nvarchar(max);
      SELECT @OriginalRevision=AfterRevision, @OriginalReversedBy=ReversedByReceiptId, @OriginalCategories=CategoriesJson
        FROM paws.DoeBaseAllocationReceipt WITH (UPDLOCK,HOLDLOCK) WHERE ReceiptId=@ReversesReceiptId AND FacultyId=@FacultyId AND AcademicYear=@AcademicYear;
      IF @OriginalRevision IS NULL OR @Action<>N'reverse' THROW 53065,'BASE_DOE_REVERSAL_INVALID',1;
      IF @OriginalReversedBy IS NOT NULL THROW 53065,'BASE_DOE_ALREADY_REVERSED',1;
      -- Never overwrite later valid changes: a later, still-standing change to any of the same categories blocks the reversal.
      IF EXISTS(SELECT 1 FROM paws.DoeBaseAllocationReceipt later
                 WHERE later.FacultyId=@FacultyId AND later.AcademicYear=@AcademicYear AND later.AfterRevision>@OriginalRevision
                   AND later.ReversedByReceiptId IS NULL
                   AND EXISTS(SELECT 1 FROM OPENJSON(later.CategoriesJson) l JOIN OPENJSON(@OriginalCategories) o ON o.[value]=l.[value] OR l.[value]=N'all' OR o.[value]=N'all'))
        THROW 53066,'BASE_DOE_REVERSAL_BLOCKED',1;
    END
    ELSE IF @Action=N'reverse' THROW 53065,'BASE_DOE_REVERSAL_INVALID',1;

    DECLARE @Ops TABLE(Seq int IDENTITY(1,1) PRIMARY KEY, Op nvarchar(16), AllocationId uniqueidentifier, CategoryCode nvarchar(64), AllocationDoe decimal(12,6),
      EffectiveFrom date, EffectiveTo date, DocumentReference nvarchar(512), SourceReference nvarchar(512), AttachmentUrl nvarchar(1024), Notes nvarchar(1000),
      SourceAcademicYear nvarchar(32), ContinuedFromAllocationId uniqueidentifier, DeactivatedReason nvarchar(32), LegacyAdditive bit);
    INSERT @Ops(Op,AllocationId,CategoryCode,AllocationDoe,EffectiveFrom,EffectiveTo,DocumentReference,SourceReference,AttachmentUrl,Notes,SourceAcademicYear,ContinuedFromAllocationId,DeactivatedReason,LegacyAdditive)
    SELECT op,allocationId,categoryCode,allocationDoe,effectiveFrom,effectiveTo,documentReference,sourceReference,attachmentUrl,notes,sourceAcademicYear,continuedFromAllocationId,deactivatedReason,legacyAdditive
      FROM OPENJSON(@OperationsJson) WITH (op nvarchar(16), allocationId uniqueidentifier, categoryCode nvarchar(64), allocationDoe decimal(12,6), effectiveFrom date, effectiveTo date,
        documentReference nvarchar(512), sourceReference nvarchar(512), attachmentUrl nvarchar(1024), notes nvarchar(1000), sourceAcademicYear nvarchar(32),
        continuedFromAllocationId uniqueidentifier, deactivatedReason nvarchar(32), legacyAdditive bit);
    IF NOT EXISTS(SELECT 1 FROM @Ops) AND @Action<>N'confirm' THROW 53060,'BASE_DOE_NOTHING_TO_CHANGE',1;
    IF EXISTS(SELECT 1 FROM @Ops WHERE Op NOT IN (N'insert',N'trim',N'deactivate',N'reactivate') OR AllocationId IS NULL)
      OR EXISTS(SELECT 1 FROM @Ops o WHERE o.Op<>N'insert' AND NOT EXISTS(SELECT 1 FROM paws.DoeFacultyAllocation a WITH (UPDLOCK,HOLDLOCK) WHERE a.DoeFacultyAllocationId=o.AllocationId AND a.FacultyId=@FacultyId AND a.AcademicYear=@AcademicYear))
      OR EXISTS(SELECT 1 FROM @Ops WHERE Op=N'insert' AND (AllocationDoe IS NULL OR AllocationDoe<0 OR AllocationDoe>100 OR EffectiveFrom IS NULL OR EffectiveTo IS NULL OR CategoryCode IS NULL))
      OR EXISTS(SELECT 1 FROM @Ops WHERE Op IN (N'trim',N'reactivate') AND (EffectiveFrom IS NULL OR EffectiveTo IS NULL))
      THROW 53060,'BASE_DOE_INVALID_OPERATION',1;
    -- Only confirmation may carry additive counting, from an unchanged prior year-end source.
    DECLARE @PriorYearEnd date=DATEADD(day,-1,@YearStart);
    DECLARE @CarrySourceYear nvarchar(32)=CONCAT(YEAR(@PriorYearEnd)-1,N'-',RIGHT(CONVERT(nvarchar(4),YEAR(@PriorYearEnd)),2));
    IF EXISTS(SELECT 1 FROM @Ops o WHERE o.LegacyAdditive=1 AND
      (@Action<>N'confirm' OR o.Op<>N'insert' OR o.CategoryCode IN (N'teaching',N'research',N'service_admin')
       OR ISNULL(o.SourceAcademicYear,N'')<>@CarrySourceYear OR o.EffectiveFrom<>@YearStart OR o.EffectiveTo<>@YearEnd
       OR NOT EXISTS(SELECT 1 FROM paws.DoeFacultyAllocation s WITH (UPDLOCK,HOLDLOCK)
          WHERE s.FacultyId=@FacultyId AND s.AcademicYear=@CarrySourceYear AND s.CategoryCode=o.CategoryCode
            AND s.Active=1 AND s.LegacyAdditive=1 AND s.AllocationDoe=o.AllocationDoe
            AND s.EffectiveFrom<=@PriorYearEnd AND s.EffectiveTo>=@PriorYearEnd)))
      THROW 53060,'BASE_DOE_INVALID_OPERATION',1;
    DECLARE @PolicyVersionId uniqueidentifier;
    IF EXISTS(SELECT 1 FROM @Ops WHERE Op=N'insert')
    BEGIN
      SELECT TOP (1) @PolicyVersionId=PolicyVersionId FROM paws.DoePolicyVersion WHERE AcademicYear=@AcademicYear ORDER BY Active DESC, CreatedAtUtc DESC, PolicyVersionId;
      IF @PolicyVersionId IS NULL THROW 53063,'DOE_POLICY_REQUIRED',1;
    END;
    -- Values are never edited in place: only dates (trim), Active and the reason change.
    -- Deactivations first, so a restored start date never meets a row that is being ended.
    UPDATE a SET Active=0, DeactivatedReason=ISNULL(o.DeactivatedReason,N'superseded'), UpdatedBy=@ActorFirebaseUid, UpdatedAtUtc=SYSUTCDATETIME()
      FROM paws.DoeFacultyAllocation a JOIN @Ops o ON o.AllocationId=a.DoeFacultyAllocationId AND o.Op=N'deactivate' WHERE a.Active=1;
    UPDATE a SET EffectiveFrom=o.EffectiveFrom, EffectiveTo=o.EffectiveTo, UpdatedBy=@ActorFirebaseUid, UpdatedAtUtc=SYSUTCDATETIME()
      FROM paws.DoeFacultyAllocation a JOIN @Ops o ON o.AllocationId=a.DoeFacultyAllocationId AND o.Op=N'trim' WHERE a.Active=1;
    UPDATE a SET Active=1, DeactivatedReason=NULL, EffectiveFrom=o.EffectiveFrom, EffectiveTo=o.EffectiveTo, UpdatedBy=@ActorFirebaseUid, UpdatedAtUtc=SYSUTCDATETIME()
      FROM paws.DoeFacultyAllocation a JOIN @Ops o ON o.AllocationId=a.DoeFacultyAllocationId AND o.Op=N'reactivate' WHERE a.Active=0;
    INSERT paws.DoeFacultyAllocation(DoeFacultyAllocationId,FacultyId,AcademicYear,CategoryCode,AllocationDoe,SourceReference,PolicyVersionId,Active,
      EffectiveFrom,EffectiveTo,DocumentReference,AttachmentUrl,Notes,LegacyAdditive,SourceAcademicYear,ContinuedFromAllocationId,ReceiptId,CreatedBy,UpdatedBy)
    SELECT o.AllocationId,@FacultyId,@AcademicYear,o.CategoryCode,o.AllocationDoe,
           COALESCE(NULLIF(LTRIM(RTRIM(o.SourceReference)),N''),NULLIF(LTRIM(RTRIM(o.DocumentReference)),N''),N'PAWS base DOE'),
           @PolicyVersionId,1,o.EffectiveFrom,o.EffectiveTo,NULLIF(LTRIM(RTRIM(o.DocumentReference)),N''),o.AttachmentUrl,o.Notes,ISNULL(o.LegacyAdditive,0),o.SourceAcademicYear,o.ContinuedFromAllocationId,@ReceiptId,@ActorFirebaseUid,@ActorFirebaseUid
      FROM @Ops o WHERE o.Op=N'insert';
    -- One value per day per category.
    IF EXISTS(SELECT 1 FROM paws.DoeFacultyAllocation a JOIN paws.DoeFacultyAllocation b
                ON a.FacultyId=b.FacultyId AND a.AcademicYear=b.AcademicYear AND a.CategoryCode=b.CategoryCode AND a.DoeFacultyAllocationId<b.DoeFacultyAllocationId
               WHERE a.FacultyId=@FacultyId AND a.AcademicYear=@AcademicYear AND a.Active=1 AND b.Active=1
                 AND ISNULL(a.EffectiveFrom,@YearStart)<=ISNULL(b.EffectiveTo,@YearEnd) AND ISNULL(b.EffectiveFrom,@YearStart)<=ISNULL(a.EffectiveTo,@YearEnd))
      THROW 53064,'BASE_DOE_OVERLAP',1;
    IF @SyncTeaching=1
    BEGIN
      IF EXISTS(SELECT 1 FROM paws.DoeFacultyTarget WITH (UPDLOCK,HOLDLOCK) WHERE FacultyId=@FacultyId AND AcademicYear=@AcademicYear AND Active=1)
        UPDATE paws.DoeFacultyTarget SET ContractTeachingDoe=@TeachingAnnualDoe, Source=N'base_allocation', UpdatedBy=@ActorFirebaseUid, UpdatedAtUtc=SYSUTCDATETIME()
         WHERE FacultyId=@FacultyId AND AcademicYear=@AcademicYear AND Active=1;
      ELSE
        INSERT paws.DoeFacultyTarget(DoeFacultyTargetId,FacultyId,AcademicYear,ContractTeachingDoe,Source,PolicyVersionId,Active,UpdatedBy)
        VALUES(NEWID(),@FacultyId,@AcademicYear,@TeachingAnnualDoe,N'base_allocation',NULL,1,@ActorFirebaseUid);
    END;
    SET @Revision=@Revision+1;
    UPDATE paws.DoeBaseAllocationSet SET Revision=@Revision, UpdatedAtUtc=SYSUTCDATETIME() WHERE FacultyId=@FacultyId AND AcademicYear=@AcademicYear;
    IF @Action=N'confirm'
      UPDATE paws.DoeBaseAllocationSet
         SET ConfirmedBy=@ActorFirebaseUid, ConfirmedByName=@ActorName, ConfirmedAtUtc=SYSUTCDATETIME(),
             ConfirmationSourceYear=JSON_VALUE(@ConfirmationJson,'$.sourceAcademicYear'), ConfirmationReference=@DocumentReference,
             ConfirmationReceiptId=@ReceiptId, ConfirmationRevision=@Revision
       WHERE FacultyId=@FacultyId AND AcademicYear=@AcademicYear;
    INSERT paws.DoeBaseAllocationReceipt(ReceiptId,FacultyId,AcademicYear,Action,RequestSha256,ActorUid,ActorName,Reason,DocumentReference,CategoriesJson,BeforeJson,AfterJson,BeforeRevision,AfterRevision,ReversesReceiptId)
    VALUES(@ReceiptId,@FacultyId,@AcademicYear,@Action,@RequestSha256,@ActorFirebaseUid,@ActorName,NULLIF(LTRIM(RTRIM(@Reason)),N''),NULLIF(LTRIM(RTRIM(@DocumentReference)),N''),@CategoriesJson,@BeforeJson,@AfterJson,@Revision-1,@Revision,@ReversesReceiptId);
    IF @ReversesReceiptId IS NOT NULL UPDATE paws.DoeBaseAllocationReceipt SET ReversedByReceiptId=@ReceiptId WHERE ReceiptId=@ReversesReceiptId;
    INSERT paws.DoeAuditEvent(AuditEventId,PolicyVersionId,AcademicYear,Action,EntityType,EntityId,FacultyId,ActorUid,ActorName,BeforeJson,AfterJson)
    VALUES(NEWID(),@PolicyVersionId,@AcademicYear,N'faculty_doe_base_'+@Action,N'faculty_doe_base_allocation',CONVERT(nvarchar(36),@ReceiptId),@FacultyId,@ActorFirebaseUid,@ActorName,
      (SELECT @AcademicYear AS academicYear, JSON_QUERY(@CategoriesJson) AS categories, JSON_QUERY(@BeforeJson) AS [values] FOR JSON PATH,WITHOUT_ARRAY_WRAPPER),
      (SELECT @AcademicYear AS academicYear, JSON_QUERY(@CategoriesJson) AS categories, JSON_QUERY(@AfterJson) AS [values], @Reason AS reason, @DocumentReference AS documentReference,
              CONVERT(nvarchar(36),@ReceiptId) AS receiptId, CONVERT(nvarchar(36),@ReversesReceiptId) AS reversesReceiptId, JSON_VALUE(@ConfirmationJson,'$.sourceAcademicYear') AS sourceAcademicYear
          FOR JSON PATH,WITHOUT_ARRAY_WRAPPER));
    COMMIT TRANSACTION;
    SELECT (SELECT @ReceiptId AS receiptId, @Revision AS revision, CAST(0 AS bit) AS idempotentReplay FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS responseJson;
  END TRY
  BEGIN CATCH
    IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
    THROW;
  END CATCH
END;
GO
CREATE OR ALTER PROCEDURE paws_api.ListFacultyBaseAllocationDiscrepancies @ActorFirebaseUid nvarchar(128), @AcademicYear nvarchar(32) AS
BEGIN
  -- PAWS_DOE_BASE_ALLOCATION_060: report, never repair. Dated Teaching rows whose
  -- day-weighted annual value differs from ContractTeachingDoe (for example after
  -- an import changed the target), and overlapping active values.
  SET NOCOUNT ON;
  IF paws_api.BaseDoeActorCan(@ActorFirebaseUid,N'view')<>1 THROW 53003,'BASE_DOE_ROLE_DENIED',1;
  DECLARE @YearStart date=DATEFROMPARTS(CONVERT(int,LEFT(@AcademicYear,4)),5,1), @YearEnd date=DATEFROMPARTS(CONVERT(int,LEFT(@AcademicYear,4))+1,4,30);
  DECLARE @Days int=DATEDIFF(day,@YearStart,@YearEnd)+1;
  WITH teaching AS (
    SELECT a.FacultyId, SUM(DATEDIFF(day,ISNULL(a.EffectiveFrom,@YearStart),ISNULL(a.EffectiveTo,@YearEnd))+1) AS coveredDays,
           SUM(CONVERT(decimal(18,6),a.AllocationDoe)*(DATEDIFF(day,ISNULL(a.EffectiveFrom,@YearStart),ISNULL(a.EffectiveTo,@YearEnd))+1)) AS weighted
      FROM paws.DoeFacultyAllocation a WHERE a.AcademicYear=@AcademicYear AND a.CategoryCode=N'teaching' AND a.Active=1 GROUP BY a.FacultyId)
  SELECT JSON_QUERY(ISNULL((
    SELECT x.facultyId, x.kind, x.categoryCode, x.baseDoe, x.contractTeachingDoe FROM (
      SELECT t.FacultyId AS facultyId, N'teaching_target_mismatch' AS kind, N'teaching' AS categoryCode,
             CASE WHEN t.coveredDays=@Days THEN ROUND(t.weighted/@Days,4) END AS baseDoe, g.ContractTeachingDoe AS contractTeachingDoe
        FROM teaching t LEFT JOIN paws.DoeFacultyTarget g ON g.FacultyId=t.FacultyId AND g.AcademicYear=@AcademicYear AND g.Active=1
       WHERE (g.ContractTeachingDoe IS NULL AND t.coveredDays=@Days)
          OR (t.coveredDays=@Days AND ABS(ROUND(t.weighted/@Days,4)-ROUND(g.ContractTeachingDoe,4))>0.0001)
          OR (t.coveredDays<>@Days AND g.ContractTeachingDoe IS NOT NULL)
      UNION ALL
      SELECT DISTINCT a.FacultyId, N'overlap', a.CategoryCode, NULL, NULL
        FROM paws.DoeFacultyAllocation a JOIN paws.DoeFacultyAllocation b
          ON a.FacultyId=b.FacultyId AND a.AcademicYear=b.AcademicYear AND a.CategoryCode=b.CategoryCode AND a.DoeFacultyAllocationId<b.DoeFacultyAllocationId
       WHERE a.AcademicYear=@AcademicYear AND a.Active=1 AND b.Active=1
         AND ISNULL(a.EffectiveFrom,@YearStart)<=ISNULL(b.EffectiveTo,@YearEnd) AND ISNULL(b.EffectiveFrom,@YearStart)<=ISNULL(a.EffectiveTo,@YearEnd)
    ) x ORDER BY x.facultyId, x.kind FOR JSON PATH,INCLUDE_NULL_VALUES),N'[]')) AS responseJson;
END;
GO
-- Writes only through the procedure; reads through the read procedures. The
-- existing column-scoped read of imported rows gains LegacyAdditive so the
-- Workload / Contract panel keeps showing exactly the imported allocation.
GRANT SELECT ON OBJECT::paws.DoeFacultyAllocation (LegacyAdditive) TO [paws_runtime_read];
GRANT EXECUTE ON OBJECT::paws_api.GetFacultyBaseAllocations TO [paws_runtime_read];
GRANT EXECUTE ON OBJECT::paws_api.ListBaseAllocationFaculty TO [paws_runtime_read];
GRANT EXECUTE ON OBJECT::paws_api.ListFacultyBaseAllocationReceipts TO [paws_runtime_read];
GRANT EXECUTE ON OBJECT::paws_api.ListFacultyBaseAllocationDiscrepancies TO [paws_runtime_read];
GRANT EXECUTE ON OBJECT::paws_api.ApplyFacultyBaseAllocationChange TO [paws_runtime_doe_admin_write];
GO
COMMIT;
GO
