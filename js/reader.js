// =====================================================================
// 파일에서 글자 꺼내기 (PDF · DOCX · HWPX · HWP)
// 모든 처리는 이 브라우저 안에서만 이루어지며, 파일을 어디에도 보내지 않습니다.
//
// 사용법: const { text, pages } = await readDocument(file);
// 읽을 수 없는 파일이면 사용자에게 보여줄 한국어 메시지와 함께 오류를 냅니다.
// =====================================================================
(function () {
  'use strict';

  class ReadError extends Error {}

  async function readDocument(file) {
    const ext = file.name.split('.').pop().toLowerCase();
    if (file.size === 0) throw new ReadError('빈 파일입니다(0바이트). 파일이 제대로 저장되었는지 확인해 주세요.');
    const buf = new Uint8Array(await file.arrayBuffer());
    let out;
    try {
      if (ext === 'pdf') out = await readPdf(buf);
      else if (ext === 'docx') out = { text: await readDocx(buf) };
      else if (ext === 'hwpx') out = { text: await readHwpx(buf) };
      else if (ext === 'hwp') out = { text: await readHwp(buf) };
      else if (ext === 'doc') throw new ReadError('예전 워드 형식(.doc)은 읽을 수 없습니다. 워드에서 ‘다른 이름으로 저장 → .docx’로 바꾼 뒤 올려 주세요.');
      else throw new ReadError('지원하지 않는 파일입니다. PDF, DOCX, HWP, HWPX 파일을 올려 주세요.');
    } catch (e) {
      if (e instanceof ReadError) throw e;
      console.error(e);
      throw new ReadError('파일을 읽는 중 문제가 생겼습니다. 파일이 손상되었거나 형식이 확장자와 다를 수 있습니다.');
    }
    out.text = tidy(out.text);
    if (out.text.replace(/\s/g, '').length < 20) {
      throw new ReadError(ext === 'pdf'
        ? '글자를 찾지 못했습니다. 스캔(사진)으로 만든 PDF인 것 같습니다. 원본 한글·워드 파일이나, 글자를 복사할 수 있는 PDF로 올려 주세요.'
        : '파일에서 글자를 찾지 못했습니다. 내용이 비어 있는지 확인해 주세요.');
    }
    return out;
  }

  // 공백 정리: 줄 끝 공백 제거, 빈 줄 3개 이상은 2개로
  function tidy(t) {
    return t.replace(/\r\n?/g, '\n')
      .replace(/[\u00a0\u2002-\u200a\u3000]/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  // ------------------------------------------------------------------
  // 압축 풀기 (브라우저 기본 기능 사용)
  // ------------------------------------------------------------------
  // 압축 뒤에 남는 군더더기 바이트가 있어도 이미 풀린 내용은 살립니다.
  async function inflateRaw(bytes) {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(bytes).catch(() => {});
    writer.close().catch(() => {});
    const reader = ds.readable.getReader();
    const chunks = []; let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value); total += value.length;
      }
    } catch (e) {
      if (!total) throw e;
    }
    const out = new Uint8Array(total); let p = 0;
    for (const c of chunks) { out.set(c, p); p += c.length; }
    return out;
  }

  // ------------------------------------------------------------------
  // ZIP 읽기 (DOCX, HWPX는 ZIP 묶음 파일입니다)
  // ------------------------------------------------------------------
  function zipEntries(buf) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    const entries = {};
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = dec.decode(buf.subarray(p + 46, p + 46 + nlen));
      entries[name] = { method, csize, local };
      p += 46 + nlen + elen + clen;
    }
    return {
      names: Object.keys(entries),
      async read(name) {
        const e = entries[name];
        if (!e) return null;
        const lp = e.local;
        const start = lp + 30 + dv.getUint16(lp + 26, true) + dv.getUint16(lp + 28, true);
        const data = buf.subarray(start, start + e.csize);
        const raw = e.method === 0 ? data : await inflateRaw(data);
        return new TextDecoder().decode(raw);
      }
    };
  }

  // XML 문서에서 글자만 뽑기 (워드·한글 공통)
  // p = 문단, t = 글자, tab = 탭, br/lineBreak = 줄바꿈
  function xmlToText(xml) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    let out = '';
    let cell = 0; // 표 칸 안에 있는지 (칸 안의 문단은 한 줄로 이어 붙임)
    const SKIP = new Set(['pPr', 'rPr', 'sectPr', 'instrText', 'delText', 'linesegarray', 'ctrl', 'secPr']);
    (function walk(node, inT) {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) { if (inT) out += c.nodeValue; continue; }
        if (c.nodeType !== 1) continue;
        const n = c.localName;
        if (SKIP.has(n)) continue;
        if (n === 't') walk(c, true);
        else if (n === 'tab') out += '\t';
        else if (n === 'br' || n === 'lineBreak' || n === 'cr') out += '\n';
        else if (n === 'p') { walk(c, false); out += cell ? ' ' : '\n'; }
        else if (n === 'tc') { cell++; walk(c, false); cell--; out = out.replace(/ +$/, '') + '\t'; } // 표 칸
        else if (n === 'tr') { walk(c, false); out = out.replace(/\t$/, '') + (cell ? ' ' : '\n'); } // 표 줄
        else walk(c, inT);
      }
    })(doc.documentElement, false);
    return out;
  }

  async function readDocx(buf) {
    const zip = zipEntries(buf);
    const xml = await zip.read('word/document.xml');
    if (!xml) throw new ReadError('워드 파일 안에서 본문을 찾지 못했습니다.');
    return xmlToText(xml);
  }

  async function readHwpx(buf) {
    const zip = zipEntries(buf);
    const sections = zip.names
      .filter(n => /^Contents\/section\d+\.xml$/i.test(n))
      .sort((a, b) => parseInt(a.match(/\d+/)[0]) - parseInt(b.match(/\d+/)[0]));
    if (!sections.length) throw new ReadError('한글(HWPX) 파일 안에서 본문을 찾지 못했습니다.');
    let text = '';
    for (const s of sections) text += xmlToText(await zip.read(s)) + '\n';
    return text;
  }

  // ------------------------------------------------------------------
  // HWP (한글 2002~ 기본 형식) 읽기
  // HWP 파일은 '복합 문서(CFB)'라는 상자 안에 여러 묶음이 들어 있는 구조입니다.
  // ------------------------------------------------------------------
  function cfbOpen(buf) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    if (dv.getUint32(0, true) !== 0xe011cfd0 || dv.getUint32(4, true) !== 0xe11ab1a1) throw new Error('not cfb');
    const ss = 1 << dv.getUint16(0x1e, true);       // 큰 칸 크기 (보통 512)
    const mss = 1 << dv.getUint16(0x20, true);      // 작은 칸 크기 (보통 64)
    const nFat = dv.getUint32(0x2c, true);
    const dirStart = dv.getUint32(0x30, true);
    const cutoff = dv.getUint32(0x38, true);
    const miniFatStart = dv.getUint32(0x3c, true);
    let difatSec = dv.getUint32(0x44, true);
    const secOff = s => (s + 1) * ss;

    // FAT(칸 연결표) 만들기
    const fatSecs = [];
    for (let i = 0; i < 109 && fatSecs.length < nFat; i++) fatSecs.push(dv.getUint32(0x4c + i * 4, true));
    let guard = 0;
    while (fatSecs.length < nFat && difatSec < 0xfffffffa && guard++ < 10000) {
      const o = secOff(difatSec), per = ss / 4 - 1;
      for (let i = 0; i < per && fatSecs.length < nFat; i++) fatSecs.push(dv.getUint32(o + i * 4, true));
      difatSec = dv.getUint32(o + per * 4, true);
    }
    const fat = [];
    for (const s of fatSecs) { const o = secOff(s); for (let i = 0; i < ss / 4; i++) fat.push(dv.getUint32(o + i * 4, true)); }

    const chain = (start, table) => {
      const out = []; let s = start, g = 0;
      while (s < 0xfffffffa && g++ < 1e6) { out.push(s); s = table[s]; }
      return out;
    };
    const readBig = (start, size) => {
      const out = new Uint8Array(size); let pos = 0;
      for (const s of chain(start, fat)) {
        const n = Math.min(ss, size - pos); if (n <= 0) break;
        out.set(buf.subarray(secOff(s), secOff(s) + n), pos); pos += n;
      }
      return out;
    };

    // 목록(디렉터리) 읽기
    const dirBytes = (() => { const c = chain(dirStart, fat); return readBig(dirStart, c.length * ss); })();
    const ddv = new DataView(dirBytes.buffer);
    const entries = [];
    for (let o = 0; o + 128 <= dirBytes.length; o += 128) {
      const nl = ddv.getUint16(o + 0x40, true);
      let name = '';
      for (let i = 0; i + 2 < nl; i += 2) name += String.fromCharCode(ddv.getUint16(o + i, true));
      entries.push({
        name, type: dirBytes[o + 0x42],
        left: ddv.getUint32(o + 0x44, true), right: ddv.getUint32(o + 0x48, true), child: ddv.getUint32(o + 0x4c, true),
        start: ddv.getUint32(o + 0x74, true), size: ddv.getUint32(o + 0x78, true)
      });
    }
    const root = entries[0];
    const miniStream = readBig(root.start, root.size);
    const miniFat = [];
    if (miniFatStart < 0xfffffffa) {
      const c = chain(miniFatStart, fat);
      const b = readBig(miniFatStart, c.length * ss), bdv = new DataView(b.buffer);
      for (let i = 0; i < b.length / 4; i++) miniFat.push(bdv.getUint32(i * 4, true));
    }

    // 경로 → 항목 (예: "BodyText/Section0")
    const paths = {};
    (function walkTree(idx, prefix, seen) {
      if (idx >= entries.length || seen.has(idx)) return;
      seen.add(idx);
      const e = entries[idx];
      walkTree(e.left, prefix, seen); walkTree(e.right, prefix, seen);
      const p = prefix + e.name;
      paths[p] = e;
      if (e.type === 1 || e.type === 5) walkTree(e.child, e.type === 5 ? '' : p + '/', seen);
    })(root.child, '', new Set());

    return {
      paths: Object.keys(paths),
      read(path) {
        const e = paths[path];
        if (!e) return null;
        if (e.size < cutoff) {
          const out = new Uint8Array(e.size); let pos = 0;
          for (const s of chain(e.start, miniFat)) {
            const n = Math.min(mss, e.size - pos); if (n <= 0) break;
            out.set(miniStream.subarray(s * mss, s * mss + n), pos); pos += n;
          }
          return out;
        }
        return readBig(e.start, e.size);
      }
    };
  }

  async function readHwp(buf) {
    let cfb;
    try { cfb = cfbOpen(buf); }
    catch (e) {
      // 이름만 .hwp이고 실제로는 HWPX(ZIP)인 경우
      if (buf[0] === 0x50 && buf[1] === 0x4b) return readHwpx(buf);
      throw new ReadError('한글 파일 형식이 아닙니다. 아주 오래된 한글(97 이전) 파일이면 최신 한글에서 다시 저장해 주세요.');
    }
    const header = cfb.read('FileHeader');
    if (!header) throw new ReadError('한글 파일 정보를 찾지 못했습니다.');
    const flags = new DataView(header.buffer, header.byteOffset).getUint32(36, true);
    const compressed = (flags & 1) !== 0;
    if (flags & 2) throw new ReadError('암호가 걸린 한글 파일입니다. 한글에서 암호를 해제한 뒤 올려 주세요.');
    if (flags & 4) throw new ReadError('‘배포용 문서’로 저장된 한글 파일은 내용을 읽을 수 없습니다. 원본 파일을 올리거나 PDF로 저장해 올려 주세요.');

    const sections = cfb.paths
      .filter(p => /^BodyText\/Section\d+$/.test(p))
      .sort((a, b) => parseInt(a.match(/\d+$/)[0]) - parseInt(b.match(/\d+$/)[0]));
    if (!sections.length) throw new ReadError('한글 파일 안에서 본문을 찾지 못했습니다.');

    let text = '';
    for (const s of sections) {
      let data = cfb.read(s);
      if (compressed) data = await inflateRaw(data);
      text += hwpRecordsToText(data);
    }
    return text;
  }

  // 본문 묶음 안의 '기록'들 중 문단 글자(PARA_TEXT, 번호 67)만 골라 읽기
  function hwpRecordsToText(data) {
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let p = 0, out = '';
    while (p + 4 <= data.length) {
      const h = dv.getUint32(p, true); p += 4;
      const tag = h & 0x3ff;
      let size = h >>> 20;
      if (size === 0xfff) { size = dv.getUint32(p, true); p += 4; }
      if (tag === 67) out += hwpParaText(dv, p, size) + '\n';
      p += size;
    }
    return out;
  }

  // 한글 문단 글자: 2바이트씩 한 글자. 0~31번은 표·그림 같은 '조종 문자'
  function hwpParaText(dv, start, size) {
    let s = '';
    const end = start + size;
    for (let i = start; i + 1 < end;) {
      const c = dv.getUint16(i, true);
      if (c >= 32) { s += String.fromCharCode(c); i += 2; continue; }
      if (c === 9) { s += '\t'; i += 16; continue; }                  // 탭 (8글자 크기)
      if (c === 10) { s += '\n'; i += 2; continue; }                 // 줄바꿈
      if (c === 13) { i += 2; continue; }                            // 문단 끝
      if (c === 24 || c === 30 || c === 31) { s += c === 24 ? '-' : ' '; i += 2; continue; } // 하이픈·묶음 빈칸
      if ([0, 25, 26, 27, 28, 29].includes(c)) { i += 2; continue; }  // 1글자짜리 조종 문자
      i += 16;                                                       // 나머지 조종 문자는 8글자 크기
    }
    return s;
  }

  // ------------------------------------------------------------------
  // PDF 읽기 (Mozilla pdf.js 사용 — 필요할 때만 불러옵니다)
  // ------------------------------------------------------------------
  const base = (document.currentScript && document.currentScript.src || location.href).replace(/[^/]*$/, '');
  let pdfjsReady = null;
  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = () => rej(new Error('load ' + src));
      document.head.appendChild(s);
    });
  }
  function loadPdfjs() {
    if (!pdfjsReady) {
      pdfjsReady = (async () => {
        await loadScript(base + 'vendor/pdfjs/pdf.min.js');
        const lib = window.pdfjsLib;
        lib.GlobalWorkerOptions.workerSrc = base + 'vendor/pdfjs/pdf.worker.min.js';
        // 내 컴퓨터에서 파일로 바로 연 경우(file://)에는 보조 작업자를 쓸 수 없어 화면 쪽에서 처리
        if (location.protocol === 'file:') await loadScript(base + 'vendor/pdfjs/pdf.worker.min.js');
        return lib;
      })();
      pdfjsReady.catch(() => { pdfjsReady = null; });
    }
    return pdfjsReady;
  }

  async function readPdf(buf) {
    const lib = await loadPdfjs();
    let pdf;
    try {
      pdf = await lib.getDocument({
        data: buf,
        cMapUrl: base + 'vendor/pdfjs/cmaps/',
        cMapPacked: true,
        isEvalSupported: false
      }).promise;
    } catch (e) {
      if (e && e.name === 'PasswordException') throw new ReadError('암호가 걸린 PDF입니다. 암호를 해제한 뒤 올려 주세요.');
      throw e;
    }
    let text = '';
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const tc = await page.getTextContent();
      let lastY = null;
      for (const it of tc.items) {
        if (!('str' in it) || it.str === '') continue;
        const y = it.transform[5];
        // 줄 높이가 바뀌면 줄바꿈
        if (lastY !== null && Math.abs(y - lastY) > 2) text += '\n';
        text += it.str;
        lastY = y;
      }
      text += '\n\n';
    }
    const pages = pdf.numPages;
    pdf.destroy();
    return { text, pages };
  }

  window.readDocument = readDocument;
  window.ReadError = ReadError;
})();
