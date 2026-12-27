#!/bin/bash
# FitFlex Rewards, step 2 of the test plan: how many gyms, people and payments are in the database today, so the owner can
# see whether everything there is really a test. READ ONLY.
#
#   bash rewards-readiness-count.sh
#
# - Asks for the database address. It is not shown, not saved, and sent nowhere but to that database.
# - The database itself refuses writes for this session, and the transaction is rolled back.
# - Prints totals only: no name, phone, email, gym name, id or amount.
# Needs psql, or a FitFlex backend folder with its packages installed (it looks in ~/FitFlex).
set -u

# read, not $(cat ...): the bash 3.2 that ships with macOS misreads a heredoc inside $( ).
IFS= read -r -d '' SQL <<'END_SQL'
WITH
g AS (SELECT to_jsonb(x) AS r FROM "Gym" x),
gyms AS (SELECT COALESCE(r->>'commercialStatus', CASE r->>'status' WHEN 'active' THEN 'active' WHEN 'listed' THEN 'none' WHEN 'pending_verification' THEN 'onboarding' ELSE 'suspended' END) AS commercial,
  COALESCE(r->>'operatingStatus', 'open') AS operating, COALESCE(r->>'listingOrigin', 'legacy') AS origin, r->>'mergedIntoGymId' AS merged,
  lower(COALESCE(r->>'name', '') || ' ' || COALESCE(r->>'location', '')) ~ '(^|[^a-z])(test|testing|tester|demo|dummy|sample|example|fake|uat|qa)([^a-z]|$)' AS testword, (r->>'createdAt')::timestamp AS at FROM g),
u AS (SELECT "userType" AS kind, "accountStatus" AS status, "createdAt" AS at,
  lower(COALESCE("displayName", '') || ' ' || COALESCE(email, '')) ~ '(^|[^a-z])(test|testing|tester|demo|dummy|sample|example|fake|uat|qa)([^a-z]|$)' AS testword FROM "User"),
p AS (SELECT status, COALESCE(provider, 'none') AS provider, "requestedAt" AS at FROM "PaymentRequest"),
c AS (SELECT status, "timestamp" AS at, "memberId", "gymId" FROM (SELECT to_jsonb(k)->>'status' AS status, k."timestamp", k."memberId", k."gymId" FROM "Checkin" k) z),
lines(part, ord, label, n) AS (
  SELECT 1, 0, 'Gym zote', count(*) FROM gyms
  UNION ALL SELECT 1, 1, 'Zinazoweza kufunguliwa Rewards sasa', count(*) FROM gyms WHERE commercial = 'active' AND operating = 'open' AND merged IS NULL AND origin <> 'directory'
  UNION ALL SELECT 1, 2, 'Zilizotoka kwenye directory na kuwa partner (owner lazima awe verified)', count(*) FROM gyms WHERE commercial = 'active' AND operating = 'open' AND merged IS NULL AND origin = 'directory'
  UNION ALL SELECT 1, 3, 'Bado hazijaidhinishwa (onboarding)', count(*) FROM gyms WHERE commercial = 'onboarding'
  UNION ALL SELECT 1, 4, 'Zilizosimamishwa au zilizofungwa', count(*) FROM gyms WHERE commercial = 'suspended' OR (commercial = 'active' AND operating <> 'open')
  UNION ALL SELECT 1, 5, 'Za directory tu, si partner', count(*) FROM gyms WHERE commercial = 'none'
  UNION ALL SELECT 1, 6, 'Zenye neno la test au demo kwenye jina au mahali', count(*) FROM gyms WHERE testword
  UNION ALL SELECT 2, 0, 'Akaunti zote', count(*) FROM u
  UNION ALL SELECT 2, 1, 'Aina: ' || COALESCE(kind, 'haijulikani'), count(*) FROM u GROUP BY kind
  UNION ALL SELECT 2, 2, 'Members wenye neno la test au demo kwenye jina au email', count(*) FROM u WHERE testword AND kind = 'member'
  UNION ALL SELECT 2, 3, 'Members wapya, mwezi ' || to_char(at, 'YYYY-MM'), count(*) FROM u WHERE kind = 'member' AND at >= date_trunc('month', now()) - interval '5 months' GROUP BY to_char(at, 'YYYY-MM')
  UNION ALL SELECT 2, 4, 'Members wapya, siku 7 zilizopita', count(*) FROM u WHERE kind = 'member' AND at >= now() - interval '7 days'
  UNION ALL SELECT 3, 0, 'Maombi yote ya malipo', count(*) FROM p
  UNION ALL SELECT 3, 1, 'Yaliyokamilika kupitia ' || provider, count(*) FROM p WHERE status = 'approved' GROUP BY provider
  UNION ALL SELECT 3, 2, 'Status: ' || COALESCE(status, 'haijulikani'), count(*) FROM p GROUP BY status
  UNION ALL SELECT 3, 3, 'Yaliyokamilika, siku 30 zilizopita', count(*) FROM p WHERE status = 'approved' AND at >= now() - interval '30 days'
  UNION ALL SELECT 4, 0, 'Check-in zote', count(*) FROM c
  UNION ALL SELECT 4, 1, 'Check-in, siku 30 zilizopita', count(*) FROM c WHERE at >= now() - interval '30 days'
  UNION ALL SELECT 4, 2, 'Watu tofauti waliofanya check-in', count(DISTINCT "memberId") FROM c
  UNION ALL SELECT 4, 3, 'Gym tofauti zilizotumika', count(DISTINCT "gymId") FROM c
  UNION ALL SELECT 4, 4, 'Plan zinazotumika sasa', count(*) FROM "Subscription" WHERE status = 'active' AND ("expiresAt" IS NULL OR "expiresAt" > now())
  UNION ALL SELECT 4, 5, 'Trainer bookings zote', count(*) FROM "TrainerBooking"
  UNION ALL SELECT 4, 6, 'Oda zote za shop', count(*) FROM "ShopOrder"
)
SELECT E'\n' || CASE part WHEN 1 THEN 'GYM' WHEN 2 THEN 'WATU' WHEN 3 THEN 'MALIPO' ELSE 'MATUMIZI' END || E'\n' ||
  string_agg('  ' || rpad(label, 74, '.') || ' ' || n, E'\n' ORDER BY ord, label)
