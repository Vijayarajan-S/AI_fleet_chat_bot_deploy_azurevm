import type { AuthResponse, ChatMode, ChatResponse } from "../types/api";

const API_BASE_URL = ((import.meta.env.VITE_API_URL as string | undefined) ?? "").replace(/\/$/, "");

/** Thrown when the server returns 401/403 — caller should clear session and redirect to login. */
export class SessionExpiredError extends Error {
  constructor() {
    super("Your session has expired. Please sign in again.");
    this.name = "SessionExpiredError";
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers ?? {});

  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);

  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      headers,
      signal: controller.signal
    });

    const payload = await response.json();

    if (response.status === 401) {
      throw new SessionExpiredError();
    }

    if (!response.ok) {
      throw new Error(payload?.error?.message ?? "Request failed");
    }

    return payload as T;
  } finally {
    clearTimeout(timeout);
  }
}

export async function register(body: { fullName: string; email: string; role: string; password: string }): Promise<AuthResponse> {
  return request<AuthResponse>("/auth/register", {
    method: "POST",
    body: JSON.stringify(body)
  });
}

export async function login(body: { email: string; role: string; password: string }): Promise<AuthResponse> {
  return request<AuthResponse>("/auth/login", {
    method: "POST",
    body: JSON.stringify(body)
  });
}

// ─── Admin ────────────────────────────────────────────────────────────────────

export interface AdminUser {
  userId: string;
  email: string;
  fullName: string;
  isActive: boolean;
  tenantId: string;
  tenantName: string;
  roles: string[];
  createdAt: string;
  createdVia: string;
  lastLoginAt: string | null;
  lastLoginIp: string | null;
  successfulLoginCount: number;
  failedLoginCount: number;
}

export async function adminGetUsers(token: string): Promise<AdminUser[]> {
  const res = await request<{ users: AdminUser[] }>("/api/admin/users", {
    headers: { Authorization: `Bearer ${token}` }
  });
  return res.users;
}

export async function adminSetUserActive(token: string, userId: string, isActive: boolean): Promise<void> {
  await request(`/api/admin/users/${userId}/active`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ isActive })
  });
}

export async function adminDeleteUser(token: string, userId: string): Promise<void> {
  await request(`/api/admin/users/${userId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` }
  });
}

export async function sendChatMessage(token: string, message: string, mode: ChatMode = "analytics"): Promise<ChatResponse> {
  return request<ChatResponse>("/api/chat/message", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ message, mode })
  });
}