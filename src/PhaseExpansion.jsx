import { useEffect, useMemo, useState } from "react";
import { FiTarget, FiTrendingUp, FiMessageSquare, FiDownload, FiUpload, FiLightbulb } from "react-icons/fi";
import "./phase-expansion.css";

const makeId = () => globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2);
const todayKey = () => {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
};
const encoder = new TextEncoder();
const crc32 = bytes => {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ -1) >>> 0;
};
const u16 = (view, offset, value) => view.setUint16(offset, value, true);
const u32 = (view, offset, value) => view.setUint32(offset, value, true);
function makeZip(filename, text) {
  const name = encoder.encode(filename), data = encoder.encode(text), crc = crc32(data);
  const local = new Uint8Array(30 + name.length + data.length), lv = new DataView(local.buffer);
  u32(lv, 0, 0x04034b50); u16(lv, 4, 20); u16(lv, 6, 0); u16(lv, 8, 0);
  u32(lv, 14, crc); u32(lv, 18, data.length); u32(lv, 22, data.length);
  u16(lv, 26, name.length); u16(lv, 28, 0); local.set(name, 30); local.set(data, 30 + name.length);
  const central = new Uint8Array(46 + name.length), cv = new DataView(central.buffer);
  u32(cv, 0, 0x02014b50); u16(cv, 4, 20); u16(cv, 6, 20); u16(cv, 8, 0); u16(cv, 10, 0);
  u32(cv, 16, crc); u32(cv, 20, data.length); u32(cv, 24, data.length);
  u16(cv, 28, name.length); u16(cv, 30, 0); u16(cv, 32, 0); u16(cv, 34, 0); u16(cv, 36, 0); u32(cv, 38, 0); u32(cv, 42, 0);
  central.set(name, 46);
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  u32(ev, 0, 0x06054b50); u16(ev, 8, 1); u16(ev, 10, 1); u32(ev, 12, central.length); u32(ev, 16, local.length); u16(ev, 20, 0);
  return new Blob([local, central, end], { type: "application/zip" });
}
async function readStoredZip(file) {
  const bytes = new Uint8Array(await file.arrayBuffer()), view = new DataView(bytes.buffer);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Invalid ZIP backup.");
  const count = view.getUint16(eocd + 10, true), centralOffset = view.getUint32(eocd + 16, true);
  let cursor = centralOffset;
  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error("Invalid ZIP directory.");
    const method = view.getUint16(cursor + 10, true), compressed = view.getUint32(cursor + 20, true);
    const nameLength = view.getUint16(cursor + 28, true), extraLength = view.getUint16(cursor + 30, true), commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const name = new TextDecoder().decode(bytes.slice(cursor + 46, cursor + 46 + nameLength));
    if (name === "notemap-workspace.json") {
      if (method !== 0) throw new Error("This ZIP compression format is not supported.");
      const localName = view.getUint16(localOffset + 26, true), localExtra = view.getUint16(localOffset + 28, true);
      const start = localOffset + 30 + localName + localExtra;
      return JSON.parse(new TextDecoder().decode(bytes.slice(start, start + compressed)));
    }
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  throw new Error("Workspace JSON was not found in this ZIP.");
}

