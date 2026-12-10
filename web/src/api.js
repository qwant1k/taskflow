const TOKEN_KEY = 'tf_token';

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

// простая шина событий: после изменений страницы перезагружают данные
export const bus = new EventTarget();
export const notifyChange = () => bus.dispatchEvent(new Event('change'));
export const toast = (message, kind = 'error') =>
  window.dispatchEvent(new CustomEvent('tf-toast', { detail: { message, kind } }));

async function request(method, url, body) {
  const isForm = body instanceof FormData;
  const res = await fetch(url, {
    method,
    headers: {
      ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
      ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    if (res.status === 401 && !url.includes('/auth/login')) {
      setToken(null);
      window.dispatchEvent(new Event('tf-logout'));
    }
    throw new Error((data && data.error) || `Ошибка ${res.status}`);
  }
  return data;
}

export const api = {
  get: (u) => request('GET', u),
  post: (u, b) => request('POST', u, b ?? {}),
  patch: (u, b) => request('PATCH', u, b),
  put: (u, b) => request('PUT', u, b),
  del: (u) => request('DELETE', u),
  upload: (u, files) => {
    const f = new FormData();
    for (const file of files) f.append('files', file, file.name);
    return request('POST', u, f);
  },
};

export const fileUrl = (id) => `/api/attachments/${id}/download?token=${encodeURIComponent(getToken() || '')}`;
export const csvUrl = (q) => `/api/reports/closed.csv?${new URLSearchParams({ ...q, token: getToken() || '' })}`;

/** Запрос → обёртка, которая показывает ошибку тостом. */
export async function safe(promise) {
  try {
    return await promise;
  } catch (e) {
    toast(e.message);
    return null;
  }
}
