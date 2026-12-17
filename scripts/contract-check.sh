#!/usr/bin/env bash
# The API contract check from SPEC.md. Expected output in the comments.
set -u
API=localhost:8081
TOKEN=$(curl -s $API/api/auth/token -H 'content-type: application/json' -d '{"terminal_id":"t1"}' | jq -r .token)
AUTH="Authorization: Bearer $TOKEN"
curl -s -o /dev/null -w '%{http_code}\n' $API/api/products                         # 401
curl -s $API/.well-known/jwks.json | jq -r '.keys[0].kid'                           # pos-api-1
curl -s $API/api/products -H "$AUTH" | jq length                                    # 8
P=$(curl -s $API/api/products -H "$AUTH" | jq -r '.[0].id')
SALE=$(curl -s $API/api/sales -H "$AUTH" -H 'content-type: application/json' \
  -d "{\"kind\":\"sale\",\"total\":9.0,\"lines\":[{\"product_id\":\"$P\",\"qty\":2,\"unit_price\":4.5}]}" | jq -r .id)
curl -s $API/api/sales -H "$AUTH" | jq -c '.[0] | {items, total, refunded}'        # 2, 9.0, false
refund() { curl -s -o /dev/null -w '%{http_code}\n' $API/api/sales -H "$AUTH" -H 'content-type: application/json' \
  -d "{\"kind\":\"refund\",\"total\":9.0,\"original_sale_id\":\"$SALE\",\"lines\":[]}"; }
refund                                                                               # 201
refund                                                                               # 409
