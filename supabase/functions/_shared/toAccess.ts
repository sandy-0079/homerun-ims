// TO access (2026-12-15). IMS sign-up became self-serve for every @home-run.co address, and the TO tool shares
// the same Supabase users — so "signed in" no longer means "may raise Zoho TOs". create-to now also requires
// app_metadata.to_access === true. app_metadata is writable only with the service key (users cannot set it on
// themselves). Grant: Supabase admin API, PUT /auth/v1/admin/users/{id} {"app_metadata":{"to_access":true}}.
// Design: docs/superpowers/specs/2026-12-15-ims-staff-signin-design.md.
export function hasToAccess(user: { app_metadata?: Record<string, unknown> } | null | undefined): boolean {
  return user?.app_metadata?.to_access === true
}

export const NO_TO_ACCESS_MESSAGE =
  "This account doesn't have TO access. Ask the IMS owner to grant it."
