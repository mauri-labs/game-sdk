const EOCD = 0x06054b50;
const CEN = 0x02014b50;

function patterns(list) {
  return Array.isArray(list) ? list.filter((p) => typeof p === "string") : [];
}

/** Exact path, or directory prefix when the rule ends with `/`. */
export function matchesRule(path, rule) {
  if (rule.endsWith("/"))
    return path === rule.slice(0, -1) || path.startsWith(rule);
  return path === rule;
}

export function classifyPath(path, source = {}) {
  for (const rule of patterns(source.deferred))
    if (matchesRule(path, rule)) return "deferred";
  for (const rule of patterns(source.demand))
    if (matchesRule(path, rule)) return "demand";
  return "critical";
}

/** Read path / raw / compressed sizes from a zip central directory. */
export function zipEntrySizes(zip) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = zip.byteLength - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Invalid zip: missing end record");
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const entries = [];
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(offset, true) !== CEN)
      throw new Error("Invalid zip: bad central directory");
    const deflate = view.getUint32(offset + 20, true);
    const raw = view.getUint32(offset + 24, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const start = offset + 46;
    const path = decoder.decode(zip.subarray(start, start + nameLen));
    entries.push({ path, raw, deflate });
    offset = start + nameLen + extraLen + commentLen;
  }
  return entries;
}

export function sizeReport(zip, source = {}) {
  const entries = zipEntrySizes(zip).map((entry) => ({
    ...entry,
    category: classifyPath(entry.path, source),
  }));
  let critical = 0;
  for (const entry of entries)
    if (entry.category === "critical") critical += entry.deflate;
  return {
    archive: zip.byteLength,
    critical,
    entries,
  };
}

export function sizeLog(label, report) {
  return (
    "size " +
    label +
    ": archive=" +
    report.archive +
    " critical≈" +
    report.critical
  );
}
