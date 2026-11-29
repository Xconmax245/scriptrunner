-- Migration: 011_fix_membership_rls_recursion.sql
-- Description: Fix "infinite recursion detected in policy for relation
--              organization_members" (Postgres 42P17).
--
-- Cause: members_select calls auth_has_role(), which reads
-- organization_members. If the function does not run with a role that bypasses
-- RLS, that read re-enters members_select and recurses forever. Every
-- membership and organization query then fails, so the dashboard cannot
-- resolve the signed-in user's organization.
--
-- Fix: recreate the helpers as SECURITY DEFINER functions owned by the
-- bypass-RLS postgres role, and make that ownership explicit. No policy is
-- weakened: users still only see memberships of organizations they belong to.

BEGIN;

CREATE OR REPLACE FUNCTION public.auth_org_role(org_id UUID)
RETURNS public.member_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
    SELECT role
    FROM public.organization_members
    WHERE organization_id = org_id
      AND user_id = (SELECT auth.uid())
    LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.auth_has_role(org_id UUID, min_role public.member_role)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
    SELECT COALESCE(
        CASE
            WHEN role IS NULL THEN FALSE
            ELSE
                (CASE role
                    WHEN 'owner'         THEN 4
                    WHEN 'administrator' THEN 3
                    WHEN 'operator'      THEN 2
                    WHEN 'auditor'       THEN 1
                    ELSE 0
                END) >=
                (CASE min_role
                    WHEN 'owner'         THEN 4
                    WHEN 'administrator' THEN 3
                    WHEN 'operator'      THEN 2
                    WHEN 'auditor'       THEN 1
                    ELSE 0
                END)
        END,
        FALSE
    )
    FROM public.organization_members
    WHERE organization_id = org_id
      AND user_id = (SELECT auth.uid())
    LIMIT 1;
$$;

-- The functions must run as a role that bypasses RLS; otherwise reading
-- organization_members re-enters its own policy.
ALTER FUNCTION public.auth_org_role(UUID) OWNER TO postgres;
ALTER FUNCTION public.auth_has_role(UUID, public.member_role) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.auth_org_role(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.auth_has_role(UUID, public.member_role) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.auth_org_role(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.auth_has_role(UUID, public.member_role) TO authenticated, service_role;

-- Recreate the policy so it is guaranteed to reference the fixed helpers.
DROP POLICY IF EXISTS members_select ON public.organization_members;
CREATE POLICY members_select ON public.organization_members
    FOR SELECT TO authenticated
    USING (
        user_id = (SELECT auth.uid())
        OR public.auth_has_role(organization_id, 'auditor')
    );

-- The dashboard governance form uses upsert(). PostgREST implements that as
-- INSERT ... ON CONFLICT DO UPDATE, which needs both INSERT and UPDATE
-- policies. Only owners may change organization settings.
DROP POLICY IF EXISTS settings_insert ON public.organization_settings;
CREATE POLICY settings_insert ON public.organization_settings
    FOR INSERT TO authenticated
    WITH CHECK (
        NOT public.auth_is_device()
        AND public.auth_has_role(organization_id, 'owner')
    );

COMMIT;
