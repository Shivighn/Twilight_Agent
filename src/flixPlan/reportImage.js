/**
 * PNG "screenshot" of the Flix report Excel, sent with it for people who won't open the file:
 * the summary block on top (Expected / Arrived / Missed / Unexpected per break type),
 * then one row per bus (line, uid, vehicle, break, departure, status, in, out),
 * unexpected buses last. Station names are left out to keep it readable on a phone.
 * Same rendering as src/utils/tableImage.js (SVG -> sharp), so it needs a font on the host.
 */
const sharp = require('sharp');

const FONT = 14;
const CHAR = 9;
const PAD = 10;
const ROW = 26;
const HEAD = 30;
const GAP = 18;
const STATUS_COLOUR = { Arrived: '#1e7b34', Missed: '#c00000', Unexpected: '#b45f06' };

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const textY = (top, h) => top + h / 2 + FONT / 3;

/** Draws one table at y=top. Returns { svg, height, width }. */
function table(headers, rows, top, { colour } = {}) {
  const widths = headers.map((h, i) => Math.max(String(h).length, ...rows.map((r) => String(r[i] ?? '').length)) * CHAR + PAD * 2);
  const width = widths.reduce((a, b) => a + b, 0);
  const cells = (vals, y, h, attrs) => {
    let x = 0;
    return vals.map((v, i) => {
      const a = typeof attrs === 'function' ? attrs(i, v) : attrs;
      const t = `<text x="${x + PAD}" y="${textY(y, h)}" font-family="monospace" font-size="${FONT}" ${a}>${esc(v)}</text>`;
      x += widths[i];
      return t;
    }).join('');
  };
  let svg = `<rect x="0" y="${top}" width="${width}" height="${HEAD}" fill="#1a73e8"/>` +
    cells(headers, top, HEAD, 'font-weight="bold" fill="white"');
  rows.forEach((r, i) => {
    const y = top + HEAD + i * ROW;
    svg += `<rect x="0" y="${y}" width="${width}" height="${ROW}" fill="${i % 2 ? '#f2f2f2' : '#ffffff'}"/>` +
      cells(r, y, ROW, (c, v) => (colour && colour(c, v)) || 'fill="black"');
  });
  return { svg, width, height: HEAD + rows.length * ROW };
}

/** `title`: first line; `summaryRows`: [[label, expected, arrived, missed, unexpected]]; `result`: buildReport's result. */
async function buildReportImage(title, summaryRows, result) {
  let y = 0;
  const parts = [];
  parts.push(`<text x="${PAD}" y="${textY(0, HEAD)}" font-family="monospace" font-size="${FONT + 2}" font-weight="bold" fill="black">${esc(title)}</text>`);
  y += HEAD;

  const sum = table(['', 'Expected', 'Arrived', 'Missed', 'Unexpected Arrivals'], summaryRows, y, {
    colour: (c) => (c === 0 ? 'font-weight="bold" fill="black"' : null),
  });
  parts.push(sum.svg);
  y += sum.height + GAP;

  const rows = [
    ...result.buses.map((b, i) => [i + 1, b.line, b.uid || '', b.vehicle, b.break || '', b.dep || '', b.status, b.in || '', b.out || '']),
    ...result.unexpected.map((u, i) => [result.buses.length + i + 1, '', '', u.vehicle, '-', '', 'Unexpected', u.in || '', u.out || '']),
  ];
  const buses = table(['#', 'Line', 'uid', 'Vehicle', 'Break Type', 'Dep', 'Status', 'In Time', 'Out Time'], rows, y, {
    colour: (c, v) => (c === 6 && STATUS_COLOUR[v] ? `font-weight="bold" fill="${STATUS_COLOUR[v]}"` : null),
  });
  parts.push(buses.svg);
  y += buses.height;

  const width = Math.max(sum.width, buses.width, (title.length + 2) * (CHAR + 1));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${y}"><rect width="${width}" height="${y}" fill="white"/>${parts.join('')}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

module.exports = { buildReportImage };
