-- Migration: 014_fix_enrollment_ambiguity.sql
-- Description: enroll_device_with_key() always failed for a valid key with
--              'column reference "organization_id" is ambiguous' (SQLSTATE 42702).
--
-- The function declares OUT columns named organization_id and
-- enrollment_status (RETURNS TABLE ...). Inside a PL/pgSQL function those names
-- are variables, so the device-limit count in the new-device path
--
--     SELECT COUNT(*)::INT INTO v_device_count
--     FROM devices
--     WHERE organization_id = v_key.organization_id
--       AND enrollment_status IN ('enrolled', 'unauthorized');
--
-- was ambiguous and raised at execution time. The enroll-device route turns
-- that into HTTP 500 "Enrollment failed", so no agent could ever enroll: the
-- installer reported success, the device retried forever, and nothing appeared
-- in the dashboard. The invalid-key path returns before this statement, which
-- is why a bad key produced a clean 'invalid_key' response and a real key did
-- not.
--
-- The statement is now qualified with a table alias. Nothing else changes.

BEGIN;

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
    SELECT o.status INTO v_org_status
    FROM organizations o
    WHERE o.id = v_key.organization_id;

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
        -- Count currently active/pending devices (billable states). Both columns
        -- must be qualified: organization_id and enrollment_status are also OUT
        -- column names of this function, so unqualified references are ambiguous.
        SELECT COUNT(*)::INT INTO v_device_count
        FROM devices d
        WHERE d.organization_id = v_key.organization_id
          AND d.enrollment_status IN ('enrolled', 'unauthorized');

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

COMMIT;
