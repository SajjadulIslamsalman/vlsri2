/**
 * SQL_SSL -> the `ssl` option of the pg Pool and of drizzle-kit.
 * Off by default, so a database that already works without SSL keeps working. Managed databases that are reached over the
 * internet usually require it:
 *   SQL_SSL=true       encrypted and the server certificate is verified
 *   SQL_SSL=no-verify  encrypted, certificate not verified (for providers whose certificate chain Node does not know)
 */
export type SqlSsl = false | { rejectUnauthorized: boolean };

export function sqlSsl(raw: string | undefined): SqlSsl {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "no-verify" || v === "no_verify" || v === "insecure") return { rejectUnauthorized: false };
  if (["true", "on", "1", "yes", "require", "verify", "verify-full"].includes(v)) return { rejectUnauthorized: true };
  return false;
}
