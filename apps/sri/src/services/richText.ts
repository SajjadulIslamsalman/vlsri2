/** Tiny, safe inline formatter for chat text: **bold**, `code`. Everything else stays plain text (no HTML is ever produced). */
export type Seg = { t: string; b?: boolean; c?: boolean };

export function parseInline(s: string): Seg[] {
  const out: Seg[] = [];
  const re = /\*\*([^*\n]+)\*\*|`([^`\n]+)`/g;
  let last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ t: s.slice(last, m.index) });
    if (m[1] != null) out.push({ t: m[1], b: true }); else out.push({ t: m[2], c: true });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ t: s.slice(last) });
  return out.length ? out : [{ t: s }];
}

export type Block =
  | { kind: "h"; segs: Seg[] }
  | { kind: "li"; segs: Seg[] }
  | { kind: "p"; segs: Seg[] };

/** One block per line: "### x" heading, "* x" / "- x" / "1. x" list item, otherwise paragraph. Blank lines are dropped. */
export function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#{1,6}\s/.test(line)) blocks.push({ kind: "h", segs: parseInline(line.replace(/^#{1,6}\s+/, "")) });
    else if (/^([*-]|\d+[.)])\s+/.test(line)) blocks.push({ kind: "li", segs: parseInline(line.replace(/^([*-]|\d+[.)])\s+/, "")) });
    else blocks.push({ kind: "p", segs: parseInline(line) });
  }
  return blocks;
}
