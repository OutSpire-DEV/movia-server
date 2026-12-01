-- Creator's Pick: 크리에이터가 자기 프레임으로 찍은 팬 영상을 골라 줌(추가만 — 이전 버전 코드와 호환)
ALTER TYPE "NotificationType" ADD VALUE 'CREATOR_PICK';

ALTER TABLE "Post" ADD COLUMN "pickedAt" TIMESTAMP(3);

CREATE INDEX "Post_frameId_pickedAt_idx" ON "Post"("frameId", "pickedAt");
