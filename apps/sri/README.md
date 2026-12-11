# SRI AI Quant Terminal (built on VelaWorkspace)

A TradingView-style terminal. The chart, drawing tools, indicators, layouts and mobile UI are **Vela, unmodified**
(`/src` is untouched). Everything SRI adds goes through Vela's public plugin API: side panels, a topbar action,
two attachments, one data provider and a locale pack.

```
Vela chart + toolbars  ──────────────  untouched
  └─ sidebar / mobile "More" menu
       ├─ SRI AI              Chat grounded in live candles, calendar and news (+ your own risk/journal numbers)
       │                      Voice: Gemini Live orb, Bengali + English, observe-only, "Allow?" bar for opening other apps
       │                      On this phone: the on-device model (installed Android app only)
       ├─ Market Sentiment    bias and strength from closed candles, measured fear / retail / COT / volume feeds,
       │                      headline tone from a small model that runs on your device
       ├─ News & Calendar     calendar (impact, forecast/previous, what usually moves) · headlines ·
       │                      Macro forecaster (spike-risk score from the real calendar + real candle volatility)
       ├─ Risk & Rules        Today (go / careful / no-go), Plan (size, simulation), Rules, Funded-account reader
       ├─ Trade Journal       log trades, auto-resolve vs real candles (TP/SL/entry alerts), R stats, CSV, cloud backup
       └─ My Desk             SRI sign-in (Firebase) + profile photo, alerts, language (English / বাংলা), own Gemini key,
                              floating AI bubble switch, on-device AI, policy
  first run: welcome screen (language, Google / email, or explore without an account) · password-reset link page
  topbar: Account button · data provider "SRI Markets" (gold, silver, FX) next to Vela's Binance/Coinbase/Hyperliquid
  floating AI bubble: drag it anywhere over the chart, tap to open SRI AI (switch in My Desk -> AI)
  background: news and headline alerts, journal watch + push registration (installed Android app)
```

## Run it

```bash
npm install                       # at the repo root (workspaces). If your network blocks the onnxruntime CUDA
                                  # download, add:  --onnxruntime-node-install-cuda=skip
cp apps/sri/.env.example apps/sri/.env       # then fill GEMINI_API_KEY etc. (all optional)
npm run sri                       # http://localhost:3000  (server + Vite dev middleware)
```

* **No internet / no keys?** `SRI_DEMO_DATA=1 npm run sri` runs on synthetic candles, calendar and news. A permanent
  **DEMO DATA** badge shows in the UI. It is off by default and must never be used for trading.
* **AI chat** needs `ENABLE_CLOUD_AI=true` and `GEMINI_API_KEY` on the server. Without them the panel says so plainly.
* **Login** uses SRI's Firebase project (`firebase-applet-config.json`, `firestore.rules`). Restrict the web API key to
  your domains in Google Cloud. The key is public by design, but unrestricted keys can be abused.
* Production: `npm run build -w @sri/terminal && npm run start -w @sri/terminal`.
* Checks: `npm run typecheck -w @sri/terminal` · `npm test -w @sri/terminal`. The typecheck reads Vela's built
  declarations (`/dist`), which the root `npm install` creates through its `prepare` script (or run `npm run build`
  at the root). The dev server and `vite build` import Vela straight from `/src` and need no library build.

## What was left out on purpose

* **The whole Scanner** (live feed, screenshot reader, setup signals, 100-strategy configurator): code, tests and the
  routes `analyze-charts`, `analyze-live-scanner`, `strategy-config`, `verify-signal-search` are removed.
* No SRI chart, engine overlays, trade plans or Kronos on the Vela chart. The chart is Vela as it was.
  (The rules engine still runs on the server: it reads the market for Sentiment and grounds the AI.)

## Verified here, and what is not

* Typecheck is clean, all unit tests pass, `vite build` works, and every panel was opened in headless Chromium
  (desktop, mobile, Bengali, first-run welcome). Vela's own `src/`, `test/`, `docs/`, `packages/` are byte-identical
  to the original zip.
