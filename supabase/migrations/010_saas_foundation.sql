-- Migration: 010_saas_foundation.sql
-- Description: Subscription plans, subscriptions, Super Admin table,
--              device-limit enforcement inside enroll_device_with_key(),
--              and enrollment key max_enrollments enforcement.
--
-- Design rules:
--  * super_admins: NO RLS policy for authenticated role. The table is
--    invisible to all customer-facing queries. Only the service-role key
--    (used exclusively in server-side API handlers) can read or write it.
--    Customers cannot grant themselves or others Super Admin access.
--  * Device limits are enforced TRANSACTIONALLY inside enroll_device_with_key()
--    using SELECT ... FOR UPDATE on the subscription row so that two simultaneous
--    enrollment requests for the same org cannot both take the final slot.
--  * max_enrollments on enrollment keys is similarly enforced with FOR UPDATE.

-- ============================================================
-- SUPER ADMINS
-- ============================================================
CREATE TABLE IF NOT EXISTS super_admins (
    user_id    UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    granted_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    note       TEXT CHECK (char_length(note) <= 500)
);

-- RLS enabled, but NO SELECT/INSERT/UPDATE/DELETE policy for the authenticated
-- role. The authenticated role therefore sees zero rows and cannot modify the
-- table at all. The service_role bypasses RLS and is used only server-side.
ALTER TABLE super_admins ENABLE ROW LEVEL SECURITY;

-- Explicitly revoke all from authenticated and anon to be unambiguous.
REVOKE ALL ON super_admins FROM authenticated, anon;
GRANT ALL ON super_admins TO service_role;

-- ============================================================
-- SUBSCRIPTION PLANS
-- ============================================================
CREATE TABLE IF NOT EXISTS subscription_plans (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name          TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    slug          TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9\-]{2,40}$'),
    max_devices   INT NOT NULL CHECK (max_devices >= 1),
    price_monthly NUMERIC(10,2),
    features      JSONB NOT NULL DEFAULT '{}' CHECK (pg_column_size(features) <= 4096),
    is_active     BOOLEAN NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_subscription_plans_updated_at
    BEFORE UPDATE ON subscription_plans
    FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Seed standard plans.
INSERT INTO subscription_plans (name, slug, max_devices, price_monthly, features) VALUES
    ('Starter',      'starter',    10,   29.00,  '{"rmm": true, "terminal": true, "deployments": false}'),
    ('Professional', 'pro',        50,   99.00,  '{"rmm": true, "terminal": true, "deployments": true}'),
    ('Business',     'business',   250,  299.00, '{"rmm": true, "terminal": true, "deployments": true, "groups": true}'),
    ('Enterprise',   'enterprise', 10000, NULL,  '{"rmm": true, "terminal": true, "deployments": true, "groups": true, "custom_branding": true}')
ON CONFLICT (slug) DO NOTHING;

-- ============================================================
-- SUBSCRIPTIONS
-- ============================================================
CREATE TABLE IF NOT EXISTS subscriptions (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id       UUID NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
    plan_id               UUID NOT NULL REFERENCES subscription_plans(id),
    status                TEXT NOT NULL DEFAULT 'trialing'
                              CHECK (status IN ('trialing','active','past_due','cancelled','suspended')),
    -- Explicit device limit; may differ from the plan default for custom deals.
    device_limit          INT NOT NULL CHECK (device_limit >= 0),
    billing_provider      TEXT CHECK (char_length(billing_provider) <= 60),
    billing_reference     TEXT CHECK (char_length(billing_reference) <= 200),
    current_period_start  TIMESTAMPTZ,
    current_period_end    TIMESTAMPTZ,
    trial_ends_at         TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_subscription_period CHECK (
        current_period_start IS NULL
        OR current_period_end IS NULL
        OR current_period_end > current_period_start
    )
);

CREATE INDEX idx_subscriptions_org ON subscriptions (organization_id);
CREATE INDEX idx_subscriptions_status ON subscriptions (status);

CREATE TRIGGER trg_subscriptions_updated_at
    BEFORE UPDATE ON subscriptions
    FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- RLS: org members (auditor+) can read their own subscription.
-- Only service_role can insert or update (via platform admin API).
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;

CREATE POLICY subscriptions_select ON subscriptions
    FOR SELECT TO authenticated
    USING (
        NOT auth_is_device()
        AND auth_has_role(organization_id, 'auditor')
    );

-- No INSERT/UPDATE policy for authenticated role.
-- All subscription mutations go through service_role API handlers.

-- RLS on plans: all authenticated users can read active plans.
ALTER TABLE subscription_plans ENABLE ROW LEVEL SECURITY;

CREATE POLICY plans_select ON subscription_plans
    FOR SELECT TO authenticated
    USING (is_active = TRUE);

