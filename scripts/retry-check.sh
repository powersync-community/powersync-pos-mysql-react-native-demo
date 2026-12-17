#!/usr/bin/env bash
# Retry safety of POST /api/sales (SPEC_POWERSYNC_EXISTING_API.md, section 3). Expected output in the comments.
set -u
cd "$(dirname "$0")/.."
source scripts/lib.sh
TOKEN=$(token t1)
P=$(curl -s $API/api/products -H "Authorization: Bearer $TOKEN" | jq -r '.[] | select(.sku == "LATTE") | .id')
uuid() { uuidgen | tr 'A-Z' 'a-z'; }
sale() { echo "{\"id\":\"$1\",\"kind\":\"sale\",\"sold_at\":\"${2:-$(date -u +%Y-%m-%dT%H:%M:%S.000Z)}\",\"total\":\"9.00\",\"lines\":[{\"id\":\"$(uuid)\",\"product_id\":\"$P\",\"qty\":2,\"unit_price\":\"4.50\"}]}"; }
refund() { echo "{\"id\":\"$1\",\"kind\":\"refund\",\"total\":\"9.00\",\"original_sale_id\":\"$2\",\"lines\":[]}"; }
count() { sql "SELECT COUNT(*) FROM $1" | tail -1; }
codes() { sort | tr '\n' ' '; }  # status codes on one line, sorted

S=$(uuid); BODY=$(sale $S)
echo "same id twice: $(post "$BODY") $(post "$BODY"), rows $(count "sales WHERE id = '$S'"), lines $(count "sale_lines WHERE sale_id = '$S'")"  # 201 200, rows 1, lines 1

S2=$(uuid); BODY=$(sale $S2)
echo "5 concurrent copies of a sale: $({ for i in 1 2 3 4 5; do post "$BODY" & done; wait; } | codes)rows $(count "sales WHERE id = '$S2'")"  # 200 200 200 200 201, rows 1

R1=$(uuid); R2=$(uuid)
echo "refund R1, retry R1, new R2: $(post "$(refund $R1 $S)") $(post "$(refund $R1 $S)") $(post "$(refund $R2 $S)")"  # 201 200 409

S3=$(uuid); post "$(sale $S3)" >/dev/null; R3=$(uuid); BODY=$(refund $R3 $S3)
echo "5 concurrent copies of one refund: $({ for i in 1 2 3 4 5; do post "$BODY" & done; wait; } | codes)refunds $(count "sales WHERE original_sale_id = '$S3'")"  # 200 200 200 200 201, refunds 1

S4=$(uuid); post "$(sale $S4)" >/dev/null
echo "5 concurrent different refunds: $({ for i in 1 2 3 4 5; do post "$(refund $(uuid) $S4)" & done; wait; } | codes)refunds $(count "sales WHERE original_sale_id = '$S4'")"  # 201 409 409 409 409, refunds 1

S5=$(uuid); THEN=$(date -u -v-3H +%Y-%m-%dT%H:%M:%S.123Z 2>/dev/null || date -u -d '-3 hours' +%Y-%m-%dT%H:%M:%S.123Z)
post "$(sale $S5 $THEN)" >/dev/null
echo "sold_at $THEN stored as: $(sql "SELECT sold_at, total FROM sales WHERE id = '$S5'" | tail -1), line $(sql "SELECT unit_price FROM sale_lines WHERE sale_id = '$S5'" | tail -1)"  # same time (UTC), 9.00, 4.50

OLD=$(jq -nc --arg p "$P" '{kind: "sale", total: 9.0, lines: [{product_id: $p, qty: 2, unit_price: 4.5}]}')
echo "no id/sold_at (main app): $(post "$OLD")"  # 201
BAD='{"kind": "sale", "total": "nine", "lines": []}'
echo "bad money: $(post "$BAD")"  # 400
