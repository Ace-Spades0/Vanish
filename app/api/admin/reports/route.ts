import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const secret = process.env.ADMIN_SECRET
  const provided = req.headers.get('x-admin-secret')
  if (!secret || provided !== secret) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !serviceKey) {
    return NextResponse.json({ error: 'Missing Supabase env' }, { status: 500 })
  }
  const service = createClient(url, serviceKey)

  const { data: reports } = await service
    .from('reports')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(50)

  const { data: logs } = await service
    .from('safety_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(50)

  const ids: string[] = []
  ;(reports || []).forEach((r: any) => {
    if (r.reporter_id) ids.push(r.reporter_id)
    if (r.reported_id) ids.push(r.reported_id)
  })
  const unique = Array.from(new Set(ids.filter(Boolean)))
  const names: Record<string, string> = {}
  if (unique.length) {
    const { data: profs } = await service.from('profiles').select('id, username').in('id', unique)
    ;(profs || []).forEach((p: any) => {
      names[p.id] = p.username || 'No username'
    })
  }

  return NextResponse.json({ reports: reports || [], logs: logs || [], names })
}