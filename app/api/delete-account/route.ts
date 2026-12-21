import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

function pathFromUrl(url: string | null | undefined): string | null {
  if (!url) return null
  const marker = '/chat-photos/'
  const idx = url.indexOf(marker)
  if (idx === -1) return null
  return decodeURIComponent(url.slice(idx + marker.length).split('?')[0])
}

async function removePaths(service: any, paths: string[]) {
  const clean = Array.from(new Set(paths.filter(Boolean)))
  for (let i = 0; i < clean.length; i += 100) {
    await service.storage.from('chat-photos').remove(clean.slice(i, i + 100))
  }
}

async function removeFolder(service: any, prefix: string) {
  const queue = [prefix]
  const files: string[] = []
  while (queue.length) {
    const dir = queue.shift()!
    const { data } = await service.storage.from('chat-photos').list(dir, { limit: 1000 })
    for (const item of data || []) {
      const p = dir ? `${dir}/${item.name}` : item.name
      if (item.id) files.push(p)
      else queue.push(p)
    }
  }
  await removePaths(service, files)
}

export async function POST(req: Request) {
  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return NextResponse.json({ error: 'Not logged in' }, { status: 401 })

    const supabaseAuth = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { global: { headers: { Authorization: authHeader } } }
    )
    const { data: { user }, error: userError } = await supabaseAuth.auth.getUser()
    if (userError || !user) return NextResponse.json({ error: 'Not logged in' }, { status: 401 })

    const service = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )
    const userId = user.id
    const now = new Date().toISOString()

    const { data: profile } = await service
      .from('profiles')
      .select('username')
      .eq('id', userId)
      .maybeSingle()
    const username = profile?.username || null

    // Storage cleanup
    const mediaPaths: string[] = []
    const { data: msgMedia } = await service
      .from('messages')
      .select('content')
      .eq('sender_id', userId)
      .in('type', ['image', 'video', 'file'])
    for (const m of msgMedia || []) {
      const p = pathFromUrl(m.content)
      if (p) mediaPaths.push(p)
    }
    const { data: gMsgMedia } = await service
      .from('vanish_group_messages')
      .select('media_path')
      .eq('sender_id', userId)
      .not('media_path', 'is', null)
    for (const m of gMsgMedia || []) if (m.media_path) mediaPaths.push(m.media_path)

    const { data: ownedGroups } = await service
      .from('vanish_groups')
      .select('id')
      .eq('admin_id', userId)
    for (const g of ownedGroups || []) {
      const { data: gRows } = await service
        .from('vanish_group_messages')
        .select('media_path')
        .eq('group_id', g.id)
        .not('media_path', 'is', null)
      for (const r of gRows || []) if (r.media_path) mediaPaths.push(r.media_path)
      await removeFolder(service, g.id)
    }
    await removePaths(service, mediaPaths)

    // Groups
    for (const g of ownedGroups || []) {
      await service.from('vanish_groups').update({ died_at: now, expires_at: now }).eq('id', g.id)
      await service.from('vanish_group_messages').delete().eq('group_id', g.id)
      await service.from('vanish_group_invites').delete().eq('group_id', g.id)
      await service.from('vanish_group_members').delete().eq('group_id', g.id)
      await service.from('vanish_group_keys').delete().eq('group_id', g.id)
      await service.from('vanish_group_exits').delete().eq('group_id', g.id)
    }

    await service.from('vanish_group_members').delete().eq('user_id', userId)
    await service.from('vanish_group_keys').delete().eq('user_id', userId)
    await service.from('vanish_group_exits').delete().eq('user_id', userId)

    await service.from('letters').delete().eq('from_id', userId)
    await service.from('letters').delete().eq('to_id', userId)
    await service.from('invites').delete().eq('creator_id', userId)

    await service.from('blocks').delete().eq('blocker_id', userId)
    await service.from('blocks').delete().eq('blocked_id', userId)

    await service.from('messages').delete().eq('sender_id', userId)

    if (username) {
      await service
        .from('conversation_settings')
        .delete()
        .or(`conversation_id.ilike.${username}_%,conversation_id.ilike.%_${username}`)
    }
    const { data: allSettings } = await service
      .from('conversation_settings')
      .select('conversation_id, duration_by_user, seal_user_ids, quiet_user_ids')
    const settingIdsToDelete: string[] = []
    for (const s of allSettings || []) {
      const d = s.duration_by_user && typeof s.duration_by_user === 'object' ? Object.keys(s.duration_by_user) : []
      const seal = Array.isArray(s.seal_user_ids) ? s.seal_user_ids : []
      const quiet = Array.isArray(s.quiet_user_ids) ? s.quiet_user_ids : []
      if (d.includes(userId) || seal.includes(userId) || quiet.includes(userId)) {
        settingIdsToDelete.push(s.conversation_id)
      }
    }
    for (const cid of settingIdsToDelete) {
      await service.from('conversation_settings').delete().eq('conversation_id', cid)
    }

    await service.from('reports').delete().eq('reporter_id', userId)
    await service.from('reports').delete().eq('reported_id', userId)

    // safety_logs: select and delete matching by payload
    try {
      const { data: logs } = await service.from('safety_logs').select('id, payload').limit(1000)
      const ids = (logs || [])
        .filter((l: any) => {
          const p = l.payload || {}
          return p.user_id === userId || p.reporter_id === userId || p.reported_id === userId
        })
        .map((l: any) => l.id)
      if (ids.length) await service.from('safety_logs').delete().in('id', ids)
    } catch {}

    await service.from('used_usernames').delete().eq('user_id', userId)
    await service.from('profiles').delete().eq('id', userId)

    const { error: delAuthError } = await service.auth.admin.deleteUser(userId)
    if (delAuthError) {
      return NextResponse.json(
        { error: delAuthError.message || 'Data cleared but auth user could not be removed' },
        { status: 500 }
      )
    }
    return NextResponse.json({ success: true })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Something went wrong' }, { status: 500 })
  }
}