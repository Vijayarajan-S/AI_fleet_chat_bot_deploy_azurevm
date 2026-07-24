import type { PoolConnection } from "mysql2/promise";

const mockWithTransaction = jest.fn();
const mockVerifyPassword = jest.fn();

const mockConnection = {
  query: jest.fn(),
  execute: jest.fn()
} as unknown as PoolConnection;

jest.mock("../db/mysql", () => ({
  withTransaction: (...args: unknown[]) => mockWithTransaction(...args),
  mysqlPool: {
    execute: jest.fn(),
    query: jest.fn()
  }
}));

jest.mock("../auth/password", () => ({
  hashPassword: jest.fn(),
  verifyPassword: (...args: unknown[]) => mockVerifyPassword(...args)
}));

import { loginUser } from "../auth/authService";

describe("auth service", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockWithTransaction.mockImplementation(async (handler: (connection: PoolConnection) => Promise<unknown>) => handler(mockConnection));
  });

  test("rejects password login when the account has no stored password hash", async () => {
    (mockConnection.query as jest.Mock).mockResolvedValueOnce([[
      {
        userId: "user-1",
        email: "user@example.com",
        fullName: "User One",
        passwordHash: null,
        tenantId: "tenant-1",
        tenantName: "Tenant One",
        roles: "service"
      }
    ]]);
    (mockConnection.execute as jest.Mock).mockResolvedValue(undefined);

    await expect(loginUser({ email: "user@example.com", role: "service", password: "Password@123" })).rejects.toThrow("Invalid email or password.");

    expect(mockVerifyPassword).not.toHaveBeenCalled();
    expect(mockConnection.execute).toHaveBeenCalled();
  });

  test("rejects login when the requested role is not assigned", async () => {
    (mockConnection.query as jest.Mock).mockResolvedValueOnce([[{
      userId: "user-1",
      email: "user@example.com",
      fullName: "User One",
      passwordHash: "hashed-password",
      tenantId: "tenant-1",
      tenantName: "Tenant One",
      roles: "service"
    }]]);
    (mockConnection.execute as jest.Mock).mockResolvedValue(undefined);
    mockVerifyPassword.mockResolvedValue(true);

    await expect(loginUser({ email: "user@example.com", role: "manager", password: "Password@123" })).rejects.toThrow("Invalid email, role, or password.");

    expect(mockVerifyPassword).toHaveBeenCalled();
    expect(mockConnection.execute).toHaveBeenCalled();
  });
});