import "dotenv/config";
import "reflect-metadata";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DataSource } from "typeorm";
import * as entities from "../entities/index.js";

const currentFilePath = fileURLToPath(import.meta.url);
const migrationsGlob = path.resolve(
  path.dirname(currentFilePath),
  `../migrations/*${path.extname(currentFilePath)}`,
);

export const appDataSource = new DataSource({
  type: "postgres",
  url: process.env.DATABASE_URL,
  entities: Object.values(entities),
  migrations: [migrationsGlob],
  migrationsTableName: "typeorm_migrations",
  migrationsTransactionMode: "each",
  synchronize: false,
  logging: false,
});

export async function connectDatabase(): Promise<void> {
  if (!process.env.DATABASE_URL?.trim()) {
    throw new Error("DATABASE_URL is not configured");
  }

  if (!appDataSource.isInitialized) {
    await appDataSource.initialize();
  }

  await appDataSource.query("SELECT 1");
}

export async function disconnectDatabase(): Promise<void> {
  if (appDataSource.isInitialized) {
    await appDataSource.destroy();
  }
}
