// Shared wrapper for the POS-facing SMS admin routes (company sync key, same as the other /admin routes).
import { NextRequest, NextResponse } from 'next/server'
import { resolveAdminCompany } from '../app/adminLib'
import { handleError, readJson } from '../app/http'
import type { AppCompany } from '../app/context'

export type AdminCtx = { company: AppCompany; req: NextRequest; params: Record<string, string>; body: () => Promise<Record<string, unknown>> }
export function adminRoute(fn: (c: AdminCtx) => Promise<unknown | NextResponse>) {
  return async (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => {
    try {
      const company = await resolveAdminCompany(req)
      const out = await fn({ company, req, params: (ctx?.params ? await ctx.params : {}), body: () => readJson(req) })
      return out instanceof NextResponse ? out : NextResponse.json(out ?? { ok: true }, { headers: { 'Cache-Control': 'no-store' } })
    } catch (err) {
      return handleError(err)
    }
  }
}
