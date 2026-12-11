// Internal stock tool ("OS") as the stock source for sync-stock (2026-12-11).
// OS is the source of truth for the DC and every Bangalore DS EXCEPT DS05 (stays on Zoho
// until its cycle count completes, ~end Dec 2026). HYDS01 stays on Zoho too.
// Pure + fetch-injected so vitest can run it (no Deno/remote imports).
//
// Written in the SAME shape as the Zoho path — stockData[sku][ds] =
// { stock_on_hand, available_for_sale, in_transit } — so IMS Stock Health, Sync Now, the TO
// tool and its pull work unchanged. Physical and accounting are the same OS figure.
//   stock_on_hand      ← cs                (owner decision 2026-12-11; negatives kept as-is)
//   available_for_sale ← cs − committed    (owner decision 2026-12-11)
//   in_transit         ← max(0, in_transit)
export const OS_BRANCHES: Set<string> = new Set(['DC', 'DS01', 'DS02', 'DS03', 'DS04', 'DS06', 'DS07', 'DS08'])
export const OS_AUTH = 'https://hr-auth-912584808524.asia-south1.run.app/api'
export const OS_IMS = 'https://api.home-run.co/ims/api/v1'
const PAGE = 500
// Fewer rows than this for a location = a truncated/failed read; refuse rather than write.
// Live counts 2026-12-11: 2,366–2,938 per location.
export const OS_MIN_ROWS = 1000

export const osLocationOf = (ds: string): string => (ds === 'DC' ? 'DC01' : ds)

type Fetch = (url: string, init?: any) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>

export async function osLogin(fetchFn: Fetch, user: string, pass: string): Promise<string> {
  const r = await fetchFn(`${OS_AUTH}/v1/oauth/token/member`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ domain: 'techhr.com', organization: 'techhr.com', mode: 'live', type: 'member', identifier: user, password: pass }),
  })
  if (!r.ok) throw new Error(`OS login HTTP ${r.status}`)
  const j = await r.json()
  const t = j?.data?.access_token ?? j?.access_token
  if (!t) throw new Error('OS login returned no token')
  return t
}

export function mapOsRow(d: any) {
  const cs = Number(d?.cs) || 0
  return {
    stock_on_hand: cs,
    available_for_sale: cs - (Number(d?.committed) || 0),
    in_transit: Math.max(0, Number(d?.in_transit) || 0),
  }
}

export async function fetchOsBranch(fetchFn: Fetch, token: string, ds: string): Promise<Record<string, any>> {
  const loc = osLocationOf(ds)
  const out: Record<string, any> = {}
  let rows = 0
  let cursor = ''
  for (let guard = 0; guard < 50; guard++) {
    const url = `${OS_IMS}/inv/dashboard/stock?location=${loc}&limit=${PAGE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
    const r = await fetchFn(url, { headers: { Authorization: `Bearer ${token}` } })
    if (!r.ok) throw new Error(`OS ${loc} HTTP ${r.status}`)
    const j = await r.json()
    for (const d of j?.data ?? []) {
      const sku = String(d?.sku ?? '').trim()
      if (!sku) continue
      out[sku] = mapOsRow(d)
      rows++
    }
    cursor = j?.meta?.next_cursor ?? ''
    if (!cursor) {
      if (rows < OS_MIN_ROWS) throw new Error(`OS ${loc}: only ${rows} rows (min ${OS_MIN_ROWS})`)
      return out
    }
  }
  throw new Error(`OS ${loc}: pagination did not end`)
}
