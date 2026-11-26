-- 대기자 + 가격 질문(오디언스 증거)
CREATE TYPE "WaitRole" AS ENUM ('FAN', 'CREATOR');
CREATE TYPE "PriceAnswer" AS ENUM ('FREE_ONLY', 'INR_49', 'INR_99', 'INR_149', 'INR_299', 'USD_EQUIVALENT');
CREATE TYPE "WouldUse" AS ENUM ('WEEKLY', 'MONTHLY', 'TRY_ONCE', 'NOT_SURE');

CREATE TABLE "WaitlistEntry" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "country" VARCHAR(2),
    "role" "WaitRole" NOT NULL,
    "followsTushar" BOOLEAN NOT NULL,
    "priceAnswer" "PriceAnswer" NOT NULL,
    "wouldUse" "WouldUse" NOT NULL,
    "source" VARCHAR(40),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WaitlistEntry_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WaitlistEntry_email_key" ON "WaitlistEntry"("email");
CREATE INDEX "WaitlistEntry_createdAt_idx" ON "WaitlistEntry"("createdAt");
