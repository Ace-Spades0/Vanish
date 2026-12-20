import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { rateLimit, clientKey } from '@/lib/rateLimit'

const CODE_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'
const CODE_LEN = 10

function makeCode(len = CODE_LEN): string {
  const out: string[] = []
  const max = 256 - (256 % CODE_CHARS.length) // 252, avoids modulo bias
  while (out.length < len) {
    const b = crypto.getRandomValues(new Uint8Array(1))[0]
    if (b < max) out.push(CODE_CHARS[b % CODE_CHARS.length])
  }
  return out.join('')
}

export async function POST(req: Request) {
  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) {
      return NextResponse.json({ error: 'You must be logged in' }, { status: 401 })
    }

    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { global: { headers: { Authorization: authHeader } } }
    )

    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser()

    if (userError || !user) {
      return NextResponse.json({ error: 'You must be logged in' }, { status: 401 })
    }

    const rl = rateLimit(`invite:${clientKey(req, user.id)}`, 10, 60_000)
    if (!rl.ok) {
      return NextResponse.json(
        { error: 'Too many attempts. Try again in a minute.' },
        { status: 429 }
      )
    }

    const expires_at = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()

    let lastError: any = null
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = makeCode()
      const { data, error } = await supabase
        .from('invites')
        .insert({
          code,
          creator_id: user.id,
          expires_at,
        })
        .select('code')
        .maybeSingle()

      if (!error) {
        const finalCode = data?.code || code
        return NextResponse.json({
          success: true,
          code: finalCode,
          url: `/i/${finalCode}`,
        })
      }

      lastError = error
      // 23505 = unique_violation: retry with a fresh code
      if ((error as any).code !== '23505') break
    }

    console.error('[create-invite] failed:', lastError)
    return NextResponse.json({ error: 'Could not create invite' }, { status: 500 })
  } catch (err: any) {
    console.error('[create-invite] unexpected:', err)
    return NextResponse.json({ error: 'Something went wrong' }, { status: 500 })
  }
}