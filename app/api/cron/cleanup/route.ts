import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

export const dynamic = 'force-dynamic'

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

export async function GET(req: Request) {
  const auth = req.headers.get('authorization')
  const secret = process.env.CRON_SECRET
  if (!secret || auth !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !serviceKey) {
    return NextResponse.json({ error: 'Missing Supabase env' }, { status: 500 })
  }

  const service = createClient(supabaseUrl, serviceKey)
  const now = new Date().toISOString()
  const nowDate = new Date()
  const dayAgo = new Date(nowDate.getTime() - 24 * 3600 * 1000).toISOString()
  const weekAgo = new Date(nowDate.getTime() - 7 * 86400 * 1000).toISOString()
  const sevenDaysAgo = new Date(nowDate.getTime() - 7 * 86400 * 1000).toISOString()

  const results: Record<string, any> = { ok: true, at: now }

  // 1:1 expired media
  try {
    const { data: expiredMedia } = await service
      .from('messages')
      .select('content')
      .in('type', ['image', 'video', 'file'])
      .or(`expires_at.lt.${now},and(deleted.eq.true,created_at.lt.${weekAgo})`)
    const paths = (expiredMedia || []).map((m) => pathFromUrl(m.content)).filter(Boolean) as string[]
    if (paths.length) {
      await removePaths(service, paths)
      results.storage_deleted = paths.length
    }
  } catch (err: any) { results.storage_error = err.message }

  // Dead groups: media + related rows
  try {
    const { data: deadGroups } = await service
      .from('vanish_groups')
      .select('id')
      .or(`died_at.not.is.null,expires_at.lt.${now}`)
    const gIds = (deadGroups || []).map((g) => g.id)
    if (gIds.length) {
      const { data: gMedia } = await service
        .from('vanish_group_messages')
        .select('media_path')
        .in('group_id', gIds)
        .not('media_path', 'is', null)
      const gPaths = (gMedia || []).map((m) => m.media_path).filter(Boolean) as string[]
      if (gPaths.length) {
        await removePaths(service, gPaths)
        results.group_storage_deleted = gPaths.length
      }
      await service.from('vanish_group_messages').delete().in('group_id', gIds)
      await service.from('vanish_group_invites').delete().in('group_id', gIds)
      await service.from('vanish_group_members').delete().in('group_id', gIds)
      await service.from('vanish_group_keys').delete().in('group_id', gIds)
      await service.from('vanish_group_exits').delete().in('group_id', gIds)
      const { error, count } = await service.from('vanish_groups').delete({ count: 'exact' }).in('id', gIds)
      results.groups = error ? error.message : count ?? 0
    } else {
      results.groups = 0
    }
  } catch (err: any) { results.group_error = err.message }

  // Expired direct_conversations: delete related messages/settings first, then conversations
  try {
    const { data: expiredConvs } = await service
      .from('direct_conversations')
      .select('id')
      .lt('expires_at', now)
    const convIds = (expiredConvs || []).map((c) => String(c.id))
    if (convIds.length) {
      const { data: cMedia } = await service
        .from('messages')
        .select('content')
        .in('conversation_id', convIds)
        .in('type', ['image', 'video', 'file'])
      const cPaths = (cMedia || []).map((m: any) => pathFromUrl(m.content)).filter(Boolean) as string[]
      if (cPaths.length) {
        await removePaths(service, cPaths)
        results.direct_storage_deleted = cPaths.length
      }
      await service.from('messages').delete().in('conversation_id', convIds)
      await service.from('conversation_settings').delete().in('conversation_id', convIds)
      const { error, count } = await service.from('direct_conversations').delete({ count: 'exact' }).in('id', convIds)
      results.direct_conversations = error ? error.message : count ?? 0
    } else {
      results.direct_conversations = 0
    }
  } catch (err: any) { results.direct_err = err.message }

  // Messages
  {
    const { error, count } = await service
      .from('messages')
      .delete({ count: 'exact' })
      .or(`expires_at.lt.${now},and(deleted.eq.true,created_at.lt.${weekAgo})`)
    results.messages = error ? error.message : count ?? 0
  }
  // Letters
  {
    const { error, count } = await service
      .from('letters')
      .delete({ count: 'exact' })
      .or(`expires_at.lt.${now},read_at.not.is.null`)
    results.letters = error ? error.message : count ?? 0
  }
  // Invites
  {
    const { error, count } = await service
      .from('invites')
      .delete({ count: 'exact' })
      .or(`used_at.not.is.null,expires_at.lt.${now}`)
    results.invites = error ? error.message : count ?? 0
  }
  // conversation_settings
  {
    const { error, count } = await service
      .from('conversation_settings')
      .delete({ count: 'exact' })
      .lt('expires_at', now)
    results.conversation_settings = error ? error.message : count ?? 0
  }
  // used_usernames older than 24h (all temporary)
  {
    const { error, count } = await service
      .from('used_usernames')
      .delete({ count: 'exact' })
      .lt('claimed_at', dayAgo)
    results.used_usernames = error ? error.message : count ?? 0
  }
  // reports + safety_logs retention 7 days
  {
    const { error, count } = await service
      .from('reports')
      .delete({ count: 'exact' })
      .lt('created_at', sevenDaysAgo)
    results.reports = error ? error.message : count ?? 0
  }
  {
    const { error, count } = await service
      .from('safety_logs')
      .delete({ count: 'exact' })
      .lt('created_at', sevenDaysAgo)
    results.safety_logs = error ? error.message : count ?? 0
  }
  {
    const { error, count } = await service
      .from('vanish_group_exits')
      .delete({ count: 'exact' })
      .lt('left_at', sevenDaysAgo)
    results.group_exits = error ? error.message : count ?? 0
  }

  // Purge expired anonymous auth users (no active temporary username / older than 24h)
  try {
    const { data: listData } = await service.auth.admin.listUsers({ page: 1, perPage: 1000 })
    const users = listData?.users || []
    let deleted = 0
    for (const u of users) {
      if (!u.is_anonymous) continue
      const created = new Date(u.created_at).getTime()
      if (Date.now() - created < 24 * 3600 * 1000) continue
      const { data: p } = await service
        .from('profiles')
        .select('username_claimed_at')
        .eq('id', u.id)
        .maybeSingle()
      const claimed = p?.username_claimed_at ? new Date(p.username_claimed_at).getTime() : 0
      if (claimed && Date.now() - claimed < 24 * 3600 * 1000) continue
      const { data: activeConv } = await service
        .from('direct_conversations')
        .select('id')
        .or(`participant_a.eq.${u.id},participant_b.eq.${u.id}`)
        .gt('expires_at', now)
        .limit(1)
      if (activeConv && activeConv.length) continue
      const { error: delErr } = await service.auth.admin.deleteUser(u.id)
      if (!delErr) deleted += 1
    }
    results.anonymous_users_purged = deleted
  } catch (err: any) {
    results.anonymous_purge_err = err.message
  }

  return NextResponse.json(results)
}