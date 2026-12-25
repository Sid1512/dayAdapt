import { api } from "./api";

// Per-session UI state kept by the Home page; cleared on sign-out so the next
// account (e.g. switching out of the demo) starts fresh.
const SESSION_UI_KEYS = [
  "dayadapt_selected_outfit_v1",
  "dayadapt_recommendation_cache_v1",
  "dayadapt_home_state_v1",
  "dayadapt_manual_picks_v1",
];

export function saveSession(data) {
  localStorage.setItem("dayadapt_token", data.token);
  localStorage.setItem("dayadapt_user_id", data.user_id);
  if (data.refresh_token) localStorage.setItem("dayadapt_refresh_token", data.refresh_token);
}

export async function register({ email, password, name }) {
  const data = await api.post("/auth/register", { email, password, name });
  if (!data.token) throw new Error("Account created. Check your email to confirm it, then log in.");
  saveSession(data);
  return data;
}

export async function login({ email, password }) {
  const data = await api.post("/auth/login", { email, password });
  saveSession(data);
  return data;
}

export async function loginDemo() {
  const data = await api.post("/auth/demo", {});
  saveSession(data);
  return data;
}

export function logout() {
  localStorage.removeItem("dayadapt_token");
  localStorage.removeItem("dayadapt_refresh_token");
  localStorage.removeItem("dayadapt_user_id");
  localStorage.removeItem("dayadapt_user");
  SESSION_UI_KEYS.forEach((key) => localStorage.removeItem(key));
}

export function getToken() {
  return localStorage.getItem("dayadapt_token");
}

export function isLoggedIn() {
  return !!localStorage.getItem("dayadapt_token");
}