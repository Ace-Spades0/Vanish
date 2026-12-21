import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

export async function POST(req: Request) {
  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return NextResponse.json({ error: 'Not logged in' }, { status: 401 })

    const supabaseAuth = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { global: { headers: { Authorization: authHeader } } }
    )
    const { data: { user } } = await supabaseAuth.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Not logged in' }, { status: 401 })

    const service = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )

    const { data: profile } = await service
      .from('profiles')
      .select('status, suspended_until')
      .eq('id', user.id)
      .maybeSingle()

    if (
      profile?.status === 'suspended' &&
      profile?.suspended_until &&
      new Date(profile.suspended_until).getTime() <= Date.now()
    ) {
      await service
        .from('profiles')
        .update({ status: 'active', suspended_until: null })
        .eq('id', user.id)
      return NextResponse.json({ success: true, restored: true })
    }

    return NextResponse.json({ success: true, restored: false })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Error' }, { status: 500 })
  }
}