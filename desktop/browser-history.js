"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { atomicWriteTextSync } = require("./utils");

const PERSIST_DEBOUNCE_MS = 150;

let historyFile = "";
let visits = [];
let visitById = new Map();
let dirty = false;
let persistTimer = null;
let writeChain = Promise.resolve();
let generation = 0;
let writeRevision = 0;

function clearPersistTimer() {
  if (!persistTimer) return;
  clearTimeout(persistTimer);
  persistTimer = null;
}

function rebuildIndex() {
  visitById = new Map();
  for (const visit of visits) {
    if (visit && visit.id) visitById.set(visit.id, visit);
  }
}

function parentExists(filePath) {
  if (!filePath) return false;
  try {
    return fs.existsSync(path.dirname(filePath));
  } catch {
    return false;
  }
}

function serializeVisits(list) {
  return `${JSON.stringify(list)}\n`;
}

function flushSync() {
  clearPersistTimer();
  if (!dirty || !historyFile) return false;
  if (!parentExists(historyFile)) {
    dirty = false;
    return false;
  }
  const revision = writeRevision;
  atomicWriteTextSync(historyFile, serializeVisits(visits));
  if (revision === writeRevision) dirty = false;
  return true;
}

async function flush() {
  clearPersistTimer();
  if (!dirty || !historyFile) {
    await writeChain;
    return false;
  }
  const targetFile = historyFile;
  const opGen = generation;
  const revision = writeRevision;
  const dir = path.dirname(targetFile);
  if (!parentExists(targetFile)) {
    if (opGen === generation && revision === writeRevision) dirty = false;
    await writeChain;
    return false;
  }
  const payload = serializeVisits(visits);
  const writeOp = async () => {
    if (opGen !== generation || !parentExists(targetFile)) return;
    const tempFile = path.join(dir, `.${path.basename(targetFile)}.${process.pid}.${opGen}.${revision}.tmp`);
    try {
      await fs.promises.writeFile(tempFile, payload, "utf8");
      if (opGen !== generation || !parentExists(targetFile)) {
        await fs.promises.rm(tempFile, { force: true }).catch(() => {});
        return;
      }
      await fs.promises.rename(tempFile, targetFile);
      if (opGen === generation && revision === writeRevision) dirty = false;
    } catch {
      await fs.promises.rm(tempFile, { force: true }).catch(() => {});
    }
  };
  writeChain = writeChain.then(writeOp, writeOp);
  await writeChain;
  return true;
}

function schedulePersist() {
  dirty = true;
  writeRevision++;
  clearPersistTimer();
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void flush();
  }, PERSIST_DEBOUNCE_MS);
  persistTimer.unref?.();
}

function init(file) {
  if (dirty && historyFile && parentExists(historyFile)) {
    flushSync();
  } else {
    clearPersistTimer();
    dirty = false;
  }
  generation++;
  historyFile = file;
  visits = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
  rebuildIndex();
}

function recordVisit(url, title, source) {
  if (url === "about:blank") return null;
  const visit = { id: crypto.randomUUID(), url, title, visitTime: Date.now(), source };
  visits.unshift(visit);
  visitById.set(visit.id, visit);
  schedulePersist();
  return visit.id;
}

function updateTitle(id, title) {
  if (!id) return;
  const existing = visitById.get(id);
  if (!existing) return;
  existing.title = title;
  schedulePersist();
}

function search({ text = "", source = "all" } = {}) {
  const query = text.trim().toLocaleLowerCase();
  return visits.filter((visit) => (source === "all" || visit.source === source)
    && `${visit.title} ${visit.url}`.toLocaleLowerCase().includes(query));
}

function remove(ids) {
  const selectedDays = new Set(visits.filter((visit) => ids.includes(visit.id))
    .map((visit) => `${visit.url}\0${new Date(visit.visitTime).toDateString()}`));
  visits = visits.filter((visit) => !selectedDays.has(`${visit.url}\0${new Date(visit.visitTime).toDateString()}`));
  rebuildIndex();
  schedulePersist();
  return true;
}

function clear() {
  visits = [];
  visitById.clear();
  schedulePersist();
  return true;
}

function importVisits(entries) {
  const existing = new Set(visits.map(visit => `${visit.url}\0${visit.visitTime}`));
  const imported = [];
  for (const entry of entries) {
    const key = `${entry.url}\0${entry.visitTime}`;
    if (existing.has(key)) continue;
    existing.add(key);
    imported.push({ ...entry, id: crypto.randomUUID(), source: "other" });
  }
  if (imported.length) {
    visits = [...imported, ...visits].sort((left, right) => right.visitTime - left.visitTime);
    rebuildIndex();
    schedulePersist();
  }
  return { imported: imported.length, skippedExisting: entries.length - imported.length };
}

module.exports = { init, recordVisit, updateTitle, search, remove, clear, importVisits, flush, flushSync };
