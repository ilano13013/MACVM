export class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body),
    });
  } catch { throw new ApiError('VirtualMac ne répond plus. L\'application est-elle toujours lancée ?', 0); }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || `Erreur ${res.status}`, res.status);
  return data;
}

/** XMLHttpRequest plutôt que fetch : c'est le seul à signaler la progression d'un envoi. */
export function uploadImage(file, onProgress) {
  const xhr = new XMLHttpRequest();
  const done = new Promise((resolve, reject) => {
    xhr.open('PUT', `/api/images?name=${encodeURIComponent(file.name)}`);
    xhr.upload.onprogress = (e) => onProgress(Math.floor((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* réponse vide */ }
      xhr.status === 201 ? resolve(data) : reject(new ApiError(data.error || `Erreur ${xhr.status}`, xhr.status));
    };
    xhr.onerror = () => reject(new ApiError('L\'importation a été interrompue.', 0));
    xhr.onabort = () => reject(new ApiError('Importation annulée.', -1));
    xhr.send(file);
  });
  return { done, cancel: () => xhr.abort() };
}

export const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} Go` : `${Math.max(1, Math.round(b / 1e6))} Mo`).replace('.', ',');
export const date = (iso) => new Date(iso).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
