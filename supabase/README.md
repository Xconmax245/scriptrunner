# Supabase schema

Migrations are ordered and additive:

| File | Adds |
| --- | --- |
| `001_initial_schema.sql` | Organizations, members, devices, jobs |
| `002_jobs_schema.sql` | Job attempts/settings |
| `003_rls_policies.sql` | Row-level security |
| `004_atomic_rpcs.sql` | Atomic job RPCs |
| `005_seed_dev.sql` | Local development seed |
| `006_device_lifecycle.sql` | Device authorization/suspension fields |
| `007_enrollment_policy.sql` | Enrollment keys and policy |
| `008_terminal_sessions.sql` | Remote terminal sessions |
| `009_rmm_core.sql` | Inventory, telemetry, alerts, software packages and deployments |
| `010_saas_foundation.sql` | Subscriptions and Super Admin |
| `011_fix_membership_rls_recursion.sql` | Membership RLS recursion fix and settings insert policy |

A production database that only has 001–005 will fail software deployment with
`Could not find the table 'public.software_packages'`. Apply the missing
migrations **in order** from `supabase/migrations` using the Supabase SQL
Editor, or run:

```bash
SUPABASE_DB_URL='postgresql://postgres:PASSWORD@db.<project-ref>.supabase.co:5432/postgres' \
  bash supabase/apply-missing-migrations.sh
```

After applying, reload the dashboard. The Software Deployment page verifies the
schema before enabling the install button.
