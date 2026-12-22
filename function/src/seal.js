// Encrypted, expiring values (AES-GCM). The function keeps no state: the sign-in state, the
// one-time grant and the session are all sealed values that only the function can open.

const enc = new TextEncoder();
const dec = new TextDecoder();

export const toBase64Url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromBase64Url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export const randomId = () => toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
export const sha256 = async (s) => toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))));

async function importKey(secret) {
  const raw = Uint8Array.from(atob(secret), (c) => c.charCodeAt(0));
  if (raw.length !== 32) throw new Error('SESSION_KEY must be 32 bytes in base64');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Seals data for one purpose. A value sealed for one purpose does not open for another. */
export async function seal(secret, purpose, data, seconds) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = enc.encode(JSON.stringify({ ...data, exp: Date.now() + seconds * 1000 }));
  const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(purpose) }, await importKey(secret), body);
  return `${toBase64Url(iv)}.${toBase64Url(new Uint8Array(box))}`;
}

/** Opens a sealed value. Returns null when it is forged, expired or made for another purpose. */
export async function open(secret, purpose, value) {
  const key = await importKey(secret);
  try {
    const [iv, box] = value.split('.').map(fromBase64Url);
    const body = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(purpose) }, key, box);
    const data = JSON.parse(dec.decode(body));
    return data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}
