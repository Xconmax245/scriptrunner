# ScriptRunner Environment Variables Reference

This document outlines the environment variables used by the ScriptRunner SaaS Dashboard, API Gateway, and Agent.

---

## 1. Supabase & Database Configuration

| Variable | Required | Description | Default |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Public URL of the Supabase project | `https://<project-ref>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes | Public anon key for browser-side authentication | — |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Privileged server-side key for API routes and Super Admin queries. **Never expose to the client.** | — |

---

## 2. Multi-Tenancy & Authorization

| Variable | Required | Description | Default |
|---|---|---|---|
| `ALLOW_DEV_AUTH_BYPASS` | No | Allows mock authentication in local dev environments; ignored when `NODE_ENV=production`. **Must be false in production.** | `false` |
| `DEV_AUTH_USER_ID` | No | Dev-only identity used when `ALLOW_DEV_AUTH_BYPASS=true`. Must correspond to a seeded user with a real `organization_members` row; there is no hardcoded fallback. | — |
| `ALLOW_DEV_ENROLLMENT_BYPASS` | No | Dev-only enrollment fallback; ignored when `NODE_ENV=production`. Requires `DEV_ORGANIZATION_ID`. Enrollment otherwise fails closed. | `false` |
| `DEV_ORGANIZATION_ID` | No | Organization used by the dev enrollment bypass. | — |
| `DEVICE_JWT_SECRET` | Yes | Shared secret for signing device JWTs issued to enrolled agents | (Dev fallback secret) |

> `NEXT_PUBLIC_DEFAULT_ORG_ID` is no longer supported. Organization context is always derived from verified membership (for users) or the device record (for API routes).

---

## 3. Storage & Packages

| Variable | Required | Description | Default |
|---|---|---|---|
| `PACKAGE_BUCKET` | No | Name of the private Supabase Storage bucket for software packages | `packages` |

---

## 4. Agent Endpoint Configuration

| Variable | Description |
|---|---|
| `SupabaseUrl` | URL of the dashboard or edge gateway endpoint |
| `SupabaseAnonKey` | Anon key used for initial device enrollment RPC |
| `EnrollmentKey` | Opaque enrollment key generated in the dashboard |
| `RequirePackageSignature` | When true, only packages with valid Authenticode signatures are executed |
