// Keeps the token in this browser: until sign-out when the user asked for it, else until the tab closes.
const KEY = 'docs-web.token';

export function load() {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

export function keep(kept, remember) {
  forget();
  (remember ? localStorage : sessionStorage).setItem(KEY, JSON.stringify(kept));
}

export function forget() {
  sessionStorage.removeItem(KEY);
  localStorage.removeItem(KEY);
}
