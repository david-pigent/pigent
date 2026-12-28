// Real Word, Excel and PowerPoint files and simple graphics, made from plain text. No library and no network.
import zlib from 'node:zlib';

const x = s => String(s ?? '').replace(/[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const TABLE = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = b => { let c = 0xffffffff; for (const v of b) c = TABLE[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
export function zip(entries) {
  const parts = [], dirs = []; let at = 0;
  for (const [n, t] of entries) {
    const name = Buffer.from(n), raw = Buffer.from(t), data = zlib.deflateRawSync(raw), l = Buffer.alloc(30), d = Buffer.alloc(46), sum = crc(raw);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(0x800, 6); l.writeUInt16LE(8, 8); l.writeUInt16LE(33, 12); l.writeUInt32LE(sum, 14); l.writeUInt32LE(data.length, 18); l.writeUInt32LE(raw.length, 22); l.writeUInt16LE(name.length, 26);
    d.writeUInt32LE(0x02014b50, 0); d.writeUInt16LE(20, 4); d.writeUInt16LE(20, 6); d.writeUInt16LE(0x800, 8); d.writeUInt16LE(8, 10); d.writeUInt16LE(33, 14); d.writeUInt32LE(sum, 16); d.writeUInt32LE(data.length, 20); d.writeUInt32LE(raw.length, 24); d.writeUInt16LE(name.length, 28); d.writeUInt32LE(at, 42);
    parts.push(l, name, data); dirs.push(d, name); at += 30 + name.length + data.length;
  }
  const dir = Buffer.concat(dirs), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16); return Buffer.concat([...parts, dir, end]);
}
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PACK = 'http://schemas.openxmlformats.org/package/2006/';
const types = list => `${HEAD}<Types xmlns="${PACK}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${list.map(([p, t]) => `<Override PartName="/${p}" ContentType="application/vnd.openxmlformats-officedocument.${t}+xml"/>`).join('')}</Types>`;
const rels = list => `${HEAD}<Relationships xmlns="${PACK}relationships">${list.map(([t, to], i) => `<Relationship Id="rId${i + 1}" Type="${OFFICE}/${t}" Target="${to}"/>`).join('')}</Relationships>`;

/* ---------- plain text with simple marks: # heading, - bullet, 1. step, **bold**, | table | ---------- */
const pieces = s => s.replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '$1 ($2)').split(/(\*\*[^*]+\*\*|(?<![\w*])\*[^*\s][^*]*\*(?![\w*]))/).filter(Boolean).map(t => t.startsWith('**') ? { t: t.slice(2, -2), b: 1 } : /^\*.+\*$/.test(t) ? { t: t.slice(1, -1), i: 1 } : { t });
const bare = s => pieces(s).map(p => p.t).join('');
const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()), dashes = l => /^\s*\|?[\s:|-]+\|?\s*$/.test(l) && l.includes('-');
export function blocks(text) {
  const out = [], lines = String(text ?? '').replace(/\r\n?/g, '\n').replace(/^```\w*\s*$/gm, '').split('\n'); let m, list = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]; if (!l.trim()) continue;
    if (l.includes('|') && lines[i + 1]?.includes('|') && dashes(lines[i + 1])) { const rows = [cells(l)]; for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(cells(lines[i])); i--; out.push({ t: 'table', rows }); continue; }
    if ((m = l.match(/^(#{1,6})\s+(.+)/))) out.push({ t: 'h', n: Math.min(3, m[1].length), text: m[2] });
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) out.push({ t: 'rule' });
    else if ((m = l.match(/^(\s*)[-*•]\s+(?:\[[ x]\]\s*)?(.+)/))) out.push({ t: 'li', deep: m[1].length > 1 ? 1 : 0, text: m[2] });
    else if ((m = l.match(/^(\s*)\d+[.)]\s+(.+)/))) { if (out.at(-1)?.t !== 'ol') list++; out.push({ t: 'ol', list, text: m[2] }); }
    else out.push({ t: 'p', text: l.trim().replace(/^>\s*/, '') });
  }
  return out;
}

/* ---------- Word ---------- */
export function docx(text) {
  const b = blocks(text), lists = Math.max(1, ...b.map(p => p.list || 0)), run = p => `<w:r>${p.b || p.i ? `<w:rPr>${p.b ? '<w:b/>' : ''}${p.i ? '<w:i/>' : ''}</w:rPr>` : ''}<w:t xml:space="preserve">${x(p.t)}</w:t></w:r>`;
  const par = (style, s) => `<w:p>${style ? `<w:pPr>${style}</w:pPr>` : ''}${pieces(s).map(run).join('')}</w:p>`;
  const table = rows => { const n = Math.max(...rows.map(r => r.length)), w = Math.floor(9026 / n); return `<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:tblW w:w="${w * n}" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${w}"/>`.repeat(n)}</w:tblGrid>${rows.map((r, i) => `<w:tr>${i ? '' : '<w:trPr><w:tblHeader/></w:trPr>'}${Array.from({ length: n }, (_, j) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${i ? '' : '<w:shd w:val="clear" w:color="auto" w:fill="EEF1F6"/>'}</w:tcPr>${par('<w:spacing w:before="60" w:after="60"/>', i ? r[j] || '' : `**${bare(r[j] || ' ')}**`)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl><w:p/>`; };
  const body = b.map(p => p.t === 'h' ? par(`<w:pStyle w:val="Heading${p.n}"/>`, p.text) : p.t === 'li' ? par(`<w:numPr><w:ilvl w:val="${p.deep}"/><w:numId w:val="1"/></w:numPr><w:spacing w:after="60"/>`, p.text) : p.t === 'ol' ? par(`<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${p.list + 1}"/></w:numPr><w:spacing w:after="60"/>`, p.text) : p.t === 'table' ? table(p.rows) : p.t === 'rule' ? '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="C9CED8"/></w:pBdr></w:pPr></w:p>' : par('', p.text)).join('');
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"', head = (n, size, before) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${before}" w:after="100"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:color w:val="1B2A4A"/><w:sz w:val="${size}"/></w:rPr></w:style>`;
  const level = (n, kind, mark) => `<w:lvl w:ilvl="${n}"><w:start w:val="1"/><w:numFmt w:val="${kind}"/><w:lvlText w:val="${mark}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${(n + 1) * 500}" w:hanging="360"/></w:pPr></w:lvl>`;
  return zip([['[Content_Types].xml', types([['word/document.xml', 'wordprocessingml.document.main'], ['word/styles.xml', 'wordprocessingml.styles'], ['word/numbering.xml', 'wordprocessingml.numbering']])], ['_rels/.rels', rels([['officeDocument', 'word/document.xml']])], ['word/_rels/document.xml.rels', rels([['styles', 'styles.xml'], ['numbering', 'numbering.xml']])],
    ['word/document.xml', `${HEAD}<w:document ${W}><w:body>${body || '<w:p/>'}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`],
    ['word/styles.xml', `${HEAD}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Microsoft YaHei"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${head(1, 36, 240)}${head(2, 28, 280)}${head(3, 24, 200)}<w:style w:type="table" w:styleId="Grid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(s => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="C9CED8"/>`).join('')}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>`],
    ['word/numbering.xml', `${HEAD}<w:numbering ${W}><w:abstractNum w:abstractNumId="0">${level(0, 'bullet', '•')}${level(1, 'bullet', '–')}</w:abstractNum><w:abstractNum w:abstractNumId="1">${level(0, 'decimal', '%1.')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${Array.from({ length: lists }, (_, i) => `<w:num w:numId="${i + 2}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`).join('')}</w:numbering>`]]);
}

/* ---------- Excel ---------- */
export function rows(text) {
  const b = blocks(text).find(p => p.t === 'table'); if (b) return b.rows.map(r => r.map(bare));
  const s = String(text ?? '').replace(/^```\w*\s*$/gm, '').trim(), mark = (s.split('\n')[0].match(/\t/g) || []).length ? '\t' : (s.split('\n')[0].match(/;/g) || []).length > (s.split('\n')[0].match(/,/g) || []).length ? ';' : ',', out = [[]]; let cell = '', q = false;
  for (let i = 0; i < s.length; i++) { const c = s[i]; if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; } else if (c === '"' && !cell.trim()) { q = true; cell = ''; } else if (c === '(' && cell.trim().startsWith('=')) { const end = close(s, i); cell += s.slice(i, end + 1); i = end; } else if (c === mark || c === '\n') { out.at(-1).push(cell.trim()); cell = ''; if (c === '\n') out.push([]); } else if (c !== '\r') cell += c; }
  out.at(-1).push(cell.trim()); return out.filter(r => r.some(Boolean));
}
// The commas inside =SUM(A1,B1) do not start a new cell.
const close = (s, i) => { let d = 0; for (let j = i; j < s.length && s[j] !== '\n'; j++) { if (s[j] === '(') d++; if (s[j] === ')' && --d === 0) return j; } return i; };
const SAFE = new Set('SUM AVERAGE MIN MAX COUNT COUNTA ROUND IF SUMIF COUNTIF ABS PRODUCT MEDIAN AND OR'.split(' '));
// Only simple sums on the same sheet. Anything else stays text, so a file can never start a program or call the internet.
export const formula = v => /^=[\w\s+\-*/().,:$%<>="&]+$/.test(v) && [...v.matchAll(/([A-Za-z_]\w*)\s*\(/g)].every(m => SAFE.has(m[1].toUpperCase())) && [...v.replace(/"[^"]*"/g, '').matchAll(/\$?[A-Za-z]+\$?\d*/g)].every(m => SAFE.has(m[0].toUpperCase()) || /^\$?[A-Z]{1,2}\$?\d{1,5}$/i.test(m[0])) ? v.slice(1) : '';
const letter = n => { let s = ''; for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
export function xlsx(text) {
  const all = rows(text).slice(0, 5000).map(r => r.slice(0, 60)); if (!all.length) throw new Error('Give the table as CSV: one row per line, cells split by commas.'); const cols = Math.max(...all.map(r => r.length)), total = all.length > 2 && /^(total|sum|总计|合计)/i.test(all.at(-1)[0]);
  const cell = (v, r, c) => { const at = `r="${letter(c)}${r + 1}"`, bold = r === 0 ? ' s="1"' : total && r === all.length - 1 ? ' s="2"' : '', plain = v.replace(/^\$/, '').replace(/,(?=\d{3}(\D|$))/g, ''), f = formula(v); if (v === '') return bold ? `<c ${at}${bold}/>` : ''; if (f) return `<c ${at}${bold}><f>${x(f)}</f></c>`; if (r && /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(plain)) return `<c ${at}${bold}><v>${plain}</v></c>`; if (r && /^-?\d{1,6}(\.\d+)?%$/.test(v)) return `<c ${at} s="3"><v>${parseFloat(v) / 100}</v></c>`; return `<c ${at}${bold} t="inlineStr"><is><t xml:space="preserve">${x(v)}</t></is></c>`; };
  const width = Array.from({ length: cols }, (_, c) => Math.min(50, Math.max(9, ...all.map(r => /^=/.test(r[c] || '') ? 10 : [...(r[c] || '')].reduce((n, ch) => n + (ch > '\u2e80' ? 2 : 1), 0) + 3)))), M = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', font = b => `<font>${b ? '<b/>' : ''}<sz val="11"/><name val="Calibri"/></font>`;
  return zip([['[Content_Types].xml', types([['xl/workbook.xml', 'spreadsheetml.sheet.main'], ['xl/worksheets/sheet1.xml', 'spreadsheetml.worksheet'], ['xl/styles.xml', 'spreadsheetml.styles']])], ['_rels/.rels', rels([['officeDocument', 'xl/workbook.xml']])], ['xl/_rels/workbook.xml.rels', rels([['worksheet', 'worksheets/sheet1.xml'], ['styles', 'styles.xml']])],
    ['xl/workbook.xml', `${HEAD}<workbook ${M} xmlns:r="${OFFICE}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="0" fullCalcOnLoad="1"/></workbook>`],
    ['xl/styles.xml', `${HEAD}<styleSheet ${M}><fonts count="2">${font(0)}${font(1)}</fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEF1F6"/></patternFill></fill></fills><borders count="2"><border/><border><left/><right/><top style="thin"><color rgb="FF8A93A6"/></top><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/><xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`],
    ['xl/worksheets/sheet1.xml', `${HEAD}<worksheet ${M}><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${width.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${all.map((r, i) => `<row r="${i + 1}">${r.map((v, c) => cell(v, i, c)).join('')}</row>`).join('')}</sheetData></worksheet>`]]);
}

/* ---------- PowerPoint: every # starts a slide ---------- */
export function slides(text) {
  const out = []; for (const b of blocks(text)) { if (b.t === 'rule') continue; if ((b.t === 'h' && b.n < 3) || !out.length) { out.push({ title: b.t === 'h' ? bare(b.text) : '', lines: [] }); if (b.t === 'h') continue; } const s = out.at(-1); if (b.t === 'table') b.rows.forEach(r => s.lines.push({ text: r.map(bare).join('  ·  ') })); else s.lines.push({ text: b.text, dot: b.t === 'li' || b.t === 'ol' }); }
  // More than eight lines do not fit on a slide, so the rest moves to the next one.
  return out.flatMap(s => s.lines.length <= 8 ? [s] : Array.from({ length: Math.ceil(s.lines.length / 8) }, (_, i) => ({ title: s.title, lines: s.lines.slice(i * 8, i * 8 + 8) }))).slice(0, 60);
}
export function pptx(text) {
  const list = slides(text); if (!list.length) throw new Error('Start every slide with a line such as "# Title".');
  const NS = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${OFFICE}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`, NONE = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>', solid = c => `<a:solidFill><a:srgbClr val="${c}"/></a:solidFill>`;
  const box = (id, name, ph, [X, Y, W, H], paras, anchor) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr>${ph ? '<a:spLocks noGrp="1"/>' : ''}</p:cNvSpPr><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${X}" y="${Y}"/><a:ext cx="${W}" cy="${H}"/></a:xfrm></p:spPr><p:txBody><a:bodyPr wrap="square" anchor="${anchor}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${paras || '<a:p/>'}</p:txBody></p:sp>`;
  const bar = (id, [X, Y, W, H], c) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr/><p:nvPr userDrawn="1"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${X}" y="${Y}"/><a:ext cx="${W}" cy="${H}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${solid(c)}<a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody></p:sp>`;
  const run = (t, size, color, b) => pieces(t).map(p => `<a:r><a:rPr lang="en-US" sz="${size}"${b || p.b ? ' b="1"' : ''}${p.i ? ' i="1"' : ''}>${solid(color)}</a:rPr><a:t>${x(p.t)}</a:t></a:r>`).join('');
  const slide = (s, i) => {
    const first = i === 0 && s.lines.length <= 3 && list.length > 1, long = s.lines.reduce((n, l) => n + Math.ceil(l.text.length / 75), 0), size = long > 9 ? 1800 : long > 6 ? 2200 : 2800;
    const lines = s.lines.map(l => `<a:p><a:pPr${l.dot && !first ? ' marL="285750" indent="-285750"' : ''}><a:spcAft><a:spcPts val="900"/></a:spcAft>${l.dot && !first ? '<a:buFont typeface="Arial"/><a:buChar char="•"/>' : '<a:buNone/>'}</a:pPr>${run(l.text, first ? 2800 : size, first ? 'C9D4EC' : '2B3242')}</a:p>`).join('');
    return `${HEAD}<p:sld ${NS}><p:cSld>${first ? `<p:bg><p:bgPr>${solid('14213D')}<a:effectLst/></p:bgPr></p:bg>` : ''}<p:spTree>${NONE}${bar(4, first ? [838200, 1650000, 900000, 70000] : [0, 0, 160000, 6858000], 'FCC62D')}${box(2, 'Title', '<p:ph type="title"/>', first ? [838200, 1850000, 10500000, 1500000] : [838200, 420000, 10515600, 1000000], `<a:p>${run(s.title || ' ', first ? 5400 : 4000, first ? 'FFFFFF' : '14213D', true)}</a:p>`, first ? 't' : 'ctr')}${box(3, 'Content', '<p:ph idx="1"/>', first ? [838200, 3500000, 10500000, 1800000] : [838200, 1600000, 10515600, 4600000], lines, 't')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  };
  const scheme = [['dk1', '14213D'], ['lt1', 'FFFFFF'], ['dk2', '2B3242'], ['lt2', 'EEF1F6'], ['accent1', 'FCC62D'], ['accent2', '2F6BFF'], ['accent3', '2FB673'], ['accent4', 'FF7A3D'], ['accent5', 'E0529C'], ['accent6', '20B5C9'], ['hlink', '2F6BFF'], ['folHlink', '6B5BD6']].map(([n, c]) => `<a:${n}><a:srgbClr val="${c}"/></a:${n}>`).join(''), font = '<a:latin typeface="Calibri"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface=""/>', plain = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>', line = `<a:ln w="9525">${plain}</a:ln>`, fx = '<a:effectStyle><a:effectLst/></a:effectStyle>';
  const ph = `${box(2, 'Title', '<p:ph type="title"/>', [838200, 420000, 10515600, 1000000], '', 'ctr')}${box(3, 'Content', '<p:ph type="body" idx="1"/>', [838200, 1600000, 10515600, 4600000], '', 't')}`, P = 'presentationml.';
  return zip([['[Content_Types].xml', types([['ppt/presentation.xml', P + 'presentation.main'], ['ppt/slideMasters/slideMaster1.xml', P + 'slideMaster'], ['ppt/slideLayouts/slideLayout1.xml', P + 'slideLayout'], ['ppt/theme/theme1.xml', 'theme'], ...list.map((_, i) => [`ppt/slides/slide${i + 1}.xml`, P + 'slide'])])], ['_rels/.rels', rels([['officeDocument', 'ppt/presentation.xml']])],
    ['ppt/_rels/presentation.xml.rels', rels([['slideMaster', 'slideMasters/slideMaster1.xml'], ['theme', 'theme/theme1.xml'], ...list.map((_, i) => ['slide', `slides/slide${i + 1}.xml`])])],
    ['ppt/presentation.xml', `${HEAD}<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${list.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`).join('')}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([['slideLayout', '../slideLayouts/slideLayout1.xml'], ['theme', '../theme/theme1.xml']])], ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([['slideMaster', '../slideMasters/slideMaster1.xml']])],
    ['ppt/slideMasters/slideMaster1.xml', `${HEAD}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr>${solid('FFFFFF')}<a:effectLst/></p:bgPr></p:bg><p:spTree>${NONE}${ph}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`],
    ['ppt/slideLayouts/slideLayout1.xml', `${HEAD}<p:sldLayout ${NS} type="obj"><p:cSld name="Title and Content"><p:spTree>${NONE}${ph.replace('type="body" ', '')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`],
    ['ppt/theme/theme1.xml', `${HEAD}<a:theme ${NS.split(' ')[0]} name="Pigent"><a:themeElements><a:clrScheme name="Pigent">${scheme}</a:clrScheme><a:fontScheme name="Pigent"><a:majorFont>${font}</a:majorFont><a:minorFont>${font}</a:minorFont></a:fontScheme><a:fmtScheme name="Pigent"><a:fillStyleLst>${plain.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${line.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${fx.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${plain.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`],
    ...list.flatMap((s, i) => [[`ppt/slides/slide${i + 1}.xml`, slide(s, i)], [`ppt/slides/_rels/slide${i + 1}.xml.rels`, rels([['slideLayout', '../slideLayouts/slideLayout1.xml']])]])]);
}
export const MAKERS = { '.docx': docx, '.xlsx': xlsx, '.pptx': pptx };

