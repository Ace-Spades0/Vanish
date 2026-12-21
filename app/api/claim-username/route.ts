import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { rateLimit, clientKey } from '@/lib/rateLimit'

const TEMP_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'

function randomTempUsername(len = 6): string {
  const out: string[] = []
  const max = 256 - (256 % TEMP_CHARS.length)
  while (out.length < len) {
    const b = crypto.getRandomValues(new Uint8Array(1))[0]
    if (b < max) out.push(TEMP_CHARS[b % TEMP_CHARS.length])
  }
  return out.join('')
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}))
    const auto = body?.auto !== false // default auto
    const username = typeof body?.username === 'string' ? body.username : ''

    if (!auto) {
      if (!username) return NextResponse.json({ error: 'Username is required' }, { status: 400 })
      const clean = username.trim().toLowerCase()
      if (clean.length < 3) return NextResponse.json({ error: 'Username must be at least 3 characters' }, { status: 400 })
      if (clean.length > 20) return NextResponse.json({ error: 'Username must be 20 characters or less' }, { status: 400 })
      if (!/^[a-z0-9_]+$/.test(clean)) return NextResponse.json({ error: 'Username can only contain letters, numbers and underscores' }, { status: 400 })
    }

    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return NextResponse.json({ error: 'You must be logged in' }, { status: 401 })

    const supabaseAuth = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { global: { headers: { Authorization: authHeader } } }
    )

    const { data: { user }, error: userError } = await supabaseAuth.auth.getUser()
    if (userError || !user) return NextResponse.json({ error: 'You must be logged in' }, { status: 401 })

    const rl = rateLimit(`claim:${clientKey(req, user.id)}`, 10, 60_000)
    if (!rl.ok) return NextResponse.json({ error: 'Too many attempts. Try again in a minute.' }, { status: 429 })

    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
    if (!serviceKey) return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 })
    const service = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, serviceKey)

    const now = new Date()
    const nowIso = now.toISOString()
    const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString()

    const { data: myProfile } = await service
      .from('profiles')
      .select('id, username, username_claimed_at, status')
      .eq('id', user.id)
      .maybeSingle()

    const hasActive =
      myProfile?.username &&
      myProfile?.username_claimed_at &&
      new Date(myProfile.username_claimed_at).getTime() > now.getTime() - 24 * 60 * 60 * 1000

    if (auto) {
      if (hasActive && myProfile?.username) {
        return NextResponse.json({ success: true, username: myProfile.username, assigned: false })
      }

      for (let attempt = 0; attempt < 20; attempt++) {
        const code = randomTempUsername(6)

        const { data: used } = await service
          .from('used_usernames')
          .select('username')
          .eq('username', code.toLowerCase())
          .maybeSingle()
        if (used) continue

        const { data: activeConflict } = await service
          .from('profiles')
          .select('id')
          .ilike('username', code)
          .gt('username_claimed_at', dayAgo)
          .maybeSingle()
        if (activeConflict) continue

        const profilePayload = {
          id: user.id,
          username: code,
          username_claimed_at: nowIso,
          is_permanent_username: false,
          is_offline: false,
          status: 'active',
        }
        const { error: pErr } = myProfile
          ? await service.from('profiles').update(profilePayload).eq('id', user.id)
          : await service.from('profiles').insert(profilePayload)
        if (pErr) return NextResponse.json({ error: pErr.message }, { status: 500 })

        const { error: uErr } = await service.from('used_usernames').upsert(
          { username: code.toLowerCase(), user_id: user.id, claimed_at: nowIso },
          { onConflict: 'username' }
        )
        if (uErr) return NextResponse.json({ error: uErr.message }, { status: 500 })

        return NextResponse.json({ success: true, username: code, assigned: true })
      }
      return NextResponse.json({ error: 'Could not assign a free name. Try again.' }, { status: 409 })
    }

    // Manual claim: still temporary, never permanent
    const cleanUsername = username.trim().toLowerCase()

    if (hasActive) {
      return NextResponse.json({ error: 'You already have an active username' }, { status: 400 })
    }

    const { data: used } = await service
      .from('used_usernames')
      .select('username')
      .eq('username', cleanUsername)
      .maybeSingle()
    if (used) return NextResponse.json({ error: 'This username has already been used and cannot be reused' }, { status: 409 })

    const { data: taken } = await service
      .from('profiles')
      .select('id')
      .ilike('username', cleanUsername)
      .neq('id', user.id)
      .gt('username_claimed_at', dayAgo)
      .maybeSingle()
    if (taken) return NextResponse.json({ error: 'This username has already been used and cannot be reused' }, { status: 409 })

    const profilePayload = {
      id: user.id,
      username: cleanUsername,
      username_claimed_at: nowIso,
      is_permanent_username: false,
      is_offline: false,
      status: 'active',
    }
    const { error: pErr } = myProfile
      ? await service.from('profiles').update(profilePayload).eq('id', user.id)
      : await service.from('profiles').insert(profilePayload)
    if (pErr) return NextResponse.json({ error: pErr.message }, { status: 500 })

    const { error: burnErr } = await service.from('used_usernames').upsert(
      { username: cleanUsername, user_id: user.id, claimed_at: nowIso },
      { onConflict: 'username' }
    )
    if (burnErr) return NextResponse.json({ error: 'Username saved but registry failed: ' + burnErr.message }, { status: 500 })

    return NextResponse.json({ success: true, username: cleanUsername, assigned: true })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Something went wrong' }, { status: 500 })
  }
}