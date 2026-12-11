/**
 * Funded-account (prop firm) rules reader, run from the phone.
 *
 * Same job as the server's POST /api/rules/read: fetch the page the user pasted, hand its TEXT to Gemini as data, and clean
 * the reply field by field. The reading and cleaning code is shared with the server (src/server/ruleReader.ts); only the
 * transport differs. The phone fetches the page with its native HTTP stack and talks to Google with the user's OWN free
 * key (kept on the device), so no server is needed.
 *
 * Safety is the same where it matters: https only, no passwords in the link, no "localhost", no literal private
 * addresses, at most 3 redirects' worth of work, text pages only, size-capped, the page text is only data for the model,
 * and the model's reply is validated number by number. (There is no DNS lookup inside the app, so a *name* that points at
 * the user's own home network is not caught here; that is the user's own phone and network, not a shared server.)
 */
import { errorMessage, type Transport } from "../server/net.ts";
import { readFundedRules, type PageDeps } from "../server/ruleReader.ts";
import { parseOwnGeminiKey } from "../server/visionAccess.ts";

export const GEMINI_RULES_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent";

export interface RulesAnswer {
  status: number;
  body: unknown;
}

class GeminiHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function askGemini(transport: Transport, key: string, system: string, userText: string, fast: boolean): Promise<string> {
  const res = await transport({
    url: GEMINI_RULES_URL,
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    json: {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: userText }] }],
      generationConfig: { temperature: 0, responseMimeType: "application/json", ...(fast ? { maxOutputTokens: 6000, thinkingConfig: { thinkingBudget: 0 } } : {}) },
    },
    timeoutMs: 60_000,
  });
  let body: any = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw new GeminiHttpError(res.status, String(body?.error?.message ?? `HTTP ${res.status}`).slice(0, 200));
  const text = (body?.candidates?.[0]?.content?.parts ?? []).map((p: any) => (typeof p?.text === "string" ? p.text : "")).join("");
  if (!text.trim()) throw new Error("empty reply");
  return text;
}

/** The server tries a fast (no "thinking") call first and a plain call if that fails; so does the phone. */
async function ask(transport: Transport, key: string, system: string, userText: string): Promise<string> {
  try {
    return await askGemini(transport, key, system, userText, true);
  } catch {
    try {
      return await askGemini(transport, key, system, userText, false);
    } catch (e) {
      const status = e instanceof GeminiHttpError ? e.status : 0;
      if (status === 401 || status === 403 || (status === 400 && /API key|API_KEY|invalid/i.test(errorMessage(e)))) {
        throw new Error("Google did not accept this GEMINI_API_KEY. Check it in My Desk → SRI AI.");
      }
      if (status === 429) throw new Error("Google said this key's free limit is used up for now. Try again in a minute.");
      throw new Error("The AI service did not answer. Try again in a minute.");
    }
  }
}

/** A hostname is assumed public (no DNS inside the app); literal private addresses and "localhost" are still refused by the shared checks. */
const PUBLIC_PLACEHOLDER_IP = "1.1.1.1";

export async function readRulesLocal(deps: { transport: Transport }, input: unknown, rawKey: unknown): Promise<RulesAnswer> {
  const key = parseOwnGeminiKey(rawKey);
  if (!key) {
    return { status: 400, body: { success: false, needKey: true, error: "Reading a website needs your free GEMINI_API_KEY. Save it in My Desk → SRI AI." } };
  }
  const url = typeof (input as { url?: unknown } | null)?.url === "string" ? String((input as { url: string }).url) : "";

  const fetchPage: PageDeps["fetch"] = async (pageUrl, init) => {
    const r = await deps.transport({ url: pageUrl, headers: init.headers, timeoutMs: 12_000 });
    // the native HTTP stack follows redirects by itself and does not expose headers: the shared code copes with both
    return { status: r.status, headers: { get: () => null }, text: () => r.text() };
  };

  try {
    const out = await readFundedRules(url, {
      lookup: async () => [PUBLIC_PLACEHOLDER_IP],
      fetch: fetchPage,
      ask: (system, userText) => ask(deps.transport, key, system, userText),
    });
    return { status: 200, body: { success: true, ...out } };
  } catch (e) {
    // these messages are written for the user (see ruleReader.ts); anything unexpected is shown generically
    const m = e instanceof Error ? e.message : "";
    const safe = /^(That |Only |The |Use |No |Google |Reading )/.test(m) && m.length < 400;
    return {
      status: 200,
      body: { success: false, error: safe ? m : "The website could not be read. Nothing was made up. Try another page of the site or enter the numbers by hand." },
    };
  }
}

