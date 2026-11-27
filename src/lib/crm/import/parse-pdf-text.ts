/**
 * Lightweight text extraction for digital (not scanned) PDFs.
 * Reads literal strings "(...)" and hex strings "<...>" from content streams.
 * Scanned PDFs typically yield little or no text — the caller should fall back to OCR.
 */
export function extractPdfText(buf: Buffer): string {
  const raw = buf.toString("latin1");
  const chunks: string[] = [];
  const paren = /\((?:\\.|[^\\)])*\)/g;
  const hex = /<([0-9A-Fa-f \t\n\r]+)>/g;
  let m: RegExpExecArray | null;
  while ((m = paren.exec(raw))) {
    const s = decodePdfLiteral(m[0].slice(1, -1));
    if (s.trim()) chunks.push(s);
  }
  while ((m = hex.exec(raw))) {
    const hexes = m[1].replace(/\s+/g, "");
    if (hexes.length < 4 || hexes.length % 2) continue;
    try {
      const s = Buffer.from(hexes, "hex").toString("latin1");
      if (/[\x20-\x7E\u00A0-\u00FF]{4,}/.test(s)) chunks.push(s);
    } catch {
      /* ignore */
    }
  }
  return tidy(chunks.join(" "));
}

function decodePdfLiteral(s: string) {
  return s
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/\\\\/g, "\\")
    .replace(/\\(\d{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
}

function tidy(s: string) {
  return s
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, " ")
    .replace(/ +\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/(.)\n(?=[a-z])/g, "$1 ")
    .trim();
}

/** Heuristic: a digital invoice or statement almost always yields this much text. */
export function looksLikeScannedPdf(text: string) {
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  return letters < 40;
}
