-- 프레임 북마크(나중에 이 프레임으로 촬영) + 편집기 자산 업로드 종류
ALTER TYPE "UploadKind" ADD VALUE 'EDIT_ASSET';

CREATE TABLE "FrameSave" (
    "userId" TEXT NOT NULL,
    "frameId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FrameSave_pkey" PRIMARY KEY ("userId","frameId")
);
CREATE INDEX "FrameSave_userId_createdAt_idx" ON "FrameSave"("userId", "createdAt");
ALTER TABLE "FrameSave" ADD CONSTRAINT "FrameSave_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FrameSave" ADD CONSTRAINT "FrameSave_frameId_fkey" FOREIGN KEY ("frameId") REFERENCES "Frame"("id") ON DELETE CASCADE ON UPDATE CASCADE;