/* ---------- graphics for posts, stories and banners ---------- */
export const SIZES = { square: [1080, 1080], story: [1080, 1920], wide: [1600, 900] };
export const LOOKS = { sunny: ['#ffcb2e', '#1d1405', '#ff5c50'], ocean: ['#1f5eff', '#ffffff', '#ffcb2e'], forest: ['#0f5c41', '#f3fbea', '#c4f042'], berry: ['#ff6bb5', '#33061c', '#fff3c9'], night: ['#101319', '#f5f6f8', '#5cb0ff'], paper: ['#f6f1e6', '#1b1a17', '#e2502f'] };
const wide = s => [...s].reduce((n, c) => n + (c > '\u2e80' ? 1 : /[A-Z0-9MW@%&]/.test(c) ? .68 : /[ilj.,'!|:; ]/.test(c) ? .3 : .55), 0);
function wrap(text, size, max) {
  const out = ['']; for (const w of text.match(/[\u2e80-\uffef]|[^\s\u2e80-\uffef]+|\s+/g) || []) { if (wide(out.at(-1) + w) * size > max && out.at(-1).trim()) out.push(/^\s/.test(w) ? '' : w); else out[out.length - 1] += w; }
  return out.map(l => l.trim()).filter(Boolean);
}
export function design(v = {}) {
  const [W, H] = SIZES[v.size] || SIZES.square, [bg, ink, pop] = LOOKS[v.colors] || LOOKS.sunny, clean = (s, n) => bare(String(s ?? '')).replace(/\s+/g, ' ').trim().slice(0, n), title = clean(v.title, 140), text = clean(v.text, 260), label = clean(v.label, 40), foot = clean(v.footer, 60), pad = Math.round(Math.min(W, H) * .085), room = W - pad * 2; if (!title) throw new Error('A graphic needs a title.');
  let size = Math.round(Math.min(W, H) * .15), lines; const small = Math.round(Math.min(W, H) * .042), space = H * (text ? .5 : .62); do { lines = wrap(title, size, room); size -= 4; } while (size > 34 && (lines.length * size * 1.08 > space || lines.some(l => wide(l) * size > room))); size += 4;
  const body = text ? wrap(text, small, room * .92) : [], high = lines.length * size * 1.08 + (body.length ? small + body.length * small * 1.45 : 0); let y = Math.max(pad * 2.2 + size * .8, (H - high) / 2 + size * .8);
  const t = (s, X, Y, z, w, fill, more = '') => `<text x="${X}" y="${Math.round(Y)}" font-size="${z}" font-weight="${w}" fill="${fill}"${more}>${x(s)}</text>`, out = [`<rect width="${W}" height="${H}" fill="${bg}"/>`, `<circle cx="${W}" cy="0" r="${Math.round(Math.min(W, H) * .2)}" fill="${pop}"/>`];
  if (label) { const w = Math.round(wide(label) * small * .9 + small * 1.6); out.push(`<rect x="${pad}" y="${pad}" width="${w}" height="${Math.round(small * 2)}" rx="${small}" fill="${ink}"/>`, t(label, pad + small * .8, pad + small * 1.32, Math.round(small * .85), 700, bg)); }
  for (const l of lines) { out.push(t(l, pad, y, size, 800, ink, ' letter-spacing="-.02em"')); y += size * 1.08; } y += small * .6 - size * .3; for (const l of body) { out.push(t(l, pad, y, small, 500, ink)); y += small * 1.45; }
  out.push(`<rect x="${pad}" y="${H - pad - Math.round(small * 1.9)}" width="${Math.round(small * 2.4)}" height="${Math.round(small * .28)}" fill="${pop}"/>`); if (foot) out.push(t(foot, pad, H - pad, Math.round(small * .9), 600, ink));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Figtree, Inter, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif">${out.join('')}</svg>`;
}
