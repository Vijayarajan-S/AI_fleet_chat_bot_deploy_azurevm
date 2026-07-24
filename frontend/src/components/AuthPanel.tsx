import { useState } from "react";
import { login, register } from "../api/client";
import type { AuthResponse } from "../types/api";

interface AuthPanelProps {
  onAuthenticated: (result: AuthResponse) => void;
}

type AuthMode = "login" | "register";

const loginRoles = [
  { value: "manager", label: "Manager" },
  { value: "service", label: "Service" },
  { value: "inspection", label: "Inspection" },
  { value: "platform_admin", label: "Platform Admin" }
] as const;

const signupRoles = loginRoles.filter((role) => role.value !== "platform_admin");

export function AuthPanel({ onAuthenticated }: AuthPanelProps) {
  const [mode, setMode] = useState<AuthMode>("login");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("service");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const passwordsDoNotMatch = mode === "register" && confirmPassword.length > 0 && password !== confirmPassword;

  async function handleAuthSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);

    if (mode === "register" && password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setIsSubmitting(true);
    try {
      const result = mode === "register"
        ? await register({ fullName, email, role, password })
        : await login({ email, role, password });

      onAuthenticated(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setIsSubmitting(false);
    }
  }
  return (
    <section className="auth-panel">
      <div className="panel-header">
        <p className="eyebrow">Secure access</p>
        <h1>{mode === "login" ? "Sign in with your role and password." : "Create your account."}</h1>
        <p className="muted">
          {mode === "login"
            ? "Use your email, choose your access role, and continue into the workspace."
            : "Set up a standard account with your name, role, email, and password."}
        </p>
      </div>

      <div className="mode-switch" role="tablist" aria-label="Authentication mode">
        <button
          type="button"
          className={mode === "login" ? "active" : undefined}
          onClick={() => {
            setMode("login");
            setError(null);
            setRole((currentRole) => currentRole === "platform_admin" ? "service" : currentRole);
          }}
        >
          Sign in
        </button>
        <button
          type="button"
          className={mode === "register" ? "active" : undefined}
          onClick={() => {
            setMode("register");
            setError(null);
            setRole((currentRole) => currentRole === "platform_admin" ? "service" : currentRole);
          }}
        >
          Create account
        </button>
      </div>

      <form className="auth-form" onSubmit={handleAuthSubmit}>
        {mode === "register" && (
          <label>
            User name
            <input
              autoComplete="name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Your full name"
              required
            />
          </label>
        )}

        <label>
          Email
          <input
            autoComplete="email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            required
          />
        </label>

        <label>
          Role
          <select
            value={role}
            onChange={(e) => setRole(e.target.value)}
          >
            {(mode === "login" ? loginRoles : signupRoles).map((roleOption) => (
              <option key={roleOption.value} value={roleOption.value}>{roleOption.label}</option>
            ))}
          </select>
        </label>

        <label>
          Password
          <div className="password-wrapper">
            <input
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
            />
            <button
              type="button"
              className="password-toggle"
              aria-label={showPassword ? "Hide password" : "Show password"}
              onClick={() => setShowPassword((v) => !v)}
            >
              {showPassword ? (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                  <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                  <line x1="1" y1="1" x2="23" y2="23" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              )}
            </button>
          </div>
        </label>

        {mode === "register" && (
          <label>
            Confirm password
            <div className="password-wrapper">
              <input
                autoComplete="new-password"
                type={showPassword ? "text" : "password"}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter your password"
                minLength={8}
                required
              />
            </div>
          </label>
        )}

        {passwordsDoNotMatch ? <p className="error-text">Passwords do not match.</p> : null}

        {error ? <p className="error-text">{error}</p> : null}

        <div className="auth-actions">
          <button className="primary-button" disabled={isSubmitting} type="submit">
            {isSubmitting
              ? mode === "login" ? "Signing in…" : "Creating account…"
              : mode === "login" ? "Sign in" : "Create account"}
          </button>
        </div>
      </form>

      <div className="auth-footer">
        <p className="auth-caption">Vehicle Fleet Analysis</p>
        <p className="auth-footnote">Standard email and password access with role-based sign-in.</p>
      </div>
    </section>
  );
}
