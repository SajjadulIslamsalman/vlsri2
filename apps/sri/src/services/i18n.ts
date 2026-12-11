/**
 * Bengali / English choice for the whole app.
 *
 * Only talk-heavy text is translated: explanations, notes, disclaimers, empty states, messages. Names of tools and
 * trading terms (Scanner, Order Block, FVG, ATR, RSI, Stop Loss, ...) and every number stay in English on purpose.
 * Translation is a pure lookup (no network, no AI) so it is exact and free; text without an entry simply stays English.
 * The AI answers (chat, explanations, screenshot reading) are asked to reply in the chosen language separately.
 */
export type Lang = "en" | "bn";
const KEY = "sri_lang";

export function getLang(): Lang {
  try { return localStorage.getItem(KEY) === "bn" ? "bn" : "en"; } catch { return "en"; }
}
export function setLang(l: Lang) {
  try { localStorage.setItem(KEY, l); } catch { /* private mode: applies for this session only */ }
  memory = l;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("sri:lang", { detail: l }));
}
let memory: Lang | null = null;
export const currentLang = (): Lang => memory ?? getLang();

/** Sentence the AI must obey when the user chose Bengali. Empty for English (the model then mirrors the question's language). */
export function languageInstruction(l: Lang): string {
  return l === "bn"
    ? "Reply in Bengali (বাংলা script). Keep trading terms (order block, FVG, ATR, RSI, stop loss, take profit, BUY, SELL and similar), asset names, tool names and ALL numbers exactly as in English. Short, simple sentences."
    : "";
}

/** Whole-text matches (after trimming). */
const EXACT: Record<string, string> = {
  "The AI engine could not start this model on this phone, usually because the phone is short of free memory. Close other apps, or choose the Light model.": "এই ফোনে AI ইঞ্জিন মডেলটি চালু করতে পারেনি, সাধারণত ফোনের ফ্রি মেমরি কম বলে। অন্য অ্যাপ বন্ধ করুন, অথবা Light মডেল বেছে নিন।",
  "Something went wrong": "কিছু একটা সমস্যা হয়েছে",
  "This screen hit an unexpected problem. Your signals and settings are still on this phone.": "এই স্ক্রিনে একটা অপ্রত্যাশিত সমস্যা হয়েছে। আপনার সিগন্যাল ও সেটিংস এই ফোনেই আছে।",
  "Reload app": "অ্যাপ রিলোড করুন",
  "Reset screen and reload": "স্ক্রিন রিসেট করে রিলোড",
  "Try again": "আবার চেষ্টা করুন",
  "The engine has no trade plan right now.": "ইঞ্জিনের এখন কোনো ট্রেড প্ল্যান নেই।",
  "No signals yet": "এখনও কোনো সিগন্যাল নেই",
  "Your signals and their real results, your account, SRI AI and support, all in one place.": "আপনার সিগন্যাল ও তার আসল ফল, অ্যাকাউন্ট, SRI AI ও সাপোর্ট, সব এক জায়গায়।",
  "Tap to log in": "লগইন করতে চাপুন",
  "Guest": "অতিথি",
  "Log in": "লগইন",
  "Create account": "অ্যাকাউন্ট খুলুন",
  "Forgot password?": "পাসওয়ার্ড ভুলে গেছেন?",
  "Log out": "লগআউট",
  "Retry": "আবার চেষ্টা",
  "Support": "সাপোর্ট",
  "Language": "ভাষা",
  "Open signals": "চলমান সিগন্যাল",
  "Win rate": "জয়ের হার",
  "Total result": "মোট ফল",
  "Account balance": "অ্যাকাউন্ট ব্যালেন্স",
  "Waiting for stop or target": "স্টপ বা টার্গেটের অপেক্ষায়",
  "In multiples of risk (R)": "ঝুঁকির গুণিতকে (R)",
  "Add a signal": "সিগন্যাল যোগ করুন",
  "Log a signal manually": "নিজে সিগন্যাল লগ করুন",
  "Signal history": "সিগন্যালের ইতিহাস",
  "Signal log": "সিগন্যাল লগ",
  "Sign in": "সাইন ইন",
  "Please wait…": "অপেক্ষা করুন…",
  "or use email": "অথবা ইমেইল দিয়ে",
  "No engine report yet: open the Scanner first.": "এখনও ইঞ্জিনের রিপোর্ট নেই: আগে Scanner খুলুন।",
  "Preparing SRI AI…": "SRI AI তৈরি হচ্ছে…",
  "Generate a signal in the Scanner, or log one manually.": "Scanner থেকে সিগন্যাল তৈরি করুন, অথবা নিজে লগ করুন।",
  "Search anything: gold, bitcoin, EURUSD, forex, crypto…": "যেকোনো কিছু খুঁজুন: গোল্ড, বিটকয়েন, EURUSD, ফরেক্স, ক্রিপ্টো…",
  "Real-time non-repainting buy hold sell vectors": "রিয়েল-টাইম নন-রিপেইন্টিং বাই / হোল্ড / সেল দিক",
  "Decrypted liquidities, retail crowd ratio trackers, and advanced system-wide bias matrices.": "বাজারের তারল্য, রিটেইল ট্রেডারদের অনুপাত ও সামগ্রিক বায়াসের সারাংশ।",
  "Open signals are checked against real closed candles every minute.": "চলমান সিগন্যাল প্রতি মিনিটে আসল ক্লোজড ক্যান্ডেলের সাথে মিলিয়ে দেখা হয়।",
};

