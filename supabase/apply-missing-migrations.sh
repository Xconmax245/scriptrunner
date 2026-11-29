#!/usr/bin/env bash
# Apply the migrations this project needs when the database predates the RMM
# and SaaS schema (006 through 011).
#
# Usage:
#   SUPABASE_DB_URL='postgresql://postgres:PASSWORD@db.<project-ref>.supabase.co:5432/postgres' \
#     bash supabase/apply-missing-migrations.sh
#
# The connection string is available in Supabase Dashboard → Project Settings →
# Database → Connection string. The script stops at the first error.

set -euo pipefail

if [[ -z "${SUPABASE_DB_URL:-}" ]]; then
  echo "SUPABASE_DB_URL is not set." >&2
  echo "Get it from Supabase Dashboard -> Project Settings -> Database -> Connection string." >&2
  exit 1
fi

if ! command -v psql >/dev/null 2>&1; then
  echo "psql was not found. Install the PostgreSQL client, or paste each migration" >&2
  echo "file (006 through 011) into the Supabase SQL Editor in order." >&2
  exit 1
fi

cd "$(dirname "$0")/migrations"

for file in \
  006_device_lifecycle.sql \
  007_enrollment_policy.sql \
  008_terminal_sessions.sql \
  009_rmm_core.sql \
  010_saas_foundation.sql \
  011_fix_membership_rls_recursion.sql
do
  echo "Applying ${file}..."
  psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f "$file"
done

echo "All missing migrations applied."
