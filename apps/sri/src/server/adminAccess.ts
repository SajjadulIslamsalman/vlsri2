/**
 * Admin rule used by the admin-only routes: the signed-in user's e-mail must be VERIFIED and listed in ADMIN_EMAILS
 * (comma separated, case-insensitive). With no ADMIN_EMAILS configured nobody is an admin.
 */
export function parseAdminEmails(raw: string | undefined): string[] {
  return (raw || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

export function isAdminUser(
  user: { email?: string | null; email_verified?: boolean } | null | undefined,
  admins: readonly string[],
): boolean {
  if (!user || admins.length === 0) return false;
  if (user.email_verified !== true) return false;
  const email = String(user.email || "").toLowerCase();
  return email !== "" && admins.includes(email);
}
