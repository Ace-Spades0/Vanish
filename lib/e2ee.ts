const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

function b64FromBytes(bytes: Uint8Array): string {
  let s = ''
  bytes.forEach((b) => { s += String.fromCharCode(b) })
  return btoa(s)
}
function bytesFromB64(b64: string): Uint8Array {
  const s = atob(b64)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}
function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(u8.byteLength)
  copy.set(u8)
  return copy.buffer
}

export function toBase64Url(u8: Uint8Array): string {
  return b64FromBytes(u8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}
export function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)
  return bytesFromB64(b64)
}

// --- ECDH KEY EXCHANGE ---
export async function generateKeyPair() {
  return await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits']
  )
}

export async function exportPublicKey(key: CryptoKey) {
  const exported = await crypto.subtle.exportKey('jwk', key)
  return JSON.stringify(exported)
}

export async function importPublicKey(jwkString: string) {
  const jwk = JSON.parse(jwkString)
  return await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, [])
}

export async function exportPrivateKey(key: CryptoKey) {
  return await crypto.subtle.exportKey('jwk', key)
}

export async function importPrivateKey(jwk: JsonWebKey) {
  return await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits'])
}

export async function deriveSharedKey(privateKey: CryptoKey, publicKey: CryptoKey) {
  return await crypto.subtle.deriveKey(
    { name: 'ECDH', public: publicKey },
    privateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

// --- LEGACY PBKDF2 (decrypt-only for old rows; never used to encrypt new data) ---
async function deriveLegacyKey(conversationId: string, context: 'text' | 'media'): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(`vanish-e2ee-v2:${context}:${conversationId}`),
    'PBKDF2',
    false,
    ['deriveKey']
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: textEncoder.encode('go-vanish-salt-v2'), iterations: 100000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

// --- TEXT ---
export async function encryptText(_conversationId: string, plain: string, sharedKey?: CryptoKey): Promise<string> {
  if (!sharedKey) {
    throw new Error('Refusing to encrypt without an explicit E2EE/group key')
  }
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, sharedKey, textEncoder.encode(plain))
  return `v1.${b64FromBytes(iv)}.${b64FromBytes(new Uint8Array(cipher))}`
}

export async function decryptText(conversationId: string, payload: string, sharedKey?: CryptoKey): Promise<string> {
  const parts = payload.split('.')
  if (parts.length !== 3 || parts[0] !== 'v1') throw new Error('Invalid ciphertext')
  const key = sharedKey || await deriveLegacyKey(conversationId, 'text')
  const iv = bytesFromB64(parts[1])
  const data = bytesFromB64(parts[2])
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(data)
  )
  return textDecoder.decode(plain)
}

export function looksEncrypted(s: string): boolean {
  return typeof s === 'string' && s.startsWith('v1.') && s.split('.').length === 3
}

// --- BYTES / MEDIA ---
export async function encryptBytes(_conversationId: string, data: ArrayBuffer, sharedKey?: CryptoKey): Promise<Uint8Array> {
  if (!sharedKey) {
    throw new Error('Refusing to encrypt media without an explicit E2EE/group key')
  }
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, sharedKey, data))
  const out = new Uint8Array(12 + cipher.length)
  out.set(iv, 0)
  out.set(cipher, 12)
  return out
}

export async function decryptBytes(conversationId: string, encrypted: ArrayBuffer, sharedKey?: CryptoKey): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(encrypted)
  if (bytes.length < 13) throw new Error('Invalid encrypted media')
  const iv = bytes.slice(0, 12)
  const data = bytes.slice(12)
  const key = sharedKey || await deriveLegacyKey(conversationId, 'media')
  return crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(data)
  )
}

// --- SAFETY CODES ---
export async function generateSafetyCode(publicKeyA: string, publicKeyB: string): Promise<string> {
  const combo = [publicKeyA, publicKeyB].sort().join('|')
  const hashBuffer = await crypto.subtle.digest('SHA-256', textEncoder.encode(combo))
  const hashHex = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('')
  const code = hashHex.substring(0, 6).toUpperCase()
  return `${code.substring(0, 3)}-${code.substring(3, 6)}`
}

// For groups: derive from the shared group key so anyone without the key cannot match.
export async function generateSecretSafetyCode(secret: Uint8Array | string): Promise<string> {
  const data = typeof secret === 'string'
    ? toArrayBuffer(textEncoder.encode(secret))
    : toArrayBuffer(secret)
  const hashBuffer = await crypto.subtle.digest('SHA-256', data)
  const hashHex = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('')
  const code = hashHex.substring(0, 6).toUpperCase()
  return `${code.substring(0, 3)}-${code.substring(3, 6)}`
}

// --- GROUP KEY MANAGEMENT ---
// Generate raw 32-byte group key on the admin's client. Put a base64url copy in the
// invite URL fragment (#k=...) and store only wrapped copies in DB.
export function generateGroupKeyRaw(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32))
}

export async function importGroupKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    toArrayBuffer(raw),
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  )
}

// ECIES-style wrap: ephemeral ECDH P-256 + AES-GCM encrypts the raw group key
// to the recipient's public key. Server only stores the wrapped string.
export async function wrapGroupKeyForRecipient(
  groupKeyRaw: Uint8Array,
  recipientPublicKeyJwk: string
): Promise<string> {
  const recipientPub = await importPublicKey(recipientPublicKeyJwk)
  const ephemeral = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits']
  )
  const shared = await crypto.subtle.deriveKey(
    { name: 'ECDH', public: recipientPub },
    ephemeral.privateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  )
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, shared, toArrayBuffer(groupKeyRaw))
  const epk = await crypto.subtle.exportKey('jwk', ephemeral.publicKey)
  return JSON.stringify({
    v: 1,
    epk,
    iv: b64FromBytes(iv),
    ct: b64FromBytes(new Uint8Array(ct)),
  })
}

export async function unwrapGroupKeyWithPrivateKey(
  wrapped: string,
  myPrivateKey: CryptoKey
): Promise<Uint8Array> {
  const obj = JSON.parse(wrapped)
  if (obj.v !== 1 || !obj.epk) throw new Error('Invalid wrapped key')
  const epk = await crypto.subtle.importKey(
    'jwk',
    obj.epk,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    []
  )
  const shared = await crypto.subtle.deriveKey(
    { name: 'ECDH', public: epk },
    myPrivateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  )
  const iv = bytesFromB64(obj.iv)
  const ct = bytesFromB64(obj.ct)
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    shared,
    toArrayBuffer(ct)
  )
  return new Uint8Array(plain)
}