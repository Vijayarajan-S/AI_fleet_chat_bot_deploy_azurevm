import { useState } from "react";
import { AuthPanel } from "./components/AuthPanel";
import { ChatPanel } from "./components/ChatPanel";
import { LoginCarIllustration } from "./components/LoginCarIllustration";
import { AdminPage } from "./components/AdminPage";
import type { AuthResponse } from "./types/api";

const SESSION_KEY = "aia_session";

function loadPersistedSession(): AuthResponse | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as AuthResponse) : null;
  } catch {
    return null;
  }
}

export default function App() {
  const [session, setSession] = useState<AuthResponse | null>(loadPersistedSession);
  const [showAdmin, setShowAdmin] = useState(false);

  const isPlatformAdmin = session?.actor.roles.includes("platform_admin") ?? false;

  function handleAuthenticated(result: AuthResponse): void {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(result));
    setSession(result);
  }

  function handleLogout(): void {
    sessionStorage.removeItem(SESSION_KEY);
    setSession(null);
  }

  return (
    <main className={`app-shell ${session ? "app-shell--workspace" : "app-shell--landing"}`}>
      {session ? (
        <>
          {showAdmin ? (
            <AdminPage token={session.accessToken} onClose={() => setShowAdmin(false)} />
          ) : (
            <>
              <header className="app-nav">
                <div className="app-nav-brand-block">
                  <div className="app-nav-brand">
                    <span className="app-nav-dot" />
                    AI Chatbot
                  </div>
                  <p className="app-nav-subtitle">Vehicle Fleet Analysis</p>
                </div>
                <div className="app-nav-meta">
                  {isPlatformAdmin && (
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => setShowAdmin(true)}
                    >
                      Admin
                    </button>
                  )}
                  <span className="app-nav-status">Secure session</span>
                  <button className="logout-button" type="button" onClick={handleLogout}>
                    Sign out
                  </button>
                </div>
              </header>
              <section className="workspace-frame">
                <ChatPanel
                  actor={session.actor}
                  token={session.accessToken}
                  onSessionExpired={handleLogout}
                />
              </section>
            </>
          )}
        </>
      ) : (
        <section className="login-stage">
          <div className="login-card">
            <header className="login-card-header">
              <div className="login-card-brand">
                <span className="login-card-brand-dot" />
                <div className="login-card-brand-copy">
                  <strong>AI Chatbot</strong>
                  <span>Vehicle Fleet Analysis</span>
                </div>
              </div>
            </header>

            <div className="login-card-body">
              <AuthPanel onAuthenticated={handleAuthenticated} />

            <section className="login-visual" aria-label="Vehicle Fleet Analysis illustration">
              <div className="login-visual-copy">
                <p className="login-visual-eyebrow">Vehicle Fleet Analysis</p>
                  <h2>Fleet intelligence in motion.</h2>
                  <p>Monitor vehicles, DTCs, ECUs, and transitions from one focused workspace.</p>
                </div>

                <div className="login-visual-canvas" aria-hidden="true">
                  <LoginCarIllustration />
                </div>
              </section>
            </div>
          </div>
        </section>
      )}
    </main>
  );
}