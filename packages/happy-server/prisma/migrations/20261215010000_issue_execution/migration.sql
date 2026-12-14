ALTER TABLE "OrgTeamIssue" ADD COLUMN "executionRequestId" TEXT,
    ADD COLUMN "executionDispatchId" TEXT, ADD COLUMN "githubIssueUrl" TEXT;
CREATE UNIQUE INDEX "OrgTeamIssue_executionDispatchId_key" ON "OrgTeamIssue"("executionDispatchId");
CREATE INDEX "OrgTeamIssue_prUrl_idx" ON "OrgTeamIssue"("prUrl");
CREATE INDEX "OrgTeamIssue_githubIssueUrl_idx" ON "OrgTeamIssue"("githubIssueUrl");
ALTER TABLE "ProjectLocalMapping" ADD COLUMN "expectedBranch" TEXT;
