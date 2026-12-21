'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { peekReturnTo, takeReturnTo } from '@/lib/returnTo'
import { getStoredPrivateKey, generateAndStoreKeyPair } from '@/lib/keyStore'

const PROFILE_COLS =
  'id, username, username_claimed_at, is_permanent_username, status, public_key'

export default function UsernamePage() {
  const router = useRouter()
  const [loading, setLoading] = useState(true)
  const [claiming, setClaiming] = useState(false)
  const [message, setMessage] = useState('')
  const [assignedName, setAssignedName] = useState('')
  const [user, setUser] = useState<any>(null)

  useEffect(() => {
    let mounted = true
    const run = async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) {
        router.replace('/auth')
        return
      }
      if (!mounted) return
      setUser(user)

      const { data: profile, error } = await supabase
        .from('profiles')
        .select(PROFILE_COLS)
        .eq('id', user.id)
        .maybeSingle()

      if (error) {
        setMessage('Database error: ' + error.message)
        setLoading(false)
        return
      }

      if (profile?.status === 'banned') {
        await supabase.auth.signOut({ scope: 'local' })
        router.replace('/auth')
        return
      }
      if (profile?.status === 'suspended') {
        router.replace('/appeal')
        return
      }

      const hasName = !!profile?.username
      let active = !!profile?.is_permanent_username
      if (hasName && profile?.username_claimed_at && !active) {
        const hours =
          (Date.now() - new Date(profile.username_claimed_at).getTime()) / 3600000
        active = hours < 24
      }

      if (hasName && active) {
        const existing = await getStoredPrivateKey()
        if (!existing) {
          try {
            const generated = await generateAndStoreKeyPair()
            await supabase
              .from('profiles')
              .update({ public_key: generated.publicKeyJwk })
              .eq('id', user.id)
          } catch (e) {
            console.error('Failed to generate keys', e)
          }
        }

        const ret = takeReturnTo() || peekReturnTo()
        if (ret) {
          try {
            sessionStorage.removeItem('vanish_return_to')
            localStorage.removeItem('vanish_return_to')
          } catch {}
          router.replace(ret)
          return
        }
        router.replace('/home')
        return
      }

      setLoading(false)
    }

    run()
    return () => {
      mounted = false
    }
  }, [router])

  const claimTemporaryName = async () => {
    if (!user || claiming) return
    setClaiming(true)
    setMessage('')

    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error('No active session')

      const res = await fetch('/api/claim-username', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ auto: true }),
      })

      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.username) {
        throw new Error(data?.error || 'Could not assign a free name. Try again.')
      }

      setAssignedName(data.username)

      const existing = await getStoredPrivateKey()
      if (!existing) {
        try {
          const generated = await generateAndStoreKeyPair()
          await supabase
            .from('profiles')
            .update({ public_key: generated.publicKeyJwk })
            .eq('id', user.id)
        } catch (e) {
          console.error('Failed to generate keys', e)
        }
      }

      setMessage('Your temporary name is ready.')

      setTimeout(() => {
        const ret = takeReturnTo() || peekReturnTo()
        if (ret) {
          try {
            sessionStorage.removeItem('vanish_return_to')
            localStorage.removeItem('vanish_return_to')
          } catch {}
          router.replace(ret)
          return
        }
        router.replace('/home')
      }, 900)
    } catch (e: any) {
      setMessage(e?.message || 'Something went wrong')
    }

    setClaiming(false)
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center">
        <p className="text-zinc-400 text-sm">Setting up…</p>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-black text-white flex flex-col items-center justify-center px-6">
      <div className="text-4xl mb-6">🎭</div>
      <p className="text-xs tracking-[0.3em] text-zinc-400 mb-4">USERNAME</p>
      <div className="w-10 h-1 bg-cyan-500 mb-6" />
      <p className="text-zinc-400 italic mb-10">This is where secrets are kept.</p>

      {assignedName ? (
        <p className="text-3xl font-bold tracking-[0.2em] text-cyan-400 mb-4">
          {assignedName}
        </p>
      ) : (
        <button
          type="button"
          onClick={claimTemporaryName}
          disabled={claiming}
          className="w-full max-w-md bg-cyan-500 hover:bg-cyan-400 text-black font-semibold py-3 rounded-lg transition disabled:opacity-50"
        >
          {claiming ? 'Please wait...' : 'Get a temporary name'}
        </button>
      )}

      {message && <p className="mt-4 text-sm text-cyan-400">{message}</p>}
    </div>
  )
}