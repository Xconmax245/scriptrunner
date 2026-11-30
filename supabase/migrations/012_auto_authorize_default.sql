-- Migration: 012_auto_authorize_default.sql
-- Description: New devices are authorized automatically so they join the fleet
--              without a manual approval step.
--
-- A fresh install of the schema gets TRUE from the column default and from
-- /api/admin/organizations. Existing databases need this migration run once:
--   1. it changes the column default,
--   2. it creates a settings row for organizations that never had one, because
--      enroll_device_with_key() reads COALESCE(auto_authorize_devices, FALSE)
--      when the row is missing,
--   3. it turns the policy on for organizations that currently have it off.
--
-- Auto-authorization can still be switched off per organization in
-- Dashboard > Devices > Provisioning Setup.

BEGIN;

ALTER TABLE organization_settings
    ALTER COLUMN auto_authorize_devices SET DEFAULT TRUE;

-- Backfill: without a settings row the enrollment RPC falls back to FALSE.
INSERT INTO organization_settings (organization_id, auto_authorize_devices)
SELECT o.id, TRUE
FROM organizations o
WHERE NOT EXISTS (
    SELECT 1 FROM organization_settings s WHERE s.organization_id = o.id
);

-- Existing policies: devices enrolled from now on are authorized on arrival.
UPDATE organization_settings
SET auto_authorize_devices = TRUE,
    updated_at = now()
WHERE auto_authorize_devices = FALSE;

COMMIT;
