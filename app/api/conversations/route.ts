import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { rateLimit, clientKey } from '@/lib/rateLimit'

export async function POST(req: Request) {
  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return NextResponse.json({ error: 'You must be logged in' }, { status: 401 })

    const supabaseAuth = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { global: { headers: { Authorization: authHeader } } }
    )

    const { data: { user }, error: userError } = await supabaseAuth.auth.getUser()
    if (userError || !user) return NextResponse.json({ error: 'You must be logged in' }, { status: 401 })

    const rl = rateLimit(`conv:${clientKey(req, user.id)}`, 30, 60_000)
    if (!rl.ok) return NextResponse.json({ error: 'Too many attempts. Try again shortly.' }, { status: 429 })

    const body = await req.json().catch(() => ({}))
    const cleanUsername = String(body?.username || '').trim().toLowerCase()
    if (!cleanUsername) return NextResponse.json({ error: 'Username required' }, { status: 400 })

    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
    if (!serviceKey) return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 })
    const service = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, serviceKey)

    const { data: target } = await service
      .from('profiles')
      .select('id, username, avatar_icon, bio, public_key, is_offline, username_claimed_at, status')
      .ilike('username', cleanUsername)
      .maybeSingle()

    if (!target || !target.id) return NextResponse.json({ error: 'User not found' }, { status: 404 })
    if (target.id === user.id) return NextResponse.json({ error: 'You cannot chat with yourself' }, { status: 400 })
    if (target.status === 'banned' || target.status === 'suspended') {
      return NextResponse.json({ error: 'User not available' }, { status: 404 })
    }
    const claimedAt = target.username_claimed_at ? new Date(target.username_claimed_at).getTime() : 0
    if (!claimedAt || Date.now() - claimedAt >= 24 * 3600 * 1000) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }
    if (target.is_offline) return NextResponse.json({ error: 'User is offline' }, { status: 404 })

    const { data: blocks } = await service
      .from('blocks')
      .select('id')
      .or(`and(blocker_id.eq.${user.id},blocked_id.eq.${target.id}),and(blocker_id.eq.${target.id},blocked_id.eq.${user.id})`)
      .limit(1)
    if (blocks && blocks.length > 0) return NextResponse.json({ error: 'User not available' }, { status: 404 })

    const sorted = [user.id, target.id].sort()
    const a = sorted[0]
    const b = sorted[1]
    const now = new Date()
    const nowIso = now.toISOString()
    const expiresIso = new Date(now.getTime() + 24 * 3600 * 1000).toISOString()

    const { data: existing } = await service
      .from('direct_conversations')
      .select('id, expires_at')
      .eq('participant_a', a)
      .eq('participant_b', b)
      .maybeSingle()

    let conversationId: string | null = null

    if (existing?.id && existing.expires_at && new Date(existing.expires_at).getTime() > Date.now()) {
      conversationId = existing.id
    } else {
      if (existing?.id) {
        const oldId = String(existing.id)
        await service.from('messages').delete().eq('conversation_id', oldId)
        await service.from('conversation_settings').delete().eq('conversation_id', oldId)
        await service.from('direct_conversations').delete().eq('id', existing.id)
      }
      const { data: inserted, error: insErr } = await service
        .from('direct_conversations')
        .insert({ participant_a: a, participant_b: b, created_at: nowIso, expires_at: expiresIso })
        .select('id')
        .maybeSingle()
      if (insErr || !inserted?.id) {
        return NextResponse.json({ error: insErr?.message || 'Could not create conversation' }, { status: 500 })
      }
      conversationId = inserted.id
    }

    return NextResponse.json({
      conversation_id: conversationId,
      target: {
        id: target.id,
        username: target.username,
        avatar_icon: target.avatar_icon,
        bio: target.bio,
        public_key: target.public_key,
        is_offline: target.is_offline,
      },
    })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Something went wrong' }, { status: 500 })
  }
}