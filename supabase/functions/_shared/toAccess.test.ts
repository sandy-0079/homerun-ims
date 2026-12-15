import { describe, it, expect } from 'vitest'
import { hasToAccess } from './toAccess.ts'

describe('hasToAccess — create-to allowlist', () => {
  it('flagged user has TO access', () => {
    expect(hasToAccess({ app_metadata: { provider: 'email', to_access: true } })).toBe(true)
  })
  it('self-signed-up user (no flag) is refused', () => {
    expect(hasToAccess({ app_metadata: { provider: 'email', providers: ['email'] } })).toBe(false)
    expect(hasToAccess({})).toBe(false)
    expect(hasToAccess(null)).toBe(false)
    expect(hasToAccess(undefined)).toBe(false)
  })
  it('only boolean true counts — not a truthy string or number', () => {
    expect(hasToAccess({ app_metadata: { to_access: 'true' } })).toBe(false)
    expect(hasToAccess({ app_metadata: { to_access: 1 } })).toBe(false)
  })
})
