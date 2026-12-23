// A fresh session is created specifically for the desktop. The browser sends
// only its encrypted refresh token through Convex, never through a URL.
const algorithm = { name: 'RSA-OAEP', hash: 'SHA-256' }

export async function deviceKeys() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(
    { ...algorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    false,
    ['encrypt', 'decrypt'],
  )
  return { publicKey: await crypto.subtle.exportKey('spki', publicKey), privateKey }
}

export async function sealSession(publicKey: ArrayBuffer, token: string) {
  const key = await crypto.subtle.importKey('spki', publicKey, algorithm, false, ['encrypt'])
  return crypto.subtle.encrypt(algorithm, key, new TextEncoder().encode(token))
}

export async function openSession(privateKey: CryptoKey, sealed: ArrayBuffer) {
  return new TextDecoder().decode(await crypto.subtle.decrypt(algorithm, privateKey, sealed))
}