export default function PhaseExpansion({ data, stats, request, refresh, setMessage, busy }) {
  const [goal, setGoal] = useState(60);
  const [goalBusy, setGoalBusy] = useState(false);
  const [annotationTitle, setAnnotationTitle] = useState("");
  const [annotationText, setAnnotationText] = useState("");
  const [annotationNote, setAnnotationNote] = useState("");
  const [fileBusy, setFileBusy] = useState(false);
  const [period, setPeriod] = useState("month");

  useEffect(() => {
    request().then(payload => setGoal(Number(payload.workspace?.dailyGoal) || 60)).catch(() => {});
  }, [request]);

  const todayMinutes = Number(stats?.todayStudyMinutes) || 0;
  const goalPercent = Math.min(100, Math.round(todayMinutes / Math.max(1, goal) * 100));
  const today = todayKey();
  const monthStats = useMemo(() => {
    const days = period === "week" ? 7 : period === "month" ? 30 : 90;
    const map = new Map();
    const now = new Date();
    for (const session of data.pomodoroSessions || []) {
      const key = String(session.completedAt || session.createdAt || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
      const age = Math.floor((new Date(now.toDateString()) - new Date(key + "T00:00:00")) / 86400000);
      if (age >= 0 && age < days) map.set(key, (map.get(key) || 0) + Math.max(0, Number(session.durationMinutes) || 0));
    }
    return Array.from({ length: days }, (_, i) => {
      const d = new Date(); d.setDate(d.getDate() - (days - 1 - i));
      const key = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
      return { date: key, minutes: map.get(key) || 0 };
    });
  }, [data.pomodoroSessions, period]);
  const annotations = (data.bookmarks || []).filter(item => item.kind === "annotation");
  const dueCards = (data.flashcards || []).filter(card => !card.nextReviewAt || new Date(card.nextReviewAt).getTime() <= Date.now());
  const recommendations = [
    ...(dueCards.length ? [{ title: "Clear your revision queue", detail: dueCards.length + " flashcards are due. Review them today.", action: "flashcards" }] : []),
    ...((stats?.weakestTopics || []).slice(0, 2).map(item => ({ title: "Strengthen " + item.topic, detail: "Your average quiz score is " + item.averageScore + "%. Revisit notes and practise questions.", action: "assistant" }))),
    ...((data.notes || []).filter(note => !(data.flashcards || []).some(card => String(card.noteId || "") === String(note.id))).slice(0, 2).map(note => ({ title: "Create recall cards", detail: "Turn “" + (note.title || "Untitled note") + "” into active-recall flashcards.", action: "flashcards" })))
  ].slice(0, 5);

  const exportZip = async () => {
    setFileBusy(true);
    try {
      const payload = { format: "notemap-ai-workspace", version: 2, exportedAt: new Date().toISOString(), workspace: data };
      const blob = makeZip("notemap-workspace.json", JSON.stringify(payload, null, 2));
      const url = URL.createObjectURL(blob), anchor = document.createElement("a");
      anchor.href = url; anchor.download = "notemap-ai-backup-" + today + ".zip";
      document.body.appendChild(anchor); anchor.click(); anchor.remove(); URL.revokeObjectURL(url);
      setMessage("ZIP workspace backup exported.");
    } catch (error) { setMessage(error.message || "Could not export ZIP backup."); }
    finally { setFileBusy(false); }
  };
  const importZip = async event => {
    const file = event.target.files?.[0]; event.target.value = "";
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) { setMessage("ZIP backup must be smaller than 8 MB."); return; }
    setFileBusy(true);
    try {
      const parsed = await readStoredZip(file);
      const incoming = parsed?.format === "notemap-ai-workspace" ? parsed.workspace : parsed;
      if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) throw new Error("Invalid NoteMap workspace backup.");
      const collections = ["notes","collections","studyPlans","quizAttempts","flashcards","bookmarks","knowledgeGraph","pomodoroSessions","calendarEvents","studyEvents","templates"];
      for (const collection of collections) {
        if (incoming[collection] === undefined) continue;
        if (!Array.isArray(incoming[collection]) || incoming[collection].length > 5000) throw new Error("Invalid " + collection + " data.");
        let chunk = [], chunkBytes = 0;
        for (const raw of incoming[collection]) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid record in " + collection + ".");
          const item = { ...raw, id: String(raw.id || makeId()) };
          const itemBytes = encoder.encode(JSON.stringify(item)).length;
          if (itemBytes > 100_000) throw new Error("A record in " + collection + " exceeds the 100 KB limit.");
          if (chunk.length >= 20 || chunkBytes + itemBytes > 90_000) {
            await request({ action: "upsert-many", collection, items: chunk }); chunk = []; chunkBytes = 0;
          }
          chunk.push(item); chunkBytes += itemBytes;
        }
        if (chunk.length) await request({ action: "upsert-many", collection, items: chunk });
      }
      await refresh(); setMessage("ZIP backup restored into your cloud workspace. Matching IDs were updated.");
    } catch (error) { setMessage(error.message || "Could not import ZIP backup."); }
    finally { setFileBusy(false); }
  };
  const saveGoal = async event => {
    event.preventDefault(); setGoalBusy(true);
    try {
      const result = await request({ action: "set-daily-goal", dailyGoal: goal });
      setGoal(Number(result.dailyGoal) || goal); setMessage("Daily study goal updated.");
    } catch (error) { setMessage(error.message); }
    finally { setGoalBusy(false); }
  };
  const addAnnotation = async event => {
    event.preventDefault();
    if (annotationTitle.trim().length < 2 || annotationText.trim().length < 2) return;
    try {
      await request({ action: "upsert", collection: "bookmarks", item: { id: makeId(), kind: "annotation", title: annotationTitle.trim(), content: annotationText.trim(), noteId: annotationNote || null, createdAt: new Date().toISOString() } });
      setAnnotationTitle(""); setAnnotationText(""); setAnnotationNote(""); await refresh(); setMessage("Annotation saved to your cloud workspace.");
    } catch (error) { setMessage(error.message); }
  };

  useEffect(() => {
    const onKey = event => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "e") {
        event.preventDefault(); exportZip();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return <div className="phase-expansion">
    <div className="phase-expansion-grid">
      <section className="phase-tool-card">
        <div className="phase-tool-heading"><FiTarget /><div><h3>Daily study goal</h3><p>Set a realistic target and track today's focus time.</p></div></div>
        <form onSubmit={saveGoal} className="phase-goal-form"><label htmlFor="daily-study-goal">Target minutes per day</label><div><input id="daily-study-goal" type="number" min="10" max="600" step="5" value={goal} onChange={e => setGoal(Math.max(10, Math.min(600, Number(e.target.value) || 10)))} /><button disabled={goalBusy || busy}>Save goal</button></div></form>
        <div className="phase-goal-track"><span style={{ width: goalPercent + "%" }} /></div><strong>{todayMinutes} / {goal} minutes · {goalPercent}%</strong>
      </section>
      <section className="phase-tool-card">
        <div className="phase-tool-heading"><FiTrendingUp /><div><h3>Study consistency</h3><p>Recorded focus time over the selected period.</p></div></div>
        <select value={period} onChange={e => setPeriod(e.target.value)} aria-label="Analytics period"><option value="week">Last 7 days</option><option value="month">Last 30 days</option><option value="quarter">Last 90 days</option></select>
        <div className="phase-month-chart" role="img" aria-label={period + " study time chart"}>{monthStats.map(day => <div key={day.date} title={day.date + ": " + day.minutes + " minutes"}><span style={{ height: Math.max(3, Math.min(100, day.minutes / Math.max(30, ...monthStats.map(x => x.minutes)) * 100)) + "%" }} /></div>)}</div>
        <small>{monthStats.reduce((sum, day) => sum + day.minutes, 0)} minutes recorded · {monthStats.filter(day => day.minutes > 0).length} active days</small>
      </section>
    </div>
    <section className="phase-tool-card">
      <div className="phase-tool-heading"><FiLightbulb /><div><h3>Personalized revision recommendations</h3><p>Suggestions based on your due cards, notes and quiz performance.</p></div></div>
      {recommendations.length ? <div className="phase-recommendations">{recommendations.map((item, index) => <article key={item.title + index}><div><strong>{item.title}</strong><p>{item.detail}</p></div><span>{item.action === "assistant" ? "Study Assistant" : "Flashcards"}</span></article>)}</div> : <p className="phase-muted">Add notes, review flashcards and complete quizzes to unlock useful revision recommendations.</p>}
    </section>
    <section className="phase-tool-card">
      <div className="phase-tool-heading"><FiMessageSquare /><div><h3>Personal annotations</h3><p>Save your own comments against a note without changing its original content.</p></div></div>
      <form className="phase-annotation-form" onSubmit={addAnnotation}>
        <input value={annotationTitle} onChange={e => setAnnotationTitle(e.target.value)} placeholder="Annotation title" aria-label="Annotation title" maxLength={120} />
        <select value={annotationNote} onChange={e => setAnnotationNote(e.target.value)} aria-label="Attach annotation to a note"><option value="">General annotation</option>{(data.notes || []).map(note => <option key={note.id} value={String(note.id)}>{note.title || "Untitled note"}</option>)}</select>
        <textarea value={annotationText} onChange={e => setAnnotationText(e.target.value)} placeholder="Write your explanation, reminder or personal example…" aria-label="Annotation content" rows={3} maxLength={3000} />
        <button disabled={busy || annotationTitle.trim().length < 2 || annotationText.trim().length < 2}>Save annotation</button>
      </form>
      <div className="phase-annotation-list">{annotations.map(item => <article key={item.id}><div><strong>{item.title}</strong><p>{item.content}</p><small>{(data.notes || []).find(note => String(note.id) === String(item.noteId))?.title || "General note"}</small></div><button type="button" onClick={() => request({ action: "trash", collection: "bookmarks", id: String(item.id) }).then(refresh).then(() => setMessage("Annotation moved to Recycle bin.")).catch(error => setMessage(error.message))}>Delete</button></article>)}{!annotations.length && <p className="phase-muted">No personal annotations yet.</p>}</div>
    </section>
    <section className="phase-tool-card phase-backup-card">
      <div className="phase-tool-heading"><FiDownload /><div><h3>Workspace ZIP backup</h3><p>Export or restore your learning data. Imports merge by record ID and never delete cloud-only records.</p></div></div>
      <div className="phase-backup-actions"><button type="button" onClick={exportZip} disabled={fileBusy}><FiDownload /> {fileBusy ? "Preparing…" : "Export ZIP"}</button><label><FiUpload /> Import ZIP<input type="file" accept=".zip,application/zip" onChange={importZip} disabled={fileBusy} /></label></div>
      <small>Keyboard shortcut: Ctrl + Shift + E · Backup includes notes, collections, flashcards, quizzes, study history, bookmarks and templates.</small>
    </section>
  </div>;
}
