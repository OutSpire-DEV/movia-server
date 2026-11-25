-- 서버 합성(카메라 원본 + 프레임) 작업
ALTER TYPE "UploadKind" ADD VALUE 'CAMERA_RAW';
ALTER TYPE "NotificationType" ADD VALUE 'COMPOSITE_DONE';

CREATE TABLE "CompositeJob" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "frameId" TEXT NOT NULL,
    "camKey" TEXT NOT NULL,
    "options" JSONB,
    "status" "JobStatus" NOT NULL DEFAULT 'QUEUED',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "outputKey" TEXT,
    "durationMs" INTEGER,
    "report" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "CompositeJob_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CompositeJob_status_createdAt_idx" ON "CompositeJob"("status", "createdAt");
CREATE INDEX "CompositeJob_userId_createdAt_idx" ON "CompositeJob"("userId", "createdAt");
ALTER TABLE "CompositeJob" ADD CONSTRAINT "CompositeJob_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 프레임 처리 진행률, 프레임 난이도·박자
ALTER TABLE "ProcessingJob" ADD COLUMN "progress" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Frame" ADD COLUMN "difficulty" INTEGER;
ALTER TABLE "Frame" ADD COLUMN "bpm" INTEGER;
