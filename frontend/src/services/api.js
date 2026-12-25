const BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3000/api/v1";

function getToken() {
  return localStorage.getItem("dayadapt_token");
}

// Access tokens last about an hour. On a 401, swap the refresh token for a new
// one once (shared by requests that fail at the same moment) and retry.
let refreshing = null;
function refreshSession() {
  const refreshToken = localStorage.getItem("dayadapt_refresh_token");
  if (!refreshToken) return Promise.resolve(false);
  refreshing ??= fetch(`${BASE_URL}/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: refreshToken }),
  })
    .then(async (res) => {
      if (!res.ok) return false;
      const data = await res.json();
      localStorage.setItem("dayadapt_token", data.token);
      localStorage.setItem("dayadapt_refresh_token", data.refresh_token);
      return true;
    })
    .catch(() => false)
    .finally(() => { refreshing = null; });
  return refreshing;
}

async function request(path, options = {}, retried = false) {
  const token = getToken();

  const headers = { ...options.headers };

  if (!(options.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }

  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(`${BASE_URL}${path}`, { ...options, headers });

  // No content (e.g. DELETE 204)
  if (res.status === 204) return null;

  let data = null;
  try { data = await res.json(); } catch { data = null; }

  // Token expired — clear session and redirect
  if (res.status === 401) {
    const current = getToken();
    if (current) {
      // Token already replaced by a parallel request's refresh: just retry with it.
      if (!retried && (current !== token || (await refreshSession()))) return request(path, options, true);
      // Only redirect if they had a token that expired
      localStorage.removeItem("dayadapt_token");
      localStorage.removeItem("dayadapt_refresh_token");
      localStorage.removeItem("dayadapt_user");
      window.location.href = "/onboarding";
      return;
    }
    // If no token, just throw the error so the login form can show it
  }

  if (!res.ok) {
    const error = new Error(data?.error?.message || "API error");
    error.code = data?.error?.code;
    error.status = res.status;
    throw error;
  }

  return data;
}

export const api = {
  get: (path) => request(path),
  post: (path, body) => request(path, { method: "POST", body: body instanceof FormData ? body : JSON.stringify(body) }),
  patch: (path, body) => request(path, { method: "PATCH", body: JSON.stringify(body) }),
  delete: (path) => request(path, { method: "DELETE" }),
};