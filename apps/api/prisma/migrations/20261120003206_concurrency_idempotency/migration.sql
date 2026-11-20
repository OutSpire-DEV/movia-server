-- AlterEnum
ALTER TYPE "UploadStatus" ADD VALUE 'COMPLETING';

-- AlterTable
ALTER TABLE "Frame" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "Post" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "ProcessingJob" ADD COLUMN     "leaseUntil" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "IdempotencyKey" (
    "userId" TEXT NOT NULL,
    "key" VARCHAR(128) NOT NULL,
    "method" VARCHAR(8) NOT NULL,
    "path" VARCHAR(200) NOT NULL,
    "requestHash" VARCHAR(64) NOT NULL,
    "status" VARCHAR(12) NOT NULL,
    "statusCode" INTEGER,
    "response" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdempotencyKey_pkey" PRIMARY KEY ("userId","key")
);

-- CreateIndex
CREATE INDEX "IdempotencyKey_createdAt_idx" ON "IdempotencyKey"("createdAt");

-- CreateIndex
CREATE INDEX "ProcessingJob_status_leaseUntil_idx" ON "ProcessingJob"("status", "leaseUntil");

-- 숫자 칸이 음수가 되면(동시성 버그) 쓰기 자체가 실패하도록 DB에서 막음
ALTER TABLE "Post" ADD CONSTRAINT "Post_counts_nonnegative"
  CHECK ("likeCount" >= 0 AND "commentCount" >= 0 AND "saveCount" >= 0 AND "viewCount" >= 0);
ALTER TABLE "Frame" ADD CONSTRAINT "Frame_useCount_nonnegative" CHECK ("useCount" >= 0);
ALTER TABLE "Follow" ADD CONSTRAINT "Follow_not_self" CHECK ("followerId" <> "followeeId");