FROM lines GROUP BY part ORDER BY part
END_SQL

find_psql() {
  local p
  for p in "$(command -v psql 2>/dev/null)" /opt/homebrew/opt/libpq/bin/psql /usr/local/opt/libpq/bin/psql /opt/homebrew/bin/psql /usr/local/bin/psql \
    /Applications/Postgres.app/Contents/Versions/latest/bin/psql /Library/PostgreSQL/*/bin/psql; do
    [ -n "$p" ] && [ -x "$p" ] && { echo "$p"; return 0; }
  done
  return 1
}
find_node_folder() {
  local d
  command -v node >/dev/null 2>&1 || return 1
  for d in "${FITFLEX_BACKEND:-}" "$HOME"/FitFlex/fitflex-functions "$HOME"/FitFlex/.wt-fn-* "$HOME"/FitFlex/*functions*; do
    [ -n "$d" ] && [ -f "$d/node_modules/pg/package.json" ] && { echo "$d"; return 0; }
  done
  return 1
}

ENGINE=${COUNT_ENGINE:-}
PSQL=''; FOLDER=''
if [ "$ENGINE" != node ] && PSQL=$(find_psql); then ENGINE=psql
elif [ "$ENGINE" != psql ] && FOLDER=$(find_node_folder); then ENGINE=node
else
  echo "Sijapata psql wala folder ya FitFlex backend kwenye kompyuta hii. Hakuna kilichofanyika."
  exit 1
fi

printf 'Paste database address (haitaonekana), kisha bonyeza Enter: '
read -rs URL; echo
case "$URL" in
  postgres://*|postgresql://*) ;;
  *) echo "Hiyo haifanani na address ya Postgres. Hakuna kilichofanyika."; exit 1 ;;
esac

# The address goes to the program through its environment, never on its command line, where other programs could read it.
export PGOPTIONS='-c default_transaction_read_only=on' PGCONNECT_TIMEOUT=20
decode() { local x=${1//\\/\\\\}; printf '%b' "${x//%/\\x}"; }
if [ "$ENGINE" = psql ]; then
  # postgres://user:password@host:port/database?sslmode=... → the parts psql reads from its environment.
  REST=${URL#*://}; QUERY=''
  case "$REST" in *\?*) QUERY=${REST#*\?}; REST=${REST%%\?*} ;; esac
  LOGIN=''; case "$REST" in *@*) LOGIN=${REST%@*}; REST=${REST##*@} ;; esac
  DB=''; case "$REST" in */*) DB=${REST#*/}; REST=${REST%%/*} ;; esac
  PORT=5432; HOST=$REST; case "$REST" in *:*) PORT=${REST##*:}; HOST=${REST%:*} ;; esac
  PASS=''; case "$LOGIN" in *:*) PASS=${LOGIN#*:}; LOGIN=${LOGIN%%:*} ;; esac
  SSL=''; case "&$QUERY" in *\&sslmode=*) SSL=${QUERY##*sslmode=}; SSL=${SSL%%&*} ;; esac
  OUT=$(
    export PGHOST="$HOST" PGPORT="$PORT" PGUSER="$(decode "$LOGIN")" PGPASSWORD="$(decode "$PASS")" PGDATABASE="$(decode "$DB")"
    [ -n "$SSL" ] && export PGSSLMODE="$SSL"
    printf 'BEGIN TRANSACTION READ ONLY;\n%s;\nROLLBACK;\n' "$SQL" | "$PSQL" -X -q -t -A -v ON_ERROR_STOP=1 2>/dev/null)
  OK=$?
else
  OUT=$(cd "$FOLDER" && COUNT_URL="$URL" COUNT_SQL="$SQL" node --input-type=module -e '
    const { default: pg } = await import("pg");
    const c = new pg.Client({ connectionString: process.env.COUNT_URL, connectionTimeoutMillis: 20000 });
    try {
      await c.connect();
      await c.query("BEGIN TRANSACTION READ ONLY");
      const { rows } = await c.query(process.env.COUNT_SQL);
      await c.query("ROLLBACK");
      for (const r of rows) console.log(Object.values(r)[0]);
    } catch { process.exitCode = 1; } finally { await c.end().catch(() => {}); }' 2>/dev/null)
  OK=$?
fi
unset URL REST LOGIN PASS
if [ "$OK" != 0 ] || [ -z "$OUT" ]; then
  # The error text is not printed: it could contain the address.
  echo "Haikukamilika. Angalia address, na kama kompyuta hii inaweza kufikia database. Hakuna kilichobadilika."
  exit 1
fi
echo "Hesabu ya FitFlex, $(date '+%Y-%m-%d %H:%M'). Kusoma tu, hakuna kilichobadilika."
echo "$OUT"