* **Needs a real device or real keys to confirm** (the sandbox this was built in has no microphone, no Android
  SDK, and cannot reach Firebase, Gemini, Yahoo or Hugging Face): live market data, Google/email sign-in and journal
  backup, AI chat and the voice agent end to end, the on-device model and push (native Android plugins), the headline-tone
  model download. Their logic is the original SRI code (the agent alone has 134 unit tests); what is new is the UI
  around it, checked in the states that need no network (no key, connection lost, not supported on web).
* **Android APK was not built.** `capacitor.config.ts`, `android-native/`, `android-config/` and the workflows are
  carried over from SRI and their tests pass. GitHub only runs workflows from the repository root: move
  `apps/sri/.github/workflows/*` there and set `working-directory: apps/sri` before using them.
* Not ported: the on-device **Model Hub** (searching Hugging Face for other models). The three built-in tiers are there.
* Debug aid: `localStorage.sri_debug = '1'` exposes `window.__sri` (auth/asset/lang stores) so signed-in screens can be
  exercised without a real login. Off by default.

## Layout of this folder

```
src/terminal/        the new front-end (plugin.ts registers everything; main.ts boots VelaWorkspace)
  panels/            ai · voiceView · sentiment · news · risk · journal · desk · welcome
  state/             auth (Firebase) · session (api + config) · journal (auto-resolve + backup) · risk · events ·
                     background (alerts, push) · voice · localAi · tone · market
  provider/          SriProvider (Vela DataProvider over /api/ohlc)
  i18n/bn.ts         Bengali for Vela's own chrome (268 messages; the rest falls back to English per message)
src/{engine,server,services,agent,ai,data,db,utils}   SRI logic, unchanged except for the Scanner removal
server.ts            Express API (+ Vite middleware in dev, dist/ in production)
```

Add your own panel in ten lines (`src/terminal/plugin.ts`):

```ts
registerSidePanel({ id: 'my.panel', title: 'Mine', icon: 'sri-news', placement: 'column', width: 380,
  mount: (ctx, body) => { body.textContent = ctx.symbol; return { destroy() {} }; } });
```

## License

Vela is Apache-2.0 **plus its NOTICE**: charts must keep a visible Vela attribution (or show one elsewhere on the same
screen). Keep `LICENSE` and `NOTICE` with any distribution. SRI's own code keeps the licence of its original project.

---

## বাংলা সারাংশ

* চার্ট, ড্রয়িং, ইন্ডিকেটর, লেআউট, মোবাইল UI সব **Vela যেমন ছিল তেমন**। SRI-র ফিচার সব প্যানেল হিসেবে সাইডবারে (মোবাইলে "More" মেনুতে)।
* প্যানেল: SRI AI (চ্যাট + ভয়েস + ফোনেই চলা AI), মার্কেট সেন্টিমেন্ট (হেডলাইনের সুরসহ), নিউজ ও ক্যালেন্ডার (+ ম্যাক্রো ফোরকাস্টার), রিস্ক ও রুলস, ট্রেড জার্নাল, মাই ডেস্ক (প্রোফাইল ছবিসহ)।
* চার্টের ওপর ভাসমান AI বাবল: টেনে যেখানে খুশি রাখুন, ট্যাপ করলে SRI AI খোলে (My Desk → AI থেকে বন্ধ করা যায়)।
* প্রথমবার খুললে ওয়েলকাম স্ক্রিন: ভাষা, Google বা ইমেইল, অথবা অ্যাকাউন্ট ছাড়াই ঘুরে দেখুন।
* ভাষা: My Desk → Alerts থেকে English / বাংলা। Vela-র টপবার, মেনু, অবজেক্ট ট্রি, সেটিংসও বাংলা হয় (২৬৮টি মেসেজ, বাকিটা ইংরেজিতে)।
* স্ক্যানার সম্পূর্ণ বাদ। চার্টে SRI-র কোনো ওভারলে নেই।
* ইন্টারনেট ছাড়া দেখতে: `SRI_DEMO_DATA=1 npm run sri` (ডেটা নকল, স্ক্রিনে DEMO DATA ব্যাজ থাকে)।
* আপনার মেশিনে যাচাই লাগবে: লাইভ ডেটা, লগইন, AI চ্যাট, ভয়েস (মাইক + Gemini), Android-এর অন-ডিভাইস AI ও পুশ। Android APK এখানে বানানো হয়নি।
