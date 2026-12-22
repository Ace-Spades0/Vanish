'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'

function isUsernameActive(profile: { username?: string | null; username_claimed_at?: string | null }) {
  if (!profile?.username || !profile.username_claimed_at) return false
  return (Date.now() - new Date(profile.username_claimed_at).getTime()) / 3600000 < 24
}

type ActiveChat = {
  conversationId: string
  otherUsername: string
  otherIcon: string
  lastAt: string
  liveCount: number
}

export default function ActiveChatsPage() {
  const router = useRouter()
  const [loading, setLoading] = useState(true)
  const [userId, setUserId] = useState<string | null>(null)
  const [chats, setChats] = useState<ActiveChat[]>([])
  const [ending, setEnding] = useState<string | null>(null)
  const [hint, setHint] = useState('')

  const load = async () => {
    setHint('')
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) { router.push('/auth'); return }
    setUserId(user.id)

    const { data: myProfile } = await supabase
      .from('profiles')
      .select('username, username_claimed_at, status')
      .eq('id', user.id)
      .maybeSingle()

    if (myProfile?.status === 'banned') {
      await supabase.auth.signOut({ scope: 'local' })
      router.push('/auth')
      return
    }
    if (myProfile?.status === 'suspended') { router.push('/appeal'); return }
    if (!isUsernameActive(myProfile || {})) { router.push('/username'); return }

    const nowIso = new Date().toISOString()

    const { data: convRows, error: convErr } = await supabase
      .from('direct_conversations')
      .select('id, participant_a, participant_b, expires_at')
      .or(`participant_a.eq.${user.id},participant_b.eq.${user.id}`)
      .gt('expires_at', nowIso)

    if (convErr) {
      setHint(convErr.message)
      setChats([])
      setLoading(false)
      return
    }

    const convs = convRows || []
    if (convs.length === 0) {
      setChats([])
      setLoading(false)
      return
    }

    const convIds = convs.map((c) => String(c.id))

    const { data: blockRows } = await supabase
      .from('blocks')
      .select('blocker_id, blocked_id')
      .or(`blocker_id.eq.${user.id},blocked_id.eq.${user.id}`)
    const blockedIds = new Set<string>()
    for (const b of blockRows || []) {
      if (b.blocker_id === user.id) blockedIds.add(b.blocked_id)
      if (b.blocked_id === user.id) blockedIds.add(b.blocker_id)
    }

    const { data: msgs, error } = await supabase
      .from('messages')
      .select('id, conversation_id, created_at, deleted, expires_at')
      .in('conversation_id', convIds)
      .eq('deleted', false)
      .gt('expires_at', nowIso)
      .order('created_at', { ascending: false })
      .limit(400)

    if (error) {
      setHint(error.message)
      setChats([])
      setLoading(false)
      return
    }

    const agg = new Map<string, { lastAt: string; liveCount: number }>()
    for (const m of msgs || []) {
      const cid = String(m.conversation_id)
      const cur = agg.get(cid)
      if (!cur) {
        agg.set(cid, { lastAt: m.created_at, liveCount: 1 })
      } else {
        cur.liveCount += 1
        if (new Date(m.created_at).getTime() > new Date(cur.lastAt).getTime()) {
          cur.lastAt = m.created_at
        }
      }
    }

    const otherIds = new Set<string>()
    const convOther = new Map<string, string>()
    for (const c of convs) {
      const cid = String(c.id)
      const other = c.participant_a === user.id ? c.participant_b : c.participant_a
      convOther.set(cid, other)
      otherIds.add(other)
    }

    const idsArray = Array.from(otherIds)
    const { data: profiles } = await supabase
      .from('profiles')
      .select('id, username, avatar_icon, username_claimed_at, status, is_offline')
      .in('id', idsArray.length ? idsArray : ['00000000-0000-0000-0000-000000000000'])

    const byId = new Map((profiles || []).map((p) => [p.id, p]))

    const list: ActiveChat[] = []
    for (const c of convs) {
      const cid = String(c.id)
      const stats = agg.get(cid)
      if (!stats || stats.liveCount < 1) continue
      const otherId = convOther.get(cid)
      if (!otherId) continue
      const other = byId.get(otherId)
      if (!other?.username || !isUsernameActive(other)) continue
      if (other.status === 'banned' || other.status === 'suspended') continue
      if (blockedIds.has(otherId)) continue
      list.push({
        conversationId: cid,
        otherUsername: other.username,
        otherIcon: other.avatar_icon || '🎭',
        lastAt: stats.lastAt,
        liveCount: stats.liveCount,
      })
    }

    list.sort((a, b) => new Date(b.lastAt).getTime() - new Date(a.lastAt).getTime())
    setChats(list)
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  const endChat = async (conversationId: string) => {
    if (!userId || ending) return
    setEnding(conversationId)
    const nowIso = new Date().toISOString()

    await supabase
      .from('messages')
      .update({ deleted: true, expires_at: nowIso })
      .eq('conversation_id', conversationId)
      .eq('deleted', false)

    await supabase
      .from('conversation_settings')
      .delete()
      .eq('conversation_id', conversationId)

    await supabase
      .from('direct_conversations')
      .delete()
      .eq('id', conversationId)

    setChats((prev) => prev.filter((c) => c.conversationId !== conversationId))
    setEnding(null)
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center">
        <p className="text-zinc-400">Loading…</p>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-black text-white px-4 py-8">
      <div className="max-w-md mx-auto">
        <button
          type="button"
          onClick={() => router.push('/home')}
          className="inline-flex items-center gap-2 text-sm font-medium text-cyan-400 border border-cyan-500/30 bg-cyan-500/10 hover:bg-cyan-500/20 px-4 py-2.5 rounded-full mb-8 transition"
        >
          ← Back to Home
        </button>
        <h1 className="text-2xl font-bold mb-1">Active chats</h1>
        <p className="text-sm text-zinc-500 mb-6">
          Live chats only. Blocked users do not appear. Tap a name to open.
        </p>
        {hint && <p className="text-sm text-red-400 mb-4 break-words">{hint}</p>}
        {chats.length === 0 ? (
          <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-8 text-center">
            <p className="text-zinc-500 text-sm">No active chat</p>
            <button
              type="button"
              onClick={() => router.push('/search')}
              className="mt-6 w-full bg-cyan-500 text-black font-medium py-3 rounded-xl"
            >
              Search users
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {chats.map((c) => (
              <div key={c.conversationId} className="flex items-center gap-3 p-4 rounded-2xl bg-zinc-900 border border-zinc-800">
                <button
                  type="button"
                  onClick={() => router.push(`/chat/${c.otherUsername}`)}
                  className="flex-1 text-left min-w-0"
                >
                  <p className="text-cyan-400 font-semibold text-lg truncate">
                    {c.otherIcon} {c.otherUsername}
                  </p>
                  <p className="text-[11px] text-zinc-500">
                    {new Date(c.lastAt).toLocaleString()} · {c.liveCount} live
                  </p>
                </button>
                <button
                  type="button"
                  disabled={ending === c.conversationId}
                  onClick={() => endChat(c.conversationId)}
                  className="shrink-0 text-xs font-semibold bg-red-600 px-3 py-2 rounded-xl disabled:opacity-50"
                >
                  {ending === c.conversationId ? '…' : 'End chat'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}