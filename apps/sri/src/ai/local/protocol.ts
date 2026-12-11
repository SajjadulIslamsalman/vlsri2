/** Chat message shape shared by the prompt builder and the on-device engine (nativeLlm.ts). */
export type ChatMsg = { role: "system" | "user" | "assistant"; content: string };
