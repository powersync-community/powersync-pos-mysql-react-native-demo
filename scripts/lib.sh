# Helpers for the curl checks: source scripts/lib.sh
API=${API:-localhost:8081}
token() { curl -s $API/api/auth/token -H 'content-type: application/json' -d "{\"terminal_id\":\"${1:-t1}\"}" | jq -r .token; }
post() { curl -s -o /dev/null -w '%{http_code}\n' $API/api/sales -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d "$1"; }
sql() { docker compose exec -T mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" pos -e "$1" 2>/dev/null' sh "$1"; }
