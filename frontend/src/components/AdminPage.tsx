import { useState, useEffect, useCallback } from "react";
import { adminGetUsers, adminSetUserActive, adminDeleteUser } from "../api/client";
import type { AdminUser } from "../api/client";

interface AdminPageProps {
  token: string;
  onClose: () => void;
}

function RoleBadge({ role }: { role: string }) {
  const colors: Record<string, string> = {
    platform_admin: "role-badge--admin",
    manager: "role-badge--manager",
    service: "role-badge--service",
    inspection: "role-badge--inspection"
  };
  return (
    <span className={`role-badge ${colors[role] ?? ""}`}>{role.replace("_", " ")}</span>
  );
}

export function AdminPage({ token, onClose }: AdminPageProps) {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [userError, setUserError] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const totalUsers = users.length;
  const activeUsers = users.filter((user) => user.isActive).length;
  const usersWithSignIns = users.filter((user) => user.successfulLoginCount > 0).length;

  const loadUsers = useCallback(async () => {
    setUsersLoading(true);
    setUserError(null);
    try {
      setUsers(await adminGetUsers(token));
    } catch (err) {
      setUserError(err instanceof Error ? err.message : "Failed to load users.");
    } finally {
      setUsersLoading(false);
    }
  }, [token]);

  useEffect(() => {
    loadUsers();
  }, [token, loadUsers]);

  async function handleToggleAccess(user: AdminUser) {
    setTogglingId(user.userId);
    try {
      await adminSetUserActive(token, user.userId, !user.isActive);
      setUsers((prev) =>
        prev.map((u) => u.userId === user.userId ? { ...u, isActive: !u.isActive } : u)
      );
    } catch (err) {
      setUserError(err instanceof Error ? err.message : "Failed to update user access.");
    } finally {
      setTogglingId(null);
    }
  }

  function formatDate(iso: string) {
    return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  }

  function formatDateTime(iso: string) {
    return new Date(iso).toLocaleString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  }

  function formatCreatedVia(createdVia: string) {
    if (createdVia.startsWith("Self-service account created")) {
      return "Self-service signup";
    }

    return createdVia;
  }

  async function handleDeleteUser(user: AdminUser) {
    setDeletingId(user.userId);
    setConfirmDeleteId(null);
    try {
      await adminDeleteUser(token, user.userId);
      setUsers((prev) => prev.filter((u) => u.userId !== user.userId));
    } catch (err) {
      setUserError(err instanceof Error ? err.message : "Failed to delete user.");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="admin-page">
      <div className="admin-page-header">
        <div>
          <h2 className="admin-page-title">Access Management</h2>
          <p className="admin-page-subtitle">Review created users, see sign-in activity, and disable or restore access from one screen.</p>
        </div>
        <button className="admin-page-close" type="button" onClick={onClose} aria-label="Close admin">
          ✕
        </button>
      </div>

      <div className="admin-tab-content">
        <div className="admin-summary-grid" aria-label="Admin user summary">
          <article className="admin-summary-card">
            <span className="admin-summary-label">Accounts</span>
            <strong className="admin-summary-value">{totalUsers}</strong>
            <p className="admin-summary-note">Registered user records across all tenants.</p>
          </article>
          <article className="admin-summary-card">
            <span className="admin-summary-label">Active Access</span>
            <strong className="admin-summary-value">{activeUsers}</strong>
            <p className="admin-summary-note">Users who can still sign in.</p>
          </article>
          <article className="admin-summary-card">
            <span className="admin-summary-label">Signed In</span>
            <strong className="admin-summary-value">{usersWithSignIns}</strong>
            <p className="admin-summary-note">Users with at least one successful login.</p>
          </article>
        </div>

        {usersLoading && <p className="admin-loading">Loading users…</p>}
        {userError && <p className="error-text">{userError}</p>}
        {!usersLoading && users.length === 0 && <p className="admin-empty">No users found.</p>}
        {users.length > 0 && (
          <table className="admin-table">
            <thead>
              <tr>
                <th>User</th>
                <th>Tenant</th>
                <th>Roles</th>
                <th>Created</th>
                <th>Sign-ins</th>
                <th>Status</th>
                <th>Access</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.userId} className={!u.isActive ? "admin-row--inactive" : ""}>
                  <td>
                    <div className="admin-meta-stack">
                      <span className="admin-cell-name">{u.fullName}</span>
                      <span className="admin-cell-email">{u.email}</span>
                    </div>
                  </td>
                  <td>
                    <div className="admin-meta-stack">
                      <span>{u.tenantName}</span>
                      <span className="admin-cell-date">{u.tenantId}</span>
                    </div>
                  </td>
                  <td>
                    <div className="admin-role-list">
                    {u.roles.map((r) => <RoleBadge key={r} role={r} />)}
                    </div>
                  </td>
                  <td>
                    <div className="admin-meta-stack">
                      <span className="admin-cell-date">{formatDate(u.createdAt)}</span>
                      <span className="admin-cell-note">{formatCreatedVia(u.createdVia)}</span>
                    </div>
                  </td>
                  <td>
                    <div className="admin-meta-stack">
                      {u.lastLoginAt ? (
                        <>
                          <span className="admin-cell-date">{formatDateTime(u.lastLoginAt)}</span>
                          <span className="admin-cell-note">
                            {u.lastLoginIp ? `Last IP ${u.lastLoginIp}` : "IP not captured"}
                          </span>
                        </>
                      ) : (
                        <span className="admin-cell-note">Never signed in</span>
                      )}
                      <span className="admin-cell-note">
                        {u.successfulLoginCount} success · {u.failedLoginCount} failed
                      </span>
                    </div>
                  </td>
                  <td>
                    <div className="admin-meta-stack">
                      <span className={`status-dot ${u.isActive ? "status-dot--active" : "status-dot--inactive"}`}>
                        {u.isActive ? "Active" : "Disabled"}
                      </span>
                      <span className="admin-cell-note">
                        {u.isActive ? "Can authenticate" : "Blocked from sign-in"}
                      </span>
                    </div>
                  </td>
                  <td>
                    <div className="admin-action-group">
                      <button
                        className={`admin-action-btn ${u.isActive ? "admin-action-btn--remove" : "admin-action-btn--restore"}`}
                        type="button"
                        disabled={togglingId === u.userId || deletingId === u.userId}
                        onClick={() => handleToggleAccess(u)}
                      >
                        {togglingId === u.userId ? "…" : u.isActive ? "Remove access" : "Restore access"}
                      </button>

                      {confirmDeleteId === u.userId ? (
                        <div className="admin-delete-confirm">
                          <span className="admin-delete-confirm-label">Delete permanently?</span>
                          <button
                            className="admin-action-btn admin-action-btn--delete-confirm"
                            type="button"
                            disabled={deletingId === u.userId}
                            onClick={() => handleDeleteUser(u)}
                          >
                            {deletingId === u.userId ? "Deleting…" : "Yes, delete"}
                          </button>
                          <button
                            className="admin-action-btn admin-action-btn--cancel"
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          className="admin-action-btn admin-action-btn--delete"
                          type="button"
                          disabled={togglingId === u.userId || deletingId === u.userId}
                          onClick={() => setConfirmDeleteId(u.userId)}
                        >
                          Delete user
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
