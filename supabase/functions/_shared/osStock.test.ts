import { describe, it, expect } from 'vitest'
import { OS_BRANCHES, osLocationOf, mapOsRow, fetchOsBranch, osLogin } from './osStock.ts'

const page = (data: any[], next: string | null) => ({ ok: true, status: 200, json: async () => ({ data, meta: { next_cursor: next } }) })
const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ sku: `S${from + i}`, cs: 1, committed: 0, in_transit: 0 }))

describe('OS stock source', () => {
  it('covers DC + every Bangalore DS except DS05, never HYDS01', () => {
    expect([...OS_BRANCHES].sort()).toEqual(['DC', 'DS01', 'DS02', 'DS03', 'DS04', 'DS06', 'DS07', 'DS08'])
    expect(OS_BRANCHES.has('DS05')).toBe(false)
    expect(OS_BRANCHES.has('HYDS01')).toBe(false)
  })
  it('maps DC to DC01', () => { expect(osLocationOf('DC')).toBe('DC01'); expect(osLocationOf('DS03')).toBe('DS03') })
  it('maps cs / committed / in_transit to the Zoho shape', () => {
    expect(mapOsRow({ cs: 25, committed: 3, in_transit: 4 })).toEqual({ stock_on_hand: 25, available_for_sale: 22, in_transit: 4 })
    expect(mapOsRow({ cs: -2, committed: 0, in_transit: -1 })).toEqual({ stock_on_hand: -2, available_for_sale: -2, in_transit: 0 })
  })
  it('paginates with the location filter and returns every SKU', async () => {
    const urls: string[] = []
    const f = async (url: string) => { urls.push(url); return urls.length === 1 ? page(many(600), 'S599') : page(many(600, 600), null) }
    const r = await fetchOsBranch(f as any, 't', 'DC')
    expect(Object.keys(r)).toHaveLength(1200)
    expect(urls[0]).toContain('location=DC01')
    expect(urls[1]).toContain('cursor=S599')
  })
  it('refuses a truncated location', async () => {
    await expect(fetchOsBranch((async () => page(many(10), null)) as any, 't', 'DS01')).rejects.toThrow(/only 10 rows/)
  })
  it('throws on HTTP error', async () => {
    await expect(fetchOsBranch((async () => ({ ok: false, status: 502, json: async () => ({}) })) as any, 't', 'DS01')).rejects.toThrow(/502/)
  })
  it('login extracts the token', async () => {
    const f = async () => ({ ok: true, status: 200, json: async () => ({ data: { access_token: 'tok' } }) })
    expect(await osLogin(f as any, 'u', 'p')).toBe('tok')
  })
})
