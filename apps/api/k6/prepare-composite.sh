#!/usr/bin/env bash
# k6/composite-poll.js용 준비: 게스트 로그인 → 그 사용자의 합성 작업 한 줄(RUNNING, 진행률 40) → TOKEN·COMPOSITE_ID 출력
# 사용: BASE=http://localhost:3000 DATABASE_URL=postgresql://... bash k6/prepare-composite.sh
set -euo pipefail
BASE=${BASE:-http://localhost:3000}
R=$(curl -s -X POST "$BASE/api/v1/auth/guest" -H 'Content-Type: application/json' -d '{"nickname":"k6"}')
TOKEN=$(node -e "console.log(JSON.parse(process.argv[1]).data.accessToken)" "$R")
UID_=$(node -e "console.log(JSON.parse(process.argv[1]).data.user.id)" "$R")
FRAME=$(psql "$DATABASE_URL" -Atc "SELECT id FROM \"Frame\" WHERE status='PUBLISHED' LIMIT 1")
CID="k6-$(date +%s)"
psql "$DATABASE_URL" -qc "INSERT INTO \"CompositeJob\" (id,\"userId\",\"frameId\",\"camKey\",status,progress) VALUES ('$CID','$UID_','$FRAME','camera-raw/$UID_/k6.webm','RUNNING',40)"
echo "TOKEN=$TOKEN"
echo "COMPOSITE_ID=$CID"
