// Panel styling. Everything reads Vela's design tokens (--vela-*) with a literal fallback, so the
// panels follow whichever theme the chart is in (dark, light, or a custom one) and look native
// next to Vela's own chrome. Brand colour appears only on SRI-specific marks (--sri-brand).
const CSS = `
.sri{--sri-brand:#36f0ca;display:flex;flex-direction:column;gap:12px;padding:12px;min-height:100%;box-sizing:border-box;
  color:var(--vela-fg,#d1d4dc);font:13px/1.45 var(--vela-font,system-ui,-apple-system,"Segoe UI",sans-serif);font-variant-numeric:tabular-nums}
.sri *,.sri *::before,.sri *::after{box-sizing:border-box}
.sri h3{margin:0;font-size:11px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:var(--vela-fg-muted,#868a96)}
.sri p{margin:0}
.sri button,.sri input,.sri select,.sri textarea{font:inherit;color:inherit}
.sri-hero{display:flex;align-items:center;gap:10px;padding:2px 0 4px}
.sri-hero .mark{width:30px;height:30px;border-radius:9px;display:grid;place-items:center;color:#04130f;background:linear-gradient(135deg,var(--sri-brand),#7cf7e0);flex:none}
.sri-hero .mark svg{width:18px;height:18px}
.sri-hero b{display:block;font-size:14px;color:var(--vela-fg-bright,#f0f3fa);letter-spacing:.01em}
.sri-hero small{display:block;color:var(--vela-fg-muted,#868a96);font-size:11.5px}
.sri-seg{display:flex;gap:2px;padding:2px;border-radius:9px;background:var(--vela-surface-sunken,#0f121a);border:1px solid var(--vela-border-soft,#262b38)}
.sri-seg button{flex:1;border:0;background:transparent;color:var(--vela-fg-muted,#868a96);font-size:12px;font-weight:600;padding:6px 8px;border-radius:7px;cursor:pointer;white-space:nowrap}
.sri-seg button:hover{color:var(--vela-fg,#d1d4dc)}
.sri-seg button[aria-pressed=true]{background:var(--vela-surface-elev,#232838);color:var(--vela-fg-bright,#f0f3fa);box-shadow:0 0 0 1px var(--vela-border,#2f3547) inset}
.sri-chips{display:flex;flex-wrap:wrap;gap:6px}
.sri-chip{border:1px solid var(--vela-border-soft,#262b38);background:transparent;color:var(--vela-fg-muted,#868a96);border-radius:999px;padding:4px 10px;font-size:11.5px;font-weight:600;cursor:pointer;white-space:nowrap}
.sri-chip:hover{color:var(--vela-fg,#d1d4dc);border-color:var(--vela-border,#2f3547)}
.sri-chip[aria-pressed=true]{border-color:var(--vela-accent,#2962ff);color:var(--vela-fg-bright,#f0f3fa);background:color-mix(in srgb,var(--vela-accent,#2962ff) 18%,transparent)}
.sri-card{border:1px solid var(--vela-border-soft,#262b38);background:var(--vela-surface-elev,#1c202c);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:8px}
.sri-card.pad0{padding:0;gap:0;overflow:hidden}
.sri-card.warn{border-color:color-mix(in srgb,#f5a524 55%,transparent);background:color-mix(in srgb,#f5a524 9%,var(--vela-surface-elev,#1c202c))}
.sri-card.bad{border-color:color-mix(in srgb,var(--vela-down,#f23645) 60%,transparent);background:color-mix(in srgb,var(--vela-down,#f23645) 10%,var(--vela-surface-elev,#1c202c))}
.sri-card.good{border-color:color-mix(in srgb,var(--vela-up,#089981) 55%,transparent);background:color-mix(in srgb,var(--vela-up,#089981) 9%,var(--vela-surface-elev,#1c202c))}
.sri-row{display:flex;align-items:center;gap:8px;min-width:0}
.sri-wrap{flex-wrap:wrap}
.sri-between{justify-content:space-between}
.sri-grow{flex:1;min-width:0}
.sri-col{display:flex;flex-direction:column;gap:8px}
.sri-grid2{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.sri-muted{color:var(--vela-fg-muted,#868a96)}.sri-faint{color:var(--vela-fg-faint,#5d6171)}
.sri-bright{color:var(--vela-fg-bright,#f0f3fa)}
.sri-up{color:var(--vela-up,#089981)}.sri-down{color:var(--vela-down,#f23645)}.sri-warn{color:#f5a524}
.sri-small{font-size:11.5px}.sri-tiny{font-size:10.5px}
.sri-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.sri-trunc{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sri-kv{display:grid;grid-template-columns:1fr auto;gap:5px 12px;margin:0;font-size:12.5px}
.sri-kv dt{color:var(--vela-fg-muted,#868a96)}.sri-kv dd{margin:0;text-align:right;font-weight:600;color:var(--vela-fg-bright,#f0f3fa)}
.sri-badge{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;font-size:10.5px;font-weight:700;letter-spacing:.03em;border:1px solid var(--vela-border-soft,#262b38);color:var(--vela-fg-muted,#868a96);white-space:nowrap}
.sri-badge.up{color:var(--vela-up,#089981);border-color:color-mix(in srgb,var(--vela-up,#089981) 45%,transparent)}
.sri-badge.down{color:var(--vela-down,#f23645);border-color:color-mix(in srgb,var(--vela-down,#f23645) 45%,transparent)}
.sri-badge.warn{color:#f5a524;border-color:color-mix(in srgb,#f5a524 45%,transparent)}
.sri-badge.brand{color:var(--sri-brand);border-color:color-mix(in srgb,var(--sri-brand) 45%,transparent)}
.sri-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid var(--vela-border,#2f3547);background:var(--vela-surface-elev,#232838);color:var(--vela-fg-bright,#f0f3fa);border-radius:8px;padding:7px 12px;font-size:12.5px;font-weight:600;cursor:pointer}
.sri-btn:hover{background:var(--vela-hover,#2a3042)}
.sri-btn:disabled{opacity:.5;cursor:not-allowed}
.sri-btn.primary{background:var(--vela-accent,#2962ff);border-color:transparent;color:var(--vela-fg-on-fill,#fff)}
.sri-btn.primary:hover{filter:brightness(1.1)}
.sri-btn.ghost{background:transparent}
.sri-btn.danger{color:var(--vela-down,#f23645);border-color:color-mix(in srgb,var(--vela-down,#f23645) 50%,transparent);background:transparent}
.sri-btn.block{width:100%}
.sri-btn.sm{padding:4px 9px;font-size:11.5px;border-radius:7px}
.sri-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.sri-field>span{font-size:11px;font-weight:600;color:var(--vela-fg-muted,#868a96)}
.sri-input{width:100%;min-width:0;padding:7px 9px;border-radius:8px;border:1px solid var(--vela-border-strong,var(--vela-border,#2f3547));background:var(--vela-surface-sunken,#0f121a);color:var(--vela-fg-bright,#f0f3fa);outline:none}
.sri-input:focus{border-color:var(--vela-accent,#2962ff);box-shadow:0 0 0 3px color-mix(in srgb,var(--vela-accent,#2962ff) 22%,transparent)}
.sri-input::placeholder{color:var(--vela-fg-faint,#5d6171)}
select.sri-input{appearance:none;background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - 15px) 55%,calc(100% - 10px) 55%;background-size:5px 5px;background-repeat:no-repeat;padding-right:26px}
.sri-switch{position:relative;width:34px;height:20px;border-radius:999px;border:0;background:var(--vela-border-strong,#3a4052);cursor:pointer;flex:none;padding:0;transition:background .15s}
.sri-switch::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform .15s}
.sri-switch[aria-checked=true]{background:var(--vela-accent,#2962ff)}
.sri-switch[aria-checked=true]::after{transform:translateX(14px)}
.sri-empty{display:flex;flex-direction:column;align-items:center;gap:6px;padding:28px 12px;text-align:center;color:var(--vela-fg-muted,#868a96)}
.sri-empty b{color:var(--vela-fg,#d1d4dc);font-size:13px}
.sri-skel{border-radius:8px;background:linear-gradient(90deg,var(--vela-surface-elev,#1c202c),var(--vela-hover,#2a3042),var(--vela-surface-elev,#1c202c));background-size:200% 100%;animation:sri-shimmer 1.3s linear infinite;height:44px}
@keyframes sri-shimmer{to{background-position:-200% 0}}
.sri-sep{height:1px;background:var(--vela-border-soft,#262b38);margin:2px 0}
.sri-day{position:sticky;top:0;z-index:1;padding:6px 2px;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--vela-fg-muted,#868a96);background:var(--vela-surface,#161a25)}
.sri-ev{display:flex;flex-direction:column;border-radius:10px;border:1px solid var(--vela-border-soft,#262b38);background:var(--vela-surface-elev,#1c202c)}
.sri-ev.past{opacity:.55}.sri-ev.mine{box-shadow:inset 2px 0 0 var(--sri-brand)}
.sri-ev>button{display:flex;gap:10px;align-items:flex-start;width:100%;text-align:left;border:0;background:transparent;padding:9px 10px;cursor:pointer;color:inherit}
.sri-ev .t{width:44px;flex:none;text-align:center;line-height:1.25}
.sri-ev .t b{display:block;font-size:12px;color:var(--vela-fg-bright,#f0f3fa)}
.sri-ev .more{padding:0 10px 10px 64px;display:flex;flex-direction:column;gap:6px}
.sri-impact{display:inline-flex;align-items:flex-end;gap:2px;height:14px;flex:none}
.sri-impact i{width:3px;border-radius:1px;background:var(--vela-border-strong,#3a4052)}
.sri-impact.High i.on{background:var(--vela-down,#f23645)}.sri-impact.Medium i.on{background:#f5a524}.sri-impact.Low i.on{background:#e3c84f}
.sri-ccy{padding:1px 6px;border-radius:5px;border:1px solid var(--vela-border,#2f3547);font-size:10.5px;font-weight:800;color:var(--vela-fg-bright,#f0f3fa);background:var(--vela-surface-sunken,#0f121a);flex:none}
.sri-news{display:flex;flex-direction:column;gap:5px;padding:10px 12px;border-radius:10px;border:1px solid var(--vela-border-soft,#262b38);background:var(--vela-surface-elev,#1c202c);text-decoration:none;color:inherit}
.sri-news:hover{border-color:var(--vela-border,#2f3547)}
.sri-news b{font-size:13px;line-height:1.35;color:var(--vela-fg-bright,#f0f3fa);font-weight:600}
.sri-meter{height:6px;border-radius:999px;background:var(--vela-surface-sunken,#0f121a);overflow:hidden;border:1px solid var(--vela-border-soft,#262b38)}
.sri-meter>i{display:block;height:100%;border-radius:999px;background:var(--vela-accent,#2962ff);transition:width .3s}
.sri-meter.up>i{background:var(--vela-up,#089981)}.sri-meter.down>i{background:var(--vela-down,#f23645)}.sri-meter.warn>i{background:#f5a524}
.sri-stat{display:flex;flex-direction:column;gap:2px;padding:9px 10px;border-radius:10px;border:1px solid var(--vela-border-soft,#262b38);background:var(--vela-surface-elev,#1c202c)}
.sri-stat small{font-size:10.5px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:var(--vela-fg-muted,#868a96)}
.sri-stat b{font-size:17px;color:var(--vela-fg-bright,#f0f3fa)}
.sri-table{width:100%;border-collapse:collapse;font-size:12px}
.sri-table th{text-align:left;font-size:10.5px;letter-spacing:.05em;text-transform:uppercase;color:var(--vela-fg-muted,#868a96);padding:6px 8px;font-weight:700}
.sri-table td{padding:7px 8px;border-top:1px solid var(--vela-border-soft,#262b38)}
.sri-table td.r,.sri-table th.r{text-align:right}
.sri-demo{display:inline-flex;align-items:center;gap:6px;padding:2px 8px;border-radius:6px;background:#f5a524;color:#1a1200;font-size:10.5px;font-weight:800;letter-spacing:.06em}
.sri-toast-note{font-size:11.5px;color:var(--vela-fg-muted,#868a96)}
.sri-ai{height:100%;padding:0;gap:0}
.sri-ai-top{padding:10px 12px 6px;display:flex;flex-direction:column;gap:8px}
.sri-ai-chat{flex:1;min-height:0;display:flex;flex-direction:column}
.sri-ai-chat>[data-slot=ai-conversation],.sri-ai-chat>div:first-child{flex:1;min-height:0}
.sri-ai-bottom{padding:8px 10px 10px;display:flex;flex-direction:column;gap:8px}
.sri-dots{display:inline-flex;gap:3px}.sri-dots i{width:5px;height:5px;border-radius:50%;background:var(--vela-fg-muted,#868a96);animation:sri-bounce 1s infinite}
.sri-dots i:nth-child(2){animation-delay:.15s}.sri-dots i:nth-child(3){animation-delay:.3s}
@keyframes sri-bounce{0%,80%,100%{opacity:.25;transform:translateY(0)}40%{opacity:1;transform:translateY(-3px)}}

.sri-ai-scroll{flex:1;min-height:0;overflow:auto;padding:4px 12px 8px;display:flex;flex-direction:column;gap:10px}
.sri-msg{max-width:94%;padding:9px 12px;border-radius:12px;font-size:13px;line-height:1.55;word-break:break-word}
.sri-msg.user{align-self:flex-end;background:var(--vela-accent,#2962ff);color:var(--vela-fg-on-fill,#fff);border-bottom-right-radius:4px;white-space:pre-wrap}
.sri-msg.bot{align-self:flex-start;background:var(--vela-surface-elev,#1c202c);border:1px solid var(--vela-border-soft,#262b38);border-bottom-left-radius:4px;display:flex;flex-direction:column;gap:5px}
.sri-msg.bot b.h{display:block;color:var(--vela-fg-bright,#f0f3fa);margin-top:2px}
.sri-msg.bot .li{display:flex;gap:8px}.sri-msg.bot .li::before{content:"•";color:var(--sri-brand);flex:none}
.sri-msg code{padding:1px 5px;border-radius:5px;background:var(--vela-surface-sunken,#0f121a);font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px}
.sri-msg .meta{font-size:10.5px;color:var(--vela-fg-faint,#5d6171)}
.sri-composer{display:flex;gap:8px;align-items:flex-end}
.sri-composer textarea{flex:1;min-width:0;resize:none;max-height:120px;line-height:1.4}
.sri-send{width:36px;height:36px;padding:0;flex:none;border-radius:10px}

.sri-orbwrap{display:flex;justify-content:center;padding:14px 0 4px}
.sri-orb{--lvl:0;--a:36 240 202;--b:25 211 197;--c:10 111 143;position:relative;display:block;width:min(62vw,13rem);aspect-ratio:1;padding:0;border:0;border-radius:9999px;background:none;cursor:pointer;touch-action:manipulation;outline:none;transition:transform .15s ease}
.sri-orb:active{transform:scale(.97)}.sri-orb:focus-visible{box-shadow:0 0 0 3px rgb(var(--a)/.65)}
.sri-orb__glow{position:absolute;inset:-22%;border-radius:50%;pointer-events:none;background:radial-gradient(closest-side,rgb(var(--a)/.42),rgb(var(--a)/0) 72%);opacity:calc(.5 + var(--lvl)*.5);transform:scale(calc(1 + var(--lvl)*.32));transition:background .5s ease;will-change:transform,opacity}
.sri-orb__ring{position:absolute;inset:2%;border-radius:50%;pointer-events:none;border:1.5px solid rgb(var(--a)/.7);opacity:0}
.sri-orb__body{position:absolute;inset:8%;border-radius:50%}
.sri-orb__core{position:absolute;inset:0;border-radius:50%;overflow:hidden;background:radial-gradient(circle at 50% 56%,rgb(var(--b)) 0%,rgb(var(--c)) 62%,#03111a 100%);box-shadow:0 0 46px rgb(var(--a)/.45),inset 0 -14px 34px rgb(0 0 0/.55),inset 0 10px 30px rgb(255 255 255/.08);transform:scale(calc(1 + var(--lvl)*.15));transition:background .5s ease,box-shadow .5s ease;will-change:transform}
.sri-orb__swirl{position:absolute;inset:-35%;mix-blend-mode:screen;opacity:.6;background:conic-gradient(from 0deg,transparent 0 50%,rgb(255 255 255/.28) 68%,transparent 86%);animation:sri-orb-spin 10s linear infinite}
.sri-orb__shine{position:absolute;inset:0;border-radius:50%;background:radial-gradient(circle at 30% 24%,rgb(255 255 255/.55) 0,rgb(255 255 255/0) 34%)}
.sri-orb[data-state=off]{--a:120 150 160;--b:62 96 108;--c:22 44 58}
.sri-orb[data-state=off] .sri-orb__body{animation:sri-orb-breathe 5.5s ease-in-out infinite}
.sri-orb[data-state=off] .sri-orb__swirl{animation-duration:28s;opacity:.25}
.sri-orb[data-state=connecting] .sri-orb__body{animation:sri-orb-think 1.8s ease-in-out infinite}
.sri-orb[data-state=connecting] .sri-orb__swirl{animation-duration:1.6s}
.sri-orb[data-state=listening] .sri-orb__ring{animation:sri-orb-ripple 2.8s ease-out infinite}
.sri-orb[data-state=listening] .sri-orb__ring.r2{animation-delay:.93s}.sri-orb[data-state=listening] .sri-orb__ring.r3{animation-delay:1.86s}
.sri-orb[data-state=thinking]{--a:167 139 250;--b:124 92 240;--c:49 27 130}
.sri-orb[data-state=thinking] .sri-orb__body{animation:sri-orb-think 1.6s ease-in-out infinite}.sri-orb[data-state=thinking] .sri-orb__swirl{animation-duration:2.4s}
.sri-orb[data-state=working]{--a:251 191 36;--b:245 158 11;--c:124 45 18}
.sri-orb[data-state=working] .sri-orb__body{animation:sri-orb-think 1.2s ease-in-out infinite}.sri-orb[data-state=working] .sri-orb__swirl{animation-duration:1.4s}
.sri-orb[data-state=speaking]{--a:56 189 248;--b:34 211 238;--c:12 94 140}
.sri-orb[data-state=speaking] .sri-orb__ring{animation:sri-orb-ripple 1.6s ease-out infinite}
.sri-orb[data-state=speaking] .sri-orb__ring.r2{animation-delay:.53s}.sri-orb[data-state=speaking] .sri-orb__ring.r3{animation-delay:1.06s}
.sri-orb[data-state=speaking] .sri-orb__swirl{animation-duration:5s}
.sri-orb[data-state=error]{--a:251 113 133;--b:225 29 72;--c:100 14 40}.sri-orb[data-state=error] .sri-orb__swirl{animation-duration:22s;opacity:.25}
@keyframes sri-orb-spin{to{transform:rotate(360deg)}}
@keyframes sri-orb-breathe{0%,100%{transform:scale(1)}50%{transform:scale(1.035)}}
@keyframes sri-orb-think{0%,100%{transform:scale(.965)}50%{transform:scale(1.03)}}
@keyframes sri-orb-ripple{0%{transform:scale(.84);opacity:.6}100%{transform:scale(1.32);opacity:0}}
@keyframes sri-dot{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.4;transform:scale(.72)}}
@media (prefers-reduced-motion:reduce){.sri-orb,.sri-orb *{animation:none!important;transition:none!important}.sri-orb__ring{display:none}.sri-orb__core,.sri-orb__glow{transform:none}}
.sri-live{display:flex;flex-direction:column;align-items:center;text-align:center;gap:4px;min-height:3.2rem}
.sri-live .on{display:flex;align-items:center;gap:10px;font-weight:800;letter-spacing:.35em;color:var(--sri-brand);font-size:15px;padding-left:.35em}
.sri-live .on i{width:9px;height:9px;border-radius:50%;background:var(--sri-brand);box-shadow:0 0 10px var(--sri-brand);animation:sri-dot 1.4s ease-in-out infinite}
.sri-turn small{display:block;font-size:10px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:var(--vela-fg-muted,#868a96)}
.sri-turn.model small{color:var(--sri-brand)}
.sri-turn p{margin:2px 0 0;font-size:13px;line-height:1.5}
.sri-turn.pending p{opacity:.75}
.sri-confirm{position:absolute;left:12px;right:12px;bottom:72px;z-index:60;display:flex;flex-direction:column;gap:10px;padding:12px 14px;border-radius:14px;border:1px solid color-mix(in srgb,#f5a524 55%,transparent);background:var(--vela-surface,#161a25);box-shadow:0 12px 40px rgba(0,0,0,.6);color:var(--vela-fg,#d1d4dc);font:13px/1.45 var(--vela-font,system-ui,sans-serif)}
.sri-confirm[hidden],.sri-livepill[hidden]{display:none}
.sri-livepill{display:flex;align-items:center;gap:10px;padding:6px 12px;background:color-mix(in srgb,var(--sri-brand,#36f0ca) 12%,var(--vela-surface,#161a25));border-top:1px solid color-mix(in srgb,var(--sri-brand,#36f0ca) 40%,transparent);color:var(--vela-fg,#d1d4dc);font:12.5px/1.3 var(--vela-font,system-ui,sans-serif)}
.sri-livepill i{width:8px;height:8px;border-radius:50%;background:var(--sri-brand,#36f0ca);animation:sri-dot 1.4s ease-in-out infinite;flex:none}

.sri-welcome{position:fixed;inset:0;z-index:2000;overflow:auto;overscroll-behavior:contain;background:#050607;color:#f4f6f8;font:14px/1.5 var(--vela-font,system-ui,-apple-system,"Segoe UI",sans-serif);display:flex;justify-content:center}
.sri-welcome::before{content:"";position:fixed;inset:0;pointer-events:none;background:radial-gradient(60% 40% at 50% 0%,rgba(36,240,202,.16),transparent 70%),radial-gradient(40% 30% at 90% 100%,rgba(34,184,240,.10),transparent 70%)}
.sri-welcome *{box-sizing:border-box}
.sri-welcome .wrap{position:relative;width:100%;max-width:410px;padding:max(20px,env(safe-area-inset-top)) 22px max(24px,env(safe-area-inset-bottom));display:flex;flex-direction:column;gap:22px;min-height:100%}
.sri-welcome .top{display:flex;justify-content:space-between;align-items:center}
.sri-welcome .brand{display:flex;align-items:center;gap:10px;font-weight:800;letter-spacing:.04em;font-size:17px}
.sri-welcome .brand .mark{width:34px;height:34px;border-radius:10px;display:grid;place-items:center;color:#04130f;background:linear-gradient(135deg,#24f0ca,#22b8f0)}
.sri-welcome .brand .mark svg{width:20px;height:20px}
.sri-welcome .lang{display:inline-flex;padding:3px;border-radius:999px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04)}
.sri-welcome .lang button{height:30px;padding:0 13px;border:0;border-radius:999px;background:transparent;color:#9aa3ab;font-size:11.5px;font-weight:700;cursor:pointer}
.sri-welcome .lang button[aria-pressed=true]{background:#fff;color:#000}
.sri-welcome h1{margin:6px 0 0;font-size:30px;line-height:1.12;font-weight:800;letter-spacing:-.01em;background:linear-gradient(120deg,#fff 30%,#24f0ca);-webkit-background-clip:text;background-clip:text;color:transparent}
.sri-welcome .sub{margin:8px 0 0;color:#9aa3ab;font-size:14px}
.sri-welcome .pills{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
.sri-welcome .pills span{padding:5px 11px;border-radius:999px;border:1px solid rgba(36,240,202,.28);color:#a5f6e8;font-size:12px;font-weight:600;background:rgba(36,240,202,.06)}
.sri-welcome .card{display:flex;flex-direction:column;gap:12px;padding:18px;border-radius:20px;border:1px solid rgba(255,255,255,.09);background:rgba(255,255,255,.035);backdrop-filter:blur(8px)}
.sri-welcome .card h2{margin:0;font-size:17px}.sri-welcome .card p{margin:0;color:#9aa3ab;font-size:13px}
.sri-welcome .btn{display:flex;align-items:center;justify-content:center;gap:10px;min-height:46px;border-radius:14px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#fff;font-size:14px;font-weight:700;cursor:pointer;width:100%}
.sri-welcome .btn:disabled{opacity:.55;cursor:wait}
.sri-welcome .btn.go{border:0;color:#04130f;background:linear-gradient(135deg,#24f0ca,#22b8f0)}
.sri-welcome .or{display:flex;align-items:center;gap:14px;color:#6b747c;font-size:11px;letter-spacing:.2em}.sri-welcome .or::before,.sri-welcome .or::after{content:"";height:1px;flex:1;background:rgba(255,255,255,.1)}
.sri-welcome input{width:100%;min-height:46px;padding:0 14px;border-radius:14px;border:1px solid rgba(255,255,255,.12);background:rgba(0,0,0,.45);color:#fff;font-size:14px;outline:none}
.sri-welcome input:focus{border-color:rgba(36,240,202,.65);box-shadow:0 0 0 3px rgba(36,240,202,.15)}
.sri-welcome .row{display:flex;gap:8px;align-items:center}.sri-welcome .grow{flex:1;min-width:0;position:relative}
.sri-welcome .arrow{position:absolute;right:6px;top:4px;width:38px;height:38px;border-radius:50%;border:0;background:linear-gradient(135deg,#24f0ca,#22b8f0);color:#04130f;font-size:18px;font-weight:800;cursor:pointer}
.sri-welcome .arrow[aria-disabled=true]{background:rgba(255,255,255,.1);color:#6b747c}
.sri-welcome .mode{display:grid;grid-template-columns:1fr 1fr;padding:3px;border-radius:999px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);flex:1}
.sri-welcome .mode button{height:36px;border:0;border-radius:999px;background:transparent;color:#9aa3ab;font-size:12.5px;font-weight:700;cursor:pointer}.sri-welcome .mode button[aria-pressed=true]{background:#fff;color:#000}
.sri-welcome .back{width:40px;height:40px;flex:none;border-radius:50%;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);color:#cbd2d8;cursor:pointer}
.sri-welcome .link{background:none;border:0;color:#9aa3ab;text-decoration:underline;text-underline-offset:4px;cursor:pointer;font-size:12.5px;align-self:center;padding:4px 8px}
.sri-welcome .note{text-align:center;font-size:12.5px;margin:0}.sri-welcome .note.err{color:#fda4af}.sri-welcome .note.ok{color:#6ee7b7}
.sri-welcome .fine{color:#6b747c;font-size:11.5px;text-align:center;margin-top:auto}
.sri-welcome .fine button{background:none;border:0;color:#cbd2d8;text-decoration:underline;cursor:pointer;font:inherit;padding:0}

/* Bengali joins letters into conjuncts: tracking and forced capitals would pull them apart */
:lang(bn) .sri *,:lang(bn) .sri-welcome *{letter-spacing:normal!important;text-transform:none!important}

.sri-bubble{position:absolute;z-index:55;width:52px;height:52px;padding:2.5px;border:0;border-radius:50%;background:conic-gradient(from 200deg,#24f0ca,#7c5cff,#ff5fa2,#24f0ca);box-shadow:0 6px 22px rgba(0,0,0,.5),0 0 18px rgba(36,240,202,.25);cursor:grab;touch-action:none;user-select:none;transition:transform .12s}
.sri-bubble:active{transform:scale(.92);cursor:grabbing}.sri-bubble[hidden]{display:none}
.sri-bubble .ring{position:absolute;inset:-6px;border-radius:50%;background:inherit;filter:blur(10px);opacity:.5;pointer-events:none;animation:sri-dot 2.4s ease-in-out infinite}
.sri-bubble .face{position:relative;width:100%;height:100%;border-radius:50%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;pointer-events:none;background:radial-gradient(circle at 30% 22%,#1d2733 0%,#0a0d12 70%);color:#24f0ca}
.sri-bubble .face b{font-size:8.5px;line-height:1;font-weight:900;letter-spacing:.2em;color:rgba(255,255,255,.9)}
.sri-bubble:focus-visible{outline:2px solid #fff;outline-offset:2px}
.sri-avatar{width:52px;height:52px;border-radius:50%;object-fit:cover;flex:none}
@media (prefers-reduced-motion:reduce){.sri-bubble .ring{animation:none}}
`;

export function injectStyles(): void {
    if (document.getElementById('sri-terminal-styles')) return;
    const s = document.createElement('style');
    s.id = 'sri-terminal-styles';
    s.textContent = CSS;
    document.head.appendChild(s);
}
