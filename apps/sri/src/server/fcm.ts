/** Firebase Cloud Messaging sender. Needs FIREBASE_SERVICE_ACCOUNT_JSON (service-account key); without it push is simply off. */
import { initializeApp, getApps, cert, getApp } from "firebase-admin/app";
import { getMessaging } from "firebase-admin/messaging";
import type { PushSender } from "./push.ts";
import { parseServiceAccount } from "./serviceAccount.ts";

const BAD = new Set(["messaging/registration-token-not-registered", "messaging/invalid-registration-token", "messaging/invalid-argument"]);

export function createFcmSender(raw: string | undefined): PushSender | null {
  const sa = parseServiceAccount(raw);
  if (!sa) return null;
  const app = getApps().find((a) => a.name === "fcm") ?? initializeApp({ credential: cert(sa as any) }, "fcm");
  const messaging = getMessaging(getApp(app.name));
  return {
    async send(tokens, msg) {
      const r = await messaging.sendEachForMulticast({
        tokens,
        notification: { title: msg.title, body: msg.body },
        data: msg.data,
        android: { priority: "high" },
      });
      const invalidTokens: string[] = [];
      r.responses.forEach((x, i) => { if (!x.success && x.error && BAD.has(x.error.code)) invalidTokens.push(tokens[i]); });
      return { invalidTokens };
    },
  };
}