/** Sentences that may sit inside a longer text (matched as substrings, longest first). */
const PHRASES: Array<[string, string]> = [
  ["Toggle multiple timeframes simultaneously for multi-confluence checks.", "একসাথে একাধিক টাইমফ্রেম বেছে নিয়ে মাল্টি-কনফ্লুয়েন্স যাচাই করুন।"],
  ["Toggle system controllers or select/search from the 100 strategy parameter list to load confluences straight into live terminal calculations.", "১০০টি স্ট্র্যাটেজির তালিকা থেকে বেছে নিন বা খুঁজুন; নির্বাচিতগুলো সরাসরি লাইভ হিসাবে যুক্ত হবে।"],
  ["* Bid/ask are drawn around the last price with an assumed typical spread; this source has no order book.", "* এই সোর্সে অর্ডার বুক নেই, তাই বিড/আস্ক শেষ দামের চারপাশে ধরে নেওয়া সাধারণ স্প্রেড দিয়ে আঁকা।"],
  ["Choose how the same engine plan is entered: immediately at the real price, or as a pending limit order at the zone.", "একই ইঞ্জিন-প্ল্যানে কীভাবে ঢুকবেন বেছে নিন: আসল দামে সঙ্গে সঙ্গে, অথবা জোনে পেন্ডিং লিমিট অর্ডারে।"],
  ["Run the analysis on closed candles, then log the plan to your journal.", "ক্লোজড ক্যান্ডেলে বিশ্লেষণ চালান, তারপর প্ল্যানটি জার্নালে লগ করুন।"],
  ["TRADE STYLE STRATEGY PRESET (sets the analysis timeframe)", "ট্রেড স্টাইল প্রিসেট (বিশ্লেষণের টাইমফ্রেম ঠিক করে)"],
  ["Spreads widen and candles spike around releases. A signal now is less reliable; waiting for the candle to close after the release is safer.", "নিউজ প্রকাশের সময় স্প্রেড বাড়ে ও ক্যান্ডেল হঠাৎ লাফায়। এখনকার সিগন্যাল কম নির্ভরযোগ্য; প্রকাশের পর ক্যান্ডেল ক্লোজ হওয়া পর্যন্ত অপেক্ষা করা নিরাপদ।"],
  ["Spreads widen around releases.", "নিউজ প্রকাশের সময় স্প্রেড বাড়ে।"],
  ["Context only: the signal itself is computed from closed candles; online text does not prove profitability.", "শুধু প্রসঙ্গের জন্য: সিগন্যাল নিজে ক্লোজড ক্যান্ডেল থেকে হিসাব হয়; অনলাইনের লেখা লাভজনক হওয়ার প্রমাণ নয়।"],
  ["Closed candles only · same data gives the same answer · not a profit probability", "শুধু ক্লোজড ক্যান্ডেল · একই ডেটায় একই উত্তর · লাভের সম্ভাবনা নয়"],
  ["Analyse headline tone with SRI AI (on this device)", "SRI AI দিয়ে শিরোনামের সুর বিশ্লেষণ করুন"],
  ["tone is not a price forecast, headlines are not investment advice", "সুর দামের পূর্বাভাস নয়, শিরোনাম বিনিয়োগ পরামর্শ নয়"],
  ["reference only, may differ from the engine data", "শুধু রেফারেন্স, ইঞ্জিনের ডেটার সাথে ভিন্ন হতে পারে"],
  ["Futures price stands in for the spot price; levels can differ from your broker", "স্পট দামের বদলে ফিউচার্স দাম ব্যবহার হয়েছে; আপনার ব্রোকারের লেভেল ভিন্ন হতে পারে"],
  ["Every dial is measured from a public data source (volume, VIX / crypto fear & greed, Binance or CFTC positioning, real candles) and shows N/A when its source is unreachable. Weekly CFTC data is dated and slower than the price. This describes the market; it is not a forecast.", "প্রতিটি মিটার প্রকাশ্য ডেটা সোর্স (ভলিউম, VIX / ক্রিপ্টো ফিয়ার অ্যান্ড গ্রিড, Binance বা CFTC পজিশনিং, আসল ক্যান্ডেল) থেকে মাপা হয়; সোর্স না পেলে N/A দেখায়। সাপ্তাহিক CFTC ডেটা তারিখযুক্ত ও দামের চেয়ে ধীর। এটা বাজারের বর্ণনা, পূর্বাভাস নয়।"],
  ["I am your **Institutional Co-Pilot** specialized in trading systems. I have complete read-access into your active scanner parameters and charts.", "আমি আপনার **Institutional Co-Pilot**, ট্রেডিং সিস্টেমে দক্ষ। আপনার চালু স্ক্যানারের সেটিংস ও চার্ট আমি পড়তে পারি।"],
  ["**Non-Repainting Rule Active:** I evaluate structural shifts strictly using closed bodily candles.", "**নন-রিপেইন্টিং নিয়ম চালু:** আমি শুধু ক্লোজড ক্যান্ডেল দিয়ে স্ট্রাকচারের পরিবর্তন বিচার করি।"],
  ["**Smart Voice Activation Enabled:** Tap the microphone icon below to execute hands-free commands.", "**ভয়েস চালু:** হাত না লাগিয়ে কমান্ড দিতে নিচের মাইক্রোফোন আইকনে চাপুন।"],
  ["**Google Search Integrated:** Connected to live online search to check scanner signals and live news.", "**ওয়েব সার্চ যুক্ত:** স্ক্যানারের সিগন্যাল ও লাইভ নিউজ যাচাই করতে অনলাইনে খুঁজতে পারি।"],
  ["Illustration: assumes 1% of capital risked per trade.", "উদাহরণ: প্রতি ট্রেডে মূলধনের ১% ঝুঁকি ধরা হয়েছে।"],
  ["Open signals are checked against real closed candles every minute. A limit entry must be touched first; if one candle touches both stop and target, the stop counts.", "চলমান সিগন্যাল প্রতি মিনিটে আসল ক্লোজড ক্যান্ডেলের সাথে মিলিয়ে দেখা হয়। লিমিট এন্ট্রি আগে ছুঁতে হবে; একই ক্যান্ডেল স্টপ ও টার্গেট দুটোই ছুঁলে স্টপ ধরা হয়।"],
  ["Real economic calendar and real headlines. Risk scores are rule-based from real data, not AI guesses.", "আসল অর্থনৈতিক ক্যালেন্ডার ও আসল শিরোনাম। ঝুঁকির স্কোর আসল ডেটা থেকে নিয়মভিত্তিক, AI-এর আন্দাজ নয়।"],
  ["A risk score, not a probability.", "এটা ঝুঁকির স্কোর, সম্ভাবনা নয়।"],
  ["Trade news spikes with limit pending orders only. Market orders during a rapid news wick increase slippage.", "নিউজের লাফে শুধু লিমিট পেন্ডিং অর্ডারে ট্রেড করুন। দ্রুত নিউজ-উইকের সময় মার্কেট অর্ডারে স্লিপেজ বাড়ে।"],
  ["Tap a group to see its strategies. Use the ☑ box on the right to include or exclude the whole group from the consensus below.", "গ্রুপে চাপলে তার স্ট্র্যাটেজি দেখা যায়। ডানের ☑ বক্সে পুরো গ্রুপকে নিচের কনসেনসাসে যুক্ত বা বাদ দিন।"],
  ["A vote count on closed candles, not a win probability.", "ক্লোজড ক্যান্ডেলের ভোট গণনা, জয়ের সম্ভাবনা নয়।"],
  ["Your journal stays on this device. Sign in to sync it to your account and use it on any phone.", "আপনার জার্নাল এই ডিভাইসেই থাকে। অ্যাকাউন্টে সিঙ্ক করে যেকোনো ফোনে ব্যবহার করতে সাইন ইন করুন।"],
  ["Ask questions, share setups and get help from other traders and the founder.", "প্রশ্ন করুন, সেটআপ শেয়ার করুন, অন্য ট্রেডার ও প্রতিষ্ঠাতার কাছ থেকে সাহায্য নিন।"],
  ["SRI AI is getting ready. It starts by itself after you log in; ask again in a moment.", "SRI AI তৈরি হচ্ছে। লগইনের পর এটা নিজে চালু হয়; একটু পরে আবার জিজ্ঞেস করুন।"],
];

