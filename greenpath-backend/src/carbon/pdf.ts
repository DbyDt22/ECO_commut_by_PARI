// A tiny PDF writer (no dependencies): A4 pages, Helvetica text, lines,
// filled boxes, word-wrapped paragraphs and simple tables. Enough for the
// GRI report; the output is plain PDF 1.4 that any viewer opens.

// Helvetica advance widths (1/1000 em) for ASCII 32..126, from the
// standard Adobe AFM. Other Latin-1 characters use 556.
const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556,
  556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
  260, 334, 584,
];

// Characters outside WinAnsi are replaced with close ASCII equivalents.
export function pdfSafe(text: string): string {
  return text
    .replace(/[₀-₉]/g, (c) => String(c.charCodeAt(0) - 0x2080))
    .replace(/[–—]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    .replace(/→/g, '->')
    .replace(/≥/g, '>=')
    .replace(/≤/g, '<=')
    .replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
}

export function textWidth(text: string, size: number, bold = false): number {
  let units = 0;
  for (const ch of pdfSafe(text)) {
    const code = ch.charCodeAt(0);
    units += code >= 32 && code <= 126 ? HELVETICA[code - 32] : 556;
  }
  return (units / 1000) * size * (bold ? 1.06 : 1);
}

function escape(text: string): string {
  let out = '';
  for (const ch of pdfSafe(text)) {
    const code = ch.charCodeAt(0);
    if (ch === '(' || ch === ')' || ch === '\\') out += `\\${ch}`;
    else if (code > 126) out += `\\${code.toString(8).padStart(3, '0')}`;
    else out += ch;
  }
  return out;
}

const fmt = (n: number) => (Math.round(n * 100) / 100).toString();

export type Rgb = [number, number, number];
export const hex = (h: string): Rgb => [
  parseInt(h.slice(1, 3), 16) / 255,
  parseInt(h.slice(3, 5), 16) / 255,
  parseInt(h.slice(5, 7), 16) / 255,
];

export type Column = { label: string; width: number; align?: 'left' | 'right' };

export class PdfDocument {
  readonly width = 595.28;
  readonly height = 841.89;
  readonly margin = 48;
  private pages: string[][] = [];
  private ops: string[] = [];
  y = 0;
  private footer: string;

  constructor(footer: string) {
    this.footer = footer;
    this.addPage();
  }

  addPage() {
    this.ops = [];
    this.pages.push(this.ops);
    this.y = this.height - this.margin;
  }

  // Starts a new page if fewer than `needed` points are left.
  ensure(needed: number) {
    if (this.y - needed < this.margin + 24) this.addPage();
  }

  text(x: number, y: number, text: string, size = 10, options: { bold?: boolean; color?: Rgb } = {}) {
    const [r, g, b] = options.color ?? [0.1, 0.16, 0.15];
    this.ops.push(
      `BT ${fmt(r)} ${fmt(g)} ${fmt(b)} rg /${options.bold ? 'F2' : 'F1'} ${size} Tf ${fmt(x)} ${fmt(y)} Td (${escape(text)}) Tj ET`,
    );
  }

  rect(x: number, y: number, w: number, h: number, color: Rgb) {
    this.ops.push(`${fmt(color[0])} ${fmt(color[1])} ${fmt(color[2])} rg ${fmt(x)} ${fmt(y)} ${fmt(w)} ${fmt(h)} re f`);
  }

  line(x1: number, y1: number, x2: number, y2: number, color: Rgb = [0.8, 0.85, 0.83], width = 0.6) {
    this.ops.push(
      `${fmt(color[0])} ${fmt(color[1])} ${fmt(color[2])} RG ${width} w ${fmt(x1)} ${fmt(y1)} m ${fmt(x2)} ${fmt(y2)} l S`,
    );
  }

  wrap(text: string, size: number, maxWidth: number, bold = false): string[] {
    const lines: string[] = [];
    for (const paragraph of text.split('\n')) {
      let current = '';
      for (const word of paragraph.split(/\s+/).filter(Boolean)) {
        const candidate = current ? `${current} ${word}` : word;
        if (textWidth(candidate, size, bold) <= maxWidth || !current) current = candidate;
        else {
          lines.push(current);
          current = word;
        }
      }
      lines.push(current);
    }
    return lines;
  }

  // A word-wrapped paragraph at the cursor; moves the cursor down.
  paragraph(text: string, options: { size?: number; bold?: boolean; color?: Rgb; indent?: number; gap?: number } = {}) {
    const size = options.size ?? 10;
    const indent = options.indent ?? 0;
    const lead = size * 1.35;
    for (const line of this.wrap(text, size, this.width - 2 * this.margin - indent, options.bold)) {
      this.ensure(lead);
      this.y -= lead;
      this.text(this.margin + indent, this.y, line, size, options);
    }
    this.y -= options.gap ?? 4;
  }

  heading(text: string) {
    this.ensure(40);
    this.y -= 14;
    this.paragraph(text, { size: 13, bold: true, color: hex('#00443e'), gap: 2 });
    this.line(this.margin, this.y, this.width - this.margin, this.y, hex('#8cf000'), 1.2);
    this.y -= 6;
  }

  // Label / value rows (two columns), the value word-wrapped.
  definitionList(items: Array<[string, string]>, labelWidth = 150) {
    const size = 9.5;
    const lead = size * 1.35;
    const valueWidth = this.width - 2 * this.margin - labelWidth;
    for (const [label, value] of items) {
      const labelLines = this.wrap(label, size, labelWidth - 10, true);
      const valueLines = this.wrap(value, size, valueWidth);
      const rows = Math.max(labelLines.length, valueLines.length);
      this.ensure(rows * lead + 6);
      for (let i = 0; i < rows; i += 1) {
        this.y -= lead;
        if (labelLines[i]) this.text(this.margin, this.y, labelLines[i], size, { bold: true });
        if (valueLines[i]) this.text(this.margin + labelWidth, this.y, valueLines[i], size);
      }
      this.y -= 4;
      this.line(this.margin, this.y, this.width - this.margin, this.y);
    }
    this.y -= 4;
  }

  table(columns: Column[], rows: string[][], options: { boldLastRow?: boolean } = {}) {
    const size = 8.5;
    const rowHeight = 15;
    const total = columns.reduce((s, c) => s + c.width, 0);
    const scale = (this.width - 2 * this.margin) / total;
    const xs: number[] = [];
    let x = this.margin;
    for (const c of columns) {
      xs.push(x);
      x += c.width * scale;
    }
    const drawHeader = () => {
      this.ensure(rowHeight * 2);
      this.rect(this.margin, this.y - rowHeight, this.width - 2 * this.margin, rowHeight, hex('#e7f6f1'));
      columns.forEach((c, i) => this.cell(c, xs[i], c.width * scale, this.y - rowHeight + 4.5, c.label, size, true));
      this.y -= rowHeight;
    };
    drawHeader();
    rows.forEach((row, r) => {
      if (this.y - rowHeight < this.margin + 24) {
        this.addPage();
        drawHeader();
      }
      const bold = options.boldLastRow === true && r === rows.length - 1;
      columns.forEach((c, i) => this.cell(c, xs[i], c.width * scale, this.y - rowHeight + 4.5, row[i] ?? '', size, bold));
      this.y -= rowHeight;
      this.line(this.margin, this.y, this.width - this.margin, this.y, [0.88, 0.91, 0.9], 0.4);
    });
    this.y -= 8;
  }

  private cell(column: Column, x: number, width: number, y: number, value: string, size: number, bold: boolean) {
    let text = value;
    while (text.length > 1 && textWidth(text, size, bold) > width - 6) text = text.slice(0, -2) + '…';
    const tx = column.align === 'right' ? x + width - 3 - textWidth(text, size, bold) : x + 3;
    this.text(tx, y, text, size, { bold });
  }

  // Serialises the document: catalog, pages, two standard fonts, one
  // content stream per page, and a correct cross-reference table.
  toBuffer(): Buffer {
    const objects: string[] = [];
    const add = (body: string) => {
      objects.push(body);
      return objects.length; // object number
    };
    const catalog = add('');
    const pagesObj = add('');
    const font1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const font2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const pageIds: number[] = [];
    const count = this.pages.length;
    this.pages.forEach((ops, index) => {
      const footerOps = [
        `BT 0.42 0.5 0.47 rg /F1 8 Tf ${this.margin} 28 Td (${escape(this.footer)}) Tj ET`,
        `BT 0.42 0.5 0.47 rg /F1 8 Tf ${fmt(this.width - this.margin - 40)} 28 Td (${escape(`Page ${index + 1} of ${count}`)}) Tj ET`,
      ];
      const stream = [...ops, ...footerOps].join('\n');
      const content = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
      pageIds.push(
        add(
          `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${fmt(this.width)} ${fmt(this.height)}] ` +
            `/Resources << /Font << /F1 ${font1} 0 R /F2 ${font2} 0 R >> >> /Contents ${content} 0 R >>`,
        ),
      );
    });
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
    objects[pagesObj - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${count} >>`;

    let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
    const offsets: number[] = [];
    objects.forEach((body, i) => {
      offsets.push(Buffer.byteLength(out, 'latin1'));
      out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}