-- ============================================================
-- ORGANIZATION STATUS COLUMN
-- ============================================================
-- Tracks whether an org is active, suspended, etc. for Super Admin management.
ALTER TABLE organizations
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'suspended', 'cancelled')),
    ADD COLUMN IF NOT EXISTS suspended_at   TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS suspended_by   UUID REFERENCES auth.users(id),
    ADD COLUMN IF NOT EXISTS suspension_reason TEXT CHECK (char_length(suspension_reason) <= 500);

-- ============================================================
-- ENROLLMENT KEY: MAX_ENROLLMENTS COLUMN
-- ============================================================
ALTER TABLE organization_enrollment_keys
    ADD COLUMN IF NOT EXISTS max_enrollments INT
        CHECK (max_enrollments IS NULL OR max_enrollments >= 1);

-- ============================================================
-- EXTEND enroll_device_with_key() WITH:
--   1. Subscription device-limit check (concurrency-safe via FOR UPDATE)
--   2. Enrollment key max_enrollments check (concurrency-safe via key FOR UPDATE)
--   3. Suspended organization check
-- ============================================================
CREATE OR REPLACE FUNCTION enroll_device_with_key(
    p_key_hash       TEXT,
    p_install_id     UUID,
    p_device_id      UUID,
    p_hostname       TEXT,
    p_os             TEXT,
    p_agent_version  TEXT,
    p_api_key_hash   TEXT,
    p_api_key_prefix TEXT
)
RETURNS TABLE (
    result            TEXT,
    device_id         UUID,
    organization_id   UUID,
    enrollment_status TEXT
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_key         organization_enrollment_keys;
    v_device      devices;
    v_auto        BOOLEAN;
    v_status      enrollment_status;
    v_name        TEXT;
    v_device_count INT;
    v_device_limit INT;
    v_org_status  TEXT;
BEGIN
    -- Lock the enrollment key row to serialize concurrent enrollment attempts
    -- using the same key. This prevents race conditions on use_count and
    -- max_enrollments checks.
    SELECT * INTO v_key
    FROM organization_enrollment_keys
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT 'invalid_key'::TEXT, NULL::UUID, NULL::UUID, NULL::TEXT;
        RETURN;
    END IF;

    IF v_key.revoked_at IS NOT NULL THEN
        RETURN QUERY SELECT 'key_revoked'::TEXT, NULL::UUID, NULL::UUID, NULL::TEXT;
        RETURN;
    END IF;

    IF v_key.expires_at IS NOT NULL AND v_key.expires_at <= now() THEN
        RETURN QUERY SELECT 'key_expired'::TEXT, NULL::UUID, NULL::UUID, NULL::TEXT;
        RETURN;
    END IF;

    -- Check max_enrollments limit on this specific key
    IF v_key.max_enrollments IS NOT NULL AND v_key.use_count >= v_key.max_enrollments THEN
        RETURN QUERY SELECT 'key_enrollment_limit_reached'::TEXT, NULL::UUID, NULL::UUID, NULL::TEXT;
        RETURN;
    END IF;

    -- Check if the organization is active
    SELECT status INTO v_org_status
    FROM organizations
    WHERE id = v_key.organization_id;

    IF v_org_status IS DISTINCT FROM 'active' THEN
        RETURN QUERY SELECT 'organization_suspended'::TEXT, NULL::UUID, v_key.organization_id, NULL::TEXT;
        RETURN;
    END IF;

    -- Check idempotency: if this install_id already has a device, refresh it.
    -- This path does NOT count against the device limit (device already exists).
    SELECT * INTO v_device
    FROM devices d
    WHERE d.organization_id = v_key.organization_id
      AND d.install_id = p_install_id
    FOR UPDATE;

    IF FOUND THEN
        IF v_device.enrollment_status = 'revoked' THEN
            RETURN QUERY SELECT 'device_revoked'::TEXT, v_device.id, v_device.organization_id,
                                v_device.enrollment_status::TEXT;
            RETURN;
        END IF;

        -- Refresh credentials and telemetry; keep lifecycle state.
        UPDATE devices SET
            api_key_hash     = p_api_key_hash,
            api_key_prefix   = LEFT(p_api_key_prefix, 8),
            hostname         = LEFT(p_hostname, 253),
            operating_system = LEFT(p_os, 100),
            agent_version    = LEFT(p_agent_version, 40),
            last_seen_at     = now(),
            updated_at       = now()
        WHERE id = v_device.id;

        UPDATE organization_enrollment_keys
        SET last_used_at = now(), use_count = use_count + 1
        WHERE id = v_key.id;

        INSERT INTO audit_events (organization_id, actor_type, actor_id, action,
                                  target_type, target_id, metadata)
        VALUES (v_key.organization_id, 'device', v_device.id, 'device.enrollment_refreshed',
                'device', v_device.id,
                jsonb_build_object('install_id', p_install_id, 'key_prefix', v_key.key_prefix));

        RETURN QUERY SELECT 'ok'::TEXT, v_device.id, v_device.organization_id,
                            v_device.enrollment_status::TEXT;
        RETURN;
    END IF;

    -- NEW DEVICE PATH: check the subscription device limit transactionally.
    -- The FOR UPDATE on the subscription row serializes concurrent enrollments
    -- for this organization. Without this lock, two simultaneous enrollments
    -- could both read the same device count and both succeed past the limit.
    SELECT s.device_limit INTO v_device_limit
    FROM subscriptions s
    WHERE s.organization_id = v_key.organization_id
      AND s.status IN ('trialing', 'active', 'past_due')
    FOR UPDATE;  -- Serializes concurrent enrollment for this org

    IF FOUND THEN
        -- Count currently active/pending devices (billable states).
        SELECT COUNT(*)::INT INTO v_device_count
        FROM devices
        WHERE organization_id = v_key.organization_id
          AND enrollment_status IN ('enrolled', 'unauthorized');

        IF v_device_count >= v_device_limit THEN
            RETURN QUERY SELECT 'device_limit_reached'::TEXT, NULL::UUID, v_key.organization_id, NULL::TEXT;
            RETURN;
        END IF;
    END IF;
    -- If no subscription row exists, enrollment proceeds without a device limit.
    -- This covers development organizations seeded before billing was introduced.

    SELECT COALESCE(s.auto_authorize_devices, FALSE) INTO v_auto
    FROM organization_settings s
    WHERE s.organization_id = v_key.organization_id;

    v_name := LEFT(COALESCE(NULLIF(TRIM(p_hostname), ''), 'Windows device'), 120);
    v_status := CASE WHEN v_auto THEN 'enrolled'::enrollment_status
                     ELSE 'unauthorized'::enrollment_status END;

    INSERT INTO devices (
        id, organization_id, display_name, hostname, operating_system,
        agent_version, enrollment_status, api_key_hash, api_key_prefix,
        install_id, last_seen_at, enrolled_at, authorized_at, status_reason
    ) VALUES (
        p_device_id, v_key.organization_id, v_name, LEFT(p_hostname, 253),
        LEFT(p_os, 100), LEFT(p_agent_version, 40), v_status,
        p_api_key_hash, LEFT(p_api_key_prefix, 8), p_install_id, now(), now(),
        CASE WHEN v_auto THEN now() ELSE NULL END,
        CASE WHEN v_auto THEN NULL ELSE 'Awaiting administrator authorization' END
    )
    ON CONFLICT (id) DO NOTHING;

    IF NOT FOUND THEN
        RETURN QUERY SELECT 'device_exists'::TEXT, NULL::UUID, v_key.organization_id, NULL::TEXT;
        RETURN;
    END IF;

    UPDATE organization_enrollment_keys
    SET last_used_at = now(), use_count = use_count + 1
    WHERE id = v_key.id;

    INSERT INTO audit_events (organization_id, actor_type, actor_id, action,
                              target_type, target_id, metadata)
    VALUES (v_key.organization_id, 'device', p_device_id, 'device.enrolled',
            'device', p_device_id,
            jsonb_build_object(
                'install_id', p_install_id,
                'hostname', p_hostname,
                'operating_system', p_os,
                'auto_authorized', v_auto,
                'key_prefix', v_key.key_prefix
            ));

    RETURN QUERY SELECT 'ok'::TEXT, p_device_id, v_key.organization_id, v_status::TEXT;
END;
$$;

-- Re-grant after replacing the function (REPLACE drops and recreates).
REVOKE ALL ON FUNCTION enroll_device_with_key(TEXT, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION enroll_device_with_key(TEXT, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

-- ============================================================
-- SEED: Default subscription for existing dev organization
-- ============================================================
-- Gives the existing development org an unlimited-ish professional subscription
-- so enrolled devices continue working after this migration.
INSERT INTO subscriptions (organization_id, plan_id, status, device_limit, current_period_start, current_period_end)
SELECT
    o.id,
    p.id,
    'active',
    10000,  -- effectively unlimited for dev
    now(),
    now() + INTERVAL '10 years'
FROM organizations o
CROSS JOIN subscription_plans p
WHERE p.slug = 'enterprise'
ON CONFLICT (organization_id) DO NOTHING;

-- ============================================================
-- STORAGE: Ensure private 'packages' bucket exists
-- ============================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('packages', 'packages', false, 4294967296)
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 4294967296;