/** Sentences with numbers inside (the engine writes them). */
const PATTERNS: Array<[RegExp, (m: RegExpExecArray) => string]> = [
  [/How can I assist your order block evaluations on \*\*(\w+)\*\* today\?/g, (m) => `আজ **${m[1]}**-এর order block বিশ্লেষণে কীভাবে সাহায্য করতে পারি?`],
  [/Nearest (bullish|bearish) fair value gap is ([\d.]+) ATR away \(limit ([\d.]+)\): wait for price to approach it/g,
    (m) => `সবচেয়ে কাছের ${m[1] === "bullish" ? "বুলিশ" : "বেয়ারিশ"} FVG ${m[2]} ATR দূরে (সীমা ${m[3]}): দাম কাছে আসা পর্যন্ত অপেক্ষা করুন`],
  [/Structure trend is up \(last close-break was above a swing high\)/g, () => "স্ট্রাকচার ট্রেন্ড ঊর্ধ্বমুখী (শেষ ক্লোজ-ব্রেক সুইং হাইয়ের উপরে ছিল)"],
  [/Structure trend is down \(last close-break was below a swing low\)/g, () => "স্ট্রাকচার ট্রেন্ড নিম্নমুখী (শেষ ক্লোজ-ব্রেক সুইং লোয়ের নিচে ছিল)"],
  [/RSI\(14\) is overbought \(([\d.]+)\): long entries are late \/ stretched/g, (m) => `RSI(14) ওভারবট (${m[1]}): লং এন্ট্রি দেরিতে / টানটান অবস্থায়`],
  [/RSI\(14\) is oversold \(([\d.]+)\): short entries are late \/ stretched/g, (m) => `RSI(14) ওভারসোল্ড (${m[1]}): শর্ট এন্ট্রি দেরিতে / টানটান অবস্থায়`],
  [/Of (\d+) computable strategies (\d+) say BUY and (\d+) say SELL \(needs a lead of (\d+)\)/g, (m) => `${m[1]}টি হিসাবযোগ্য স্ট্র্যাটেজির মধ্যে ${m[2]}টি BUY ও ${m[3]}টি SELL বলছে (এগিয়ে থাকতে হবে ${m[4]})`],
  [/Counted over the last (\d+) real (\w+) candles \(range > ([\d.]+)× recent average\)\./g, (m) => `শেষ ${m[1]}টি আসল ${m[2]} ক্যান্ডেলে গোনা (রেঞ্জ > সাম্প্রতিক গড়ের ${m[3]} গুণ)।`],
  [/\(ATR percentile ÷ 2\)/g, () => "(ATR পার্সেন্টাইল ÷ ২)"],
  [/Rule: avoid fresh market-order entries just before the release; use limit orders and expect slippage\./g, () => "নিয়ম: নিউজ প্রকাশের ঠিক আগে নতুন মার্কেট-অর্ডার এন্ট্রি এড়ান; লিমিট অর্ডার ব্যবহার করুন ও স্লিপেজ ধরে নিন।"],
  [/Next high-impact event:/g, () => "পরবর্তী হাই-ইমপ্যাক্ট ইভেন্ট:"],
  [/was released within the last 2 hours, so volatility may still be elevated\./g, () => "গত ২ ঘণ্টার মধ্যে প্রকাশ হয়েছে, তাই অস্থিরতা এখনও বেশি থাকতে পারে।"],
  [/High-impact news in (\d+) min/g, (m) => `${m[1]} মিনিটে হাই-ইমপ্যাক্ট নিউজ`],
];

const phrasesSorted = [...PHRASES].sort((a, b) => b[0].length - a[0].length);

/** English -> Bengali. Returns the input unchanged when nothing matches or the language is English. */
export function translate(text: string, lang: Lang): string {
  if (lang !== "bn" || !text) return text;
  const trimmed = text.trim();
  if (!trimmed) return text;
  const lead = text.slice(0, text.indexOf(trimmed));
  const tail = text.slice(lead.length + trimmed.length);
  const exact = EXACT[trimmed];
  if (exact) return lead + exact + tail;
  let out = trimmed;
  for (const [en, bn] of phrasesSorted) if (out.includes(en)) out = out.split(en).join(bn);
  for (const [re, f] of PATTERNS) out = out.replace(re, (...a) => f(a as unknown as RegExpExecArray));
  return out === trimmed ? text : lead + out + tail;
}
