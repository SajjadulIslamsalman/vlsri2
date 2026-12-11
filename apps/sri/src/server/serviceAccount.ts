/** Reads a Firebase service-account key from raw JSON or base64 JSON. */
export function parseServiceAccount(raw: string | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8"));
    return j && typeof j.client_email === "string" && typeof j.private_key === "string" ? j : null;
  } catch { return null; }
}
