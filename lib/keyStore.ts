const DB_NAME = 'go-vanish-keys'
const STORE = 'keys'
const KEY_ID = 'vanish_priv_key'

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  if (typeof indexedDB === 'undefined') return undefined
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly')
    const req = tx.objectStore(STORE).get(key)
    req.onsuccess = () => resolve(req.result as T | undefined)
    req.onerror = () => reject(req.error)
  })
}

async function idbSet(key: string, value: any): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(value, key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

export async function getStoredPrivateKey(): Promise<CryptoKey | null> {
  try {
    const existing = await idbGet<CryptoKey>(KEY_ID)
    if (existing) return existing
  } catch {}

  try {
    const legacy = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY_ID) : null
    if (legacy) {
      const jwk = JSON.parse(legacy)
      const key = await crypto.subtle.importKey(
        'jwk',
        jwk,
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveKey', 'deriveBits']
      )
      await idbSet(KEY_ID, key)
      if (typeof localStorage !== 'undefined') localStorage.removeItem(KEY_ID)
      return key
    }
  } catch {}

  return null
}

export async function generateAndStoreKeyPair(): Promise<{
  privateKey: CryptoKey
  publicKeyJwk: string
}> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits']
  )
  const pubJwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const privJwk = await crypto.subtle.exportKey('jwk', pair.privateKey)

  const privateKey = await crypto.subtle.importKey(
    'jwk',
    privJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveKey', 'deriveBits']
  )

  await idbSet(KEY_ID, privateKey)

  return {
    privateKey,
    publicKeyJwk: JSON.stringify(pubJwk),
  }
}

export async function clearStoredPrivateKey(): Promise<void> {
  try {
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).delete(KEY_ID)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } catch {}
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(KEY_ID)
  } catch {}
}