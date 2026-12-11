import { defineConfig } from "drizzle-kit";
import * as dotenv from "dotenv";
import { sqlSsl } from "./sslOption.ts";

dotenv.config();

const sqlHost = process.env.SQL_HOST;
const sqlDbName = process.env.SQL_DB_NAME;
// the admin account is only needed when the app's own account may not create tables
const user = process.env.SQL_ADMIN_USER || process.env.SQL_USER;
const password = process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD;

if (!sqlHost) {
  throw new Error("SQL_HOST must be set in environment variables.");
}
if (!sqlDbName) {
  throw new Error("SQL_DB_NAME must be set in environment variables.");
}
if (!user) {
  throw new Error("SQL_ADMIN_USER (or SQL_USER) must be set in environment variables.");
}
if (!password) {
  throw new Error("SQL_ADMIN_PASSWORD (or SQL_PASSWORD) must be set in environment variables.");
}
console.log(`Using user: ${user} to connect to database.`);

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  schemaFilter: ["public"],
  dbCredentials: {
    host: sqlHost,
    port: process.env.SQL_PORT ? Number(process.env.SQL_PORT) : undefined,
    user: user,
    password: password,
    database: sqlDbName,
    ssl: sqlSsl(process.env.SQL_SSL),
  },
  verbose: true,
});
