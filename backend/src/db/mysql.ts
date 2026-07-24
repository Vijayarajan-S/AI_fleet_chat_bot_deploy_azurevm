import { createPool, type PoolConnection, type RowDataPacket } from "mysql2/promise";
import { env } from "../config/env";

export const mysqlPool = createPool({
  host: env.IDENTITY_DB_HOST,
  port: env.IDENTITY_DB_PORT,
  user: env.IDENTITY_DB_USER,
  password: env.IDENTITY_DB_PASSWORD,
  database: env.IDENTITY_DB_NAME,
  connectionLimit: 10,
  namedPlaceholders: true
});

export async function withTransaction<T>(handler: (connection: PoolConnection) => Promise<T>): Promise<T> {
  const connection = await mysqlPool.getConnection();

  try {
    await connection.beginTransaction();
    const result = await handler(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function pingIdentityDb(): Promise<void> {
  await mysqlPool.query<RowDataPacket[]>("SELECT 1 AS ok");
}