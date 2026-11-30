-- Migration: 013_restore_revoked_device.sql
-- Description: An administrator can restore a revoked device.
--
-- Revocation was a one-way door: device_set_lifecycle_state() only allowed
-- 'resume' from 'suspended', and the dashboard offered no restore action for a
-- revoked row. A machine revoked by mistake then had no way back into the
-- fleet, and reinstalling the agent did not help because the installer reuses
-- the stored device identity, so enrollment returned 'device_revoked' forever.
--
-- Restoring sets the device back to 'enrolled' and clears revoked_at. Revoke
-- rotates api_key_hash, so the agent cannot authenticate with its old
-- credential: it re-enrolls with the organization enrollment key, and
-- enroll_device_with_key() refreshes the credential because the row is no
-- longer revoked. Revocation therefore stays effective until an administrator
-- explicitly restores the device.

BEGIN;

CREATE OR REPLACE FUNCTION device_set_lifecycle_state(
    p_device_id UUID,
    p_org_id    UUID,
    p_actor     UUID,
    p_action    TEXT,
    p_reason    TEXT DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_device devices;
    v_status enrollment_status;
BEGIN
    SELECT * INTO v_device FROM devices
    WHERE id = p_device_id AND organization_id = p_org_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN 'not_found';
    END IF;

    IF p_actor IS NULL OR NOT terminal_actor_is_admin(p_org_id, p_actor) THEN
        RETURN 'forbidden';
    END IF;

    IF p_action = 'authorize' THEN
        IF v_device.enrollment_status NOT IN ('unauthorized', 'suspended', 'pending', 'revoked') THEN
            RETURN 'invalid_state';
        END IF;
        UPDATE devices SET
            enrollment_status = 'enrolled',
            authorized_at     = now(),
            authorized_by     = p_actor,
            suspended_at      = NULL,
            revoked_at        = NULL,
            status_reason     = NULL
        WHERE id = p_device_id;

    ELSIF p_action = 'suspend' THEN
        IF v_device.enrollment_status <> 'enrolled' THEN
            RETURN 'invalid_state';
        END IF;
        UPDATE devices SET
            enrollment_status = 'suspended',
            suspended_at      = now(),
            status_reason     = LEFT(COALESCE(p_reason, 'Suspended by administrator'), 500)
        WHERE id = p_device_id;

    ELSIF p_action = 'resume' THEN
        -- Restoring a revoked device is an explicit administrator action.
        IF v_device.enrollment_status NOT IN ('suspended', 'revoked') THEN
            RETURN 'invalid_state';
        END IF;
        UPDATE devices SET
            enrollment_status = 'enrolled',
            suspended_at      = NULL,
            revoked_at        = NULL,
            status_reason     = NULL
        WHERE id = p_device_id;

    ELSIF p_action = 'revoke' THEN
        IF v_device.enrollment_status = 'revoked' THEN
            RETURN 'invalid_state';
        END IF;
        UPDATE devices SET
            enrollment_status = 'revoked',
            revoked_at        = now(),
            status_reason     = LEFT(COALESCE(p_reason, 'Revoked by administrator'), 500),
            api_key_hash      = encode(digest(gen_random_uuid()::TEXT, 'sha256'), 'hex')
        WHERE id = p_device_id;

    ELSE
        RETURN 'invalid_action';
    END IF;

    SELECT enrollment_status INTO v_status FROM devices WHERE id = p_device_id;

    IF v_status IN ('suspended', 'revoked') THEN
        -- Stop live terminal activity immediately.
        UPDATE terminal_sessions SET
            status = CASE WHEN v_status = 'revoked' THEN 'revoked'::terminal_session_state
                          ELSE 'closed'::terminal_session_state END,
            closed_at = now(),
            close_reason = CASE WHEN v_status = 'revoked'
                                THEN 'Device access revoked'
                                ELSE 'Device suspended' END
        WHERE device_id = p_device_id
          AND status IN ('pending', 'active');

        UPDATE jobs SET
            state = 'cancelled',
            completed_at = now(),
            error_summary = CASE WHEN v_status = 'revoked'
                                 THEN 'Device access revoked'
                                 ELSE 'Device suspended' END,
            updated_at = now()
        WHERE device_id = p_device_id
          AND state IN ('queued', 'waiting_for_device', 'claimed');
    END IF;

    INSERT INTO audit_events (organization_id, actor_type, actor_id, action,
                              target_type, target_id, metadata)
    VALUES (p_org_id, 'user', p_actor,
            CASE p_action
                WHEN 'authorize' THEN 'device.authorized'
                WHEN 'suspend'   THEN 'device.suspended'
                WHEN 'resume'    THEN 'device.resumed'
                WHEN 'revoke'    THEN 'device.revoked'
            END,
            'device', p_device_id,
            jsonb_build_object('previous_status', v_device.enrollment_status::TEXT,
                               'new_status', v_status::TEXT,
                               'reason', p_reason));

    RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION device_set_lifecycle_state(UUID, UUID, UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION device_set_lifecycle_state(UUID, UUID, UUID, TEXT, TEXT) TO service_role;

COMMIT;
