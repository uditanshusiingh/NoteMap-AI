import { useCallback, useEffect, useMemo, useState } from "react";
import PhaseExpansion from "./PhaseExpansion.jsx";
import { FiBookOpen, FiCalendar, FiClock, FiGitBranch, FiSearch, FiTrash2, FiRotateCcw, FiZap, FiBookmark, FiPlus, FiCheckCircle } from "react-icons/fi";

const EMPTY = { flashcards: [], bookmarks: [], knowledgeGraph: [], pomodoroSessions: [], calendarEvents: [], studyEvents: [], recycleBin: [], templates: [], notes: [], collections: [], studyPlans: [], quizAttempts: [] };
const TABS = [
  ["assistant", "AI Assistant"], ["flashcards", "Flashcards"], ["exam", "Exam Mode"], ["calendar", "Study calendar"], ["focus", "Focus timer"],
  ["analytics", "Analytics"], ["graph", "Knowledge graph"], ["bookmarks", "Bookmarks"],
  ["templates", "Templates"], ["trash", "Recycle bin"], ["goals", "Goals & insights"]
];
const makeId = () => globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2);

export default function UnifiedLearning({ authenticated, onRequireLogin, onOpenAssistant }) {
  const [tab, setTab] = useState("flashcards");
  const [data, setData] = useState(EMPTY);
  const [stats, setStats] = useState({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [query, setQuery] = useState("");
  const [assistantQuestion, setAssistantQuestion] = useState("");
  const [assistantAnswer, setAssistantAnswer] = useState("");
  const [assistantSources, setAssistantSources] = useState([]);
  const [assistantBusy, setAssistantBusy] = useState(false);
  const [selectedNoteIds, setSelectedNoteIds] = useState([]);
  const [results, setResults] = useState(null);
  const [front, setFront] = useState("");
  const [aiTopic, setAiTopic] = useState("");
  const [flashcardSourceNoteId, setFlashcardSourceNoteId] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [back, setBack] = useState("");
  const [eventTitle, setEventTitle] = useState("");
  const [eventDate, setEventDate] = useState(new Date().toISOString().slice(0, 10));
  const [graphTitle, setGraphTitle] = useState("");
  const [graphFrom, setGraphFrom] = useState("");
  const [graphTo, setGraphTo] = useState("");
  const [selectedGraphNodeId, setSelectedGraphNodeId] = useState("");
  const [bookmarkTitle, setBookmarkTitle] = useState("");
  const [bookmarkUrl, setBookmarkUrl] = useState("");
  const [examTopic, setExamTopic] = useState("");
  const [examBusy, setExamBusy] = useState(false);
  const [examDuration, setExamDuration] = useState(15);
  const [examQuestions, setExamQuestions] = useState([]);
  const [examAnswers, setExamAnswers] = useState({});
  const [examSeconds, setExamSeconds] = useState(0);
  const [examStatus, setExamStatus] = useState("idle");
  const [examScore, setExamScore] = useState(null);
  const [seconds, setSeconds] = useState(25 * 60);
  const [running, setRunning] = useState(false);

  const request = useCallback(async (body) => {
    const response = await fetch("/api/learning", {
      method: body ? "POST" : "GET",
      credentials: "same-origin",
      headers: body ? { "Content-Type": "application/json", Accept: "application/json" } : { Accept: "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "Learning workspace request failed.");
    return payload;
  }, []);

  const refresh = useCallback(async () => {
    if (!authenticated) return;
    try {
      const payload = await request();
      setData({ ...EMPTY, ...(payload.workspace || {}) });
      setStats(payload.analytics || {});
    } catch (error) { setMessage(error.message); }
  }, [authenticated, request]);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => setSeconds(value => Math.max(0, value - 1)), 1000);
    return () => clearInterval(timer);
  }, [running]);
  useEffect(() => {
    if (seconds !== 0 || !running) return;
    setRunning(false);
    request({ action: "record-study", durationMinutes: 25, kind: "pomodoro" })
      .then(payload => { setStats(payload.analytics || {}); setMessage("Focus session completed and saved."); refresh(); })
      .catch(error => setMessage(error.message));
  }, [seconds, running, request, refresh]);

  const save = async (collection, item) => {
    setBusy(true); setMessage("");
    try { await request({ action: "upsert", collection, item }); await refresh(); setMessage("Saved to your cloud workspace."); }
    catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  };
  const mutate = async (body, success) => {
    setBusy(true); setMessage("");
    try { await request(body); await refresh(); setMessage(success); }
    catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  };

  useEffect(() => {
    if (examStatus !== "active") return undefined;
    const timer = setInterval(() => setExamSeconds(value => Math.max(0, value - 1)), 1000);
    return () => clearInterval(timer);
  }, [examStatus]);
  useEffect(() => {
    if (examStatus === "active" && examSeconds === 0) finishExam(true);
  }, [examSeconds, examStatus]);
  const finishExam = async timedOut => {
    if (!["active"].includes(examStatus)) return;
    setExamStatus("submitting");
    const correct = examQuestions.filter(question => examAnswers[question.id] === question.correctIndex).length;
    const percentage = examQuestions.length ? Math.round(correct / examQuestions.length * 100) : 0;
    const attempt = { id: makeId(), topic: examTopic, subject: examTopic, score: percentage, percentage, correct, total: examQuestions.length, timedOut: Boolean(timedOut), createdAt: new Date().toISOString() };
    setExamScore(attempt);
    try {
      await request({ action: "upsert", collection: "quizAttempts", item: attempt });
      await refresh();
      setMessage(timedOut ? "Time is up. Your exam result has been saved." : "Exam submitted. Your result has been saved.");
    } catch (error) { setMessage(error.message); }
    finally { setExamStatus("complete"); }
  };
  const startExam = async event => {
    event.preventDefault();
    if (examTopic.trim().length < 2 || examBusy) return;
    setExamBusy(true); setExamScore(null); setExamAnswers({}); setExamQuestions([]); setMessage("");
    try {
      const response = await fetch("/api/generate-quiz", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ topic: examTopic.trim(), count: 5, difficulty: "intermediate", language: "hinglish" }) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Could not generate exam questions.");
      setExamQuestions(payload.questions || []);
      setExamSeconds(examDuration * 60);
      setExamStatus("active");
    } catch (error) { setMessage(error.message); }
    finally { setExamBusy(false); }
  };
  const dueCards = useMemo(() => data.flashcards.filter(card => !card.nextReviewAt || new Date(card.nextReviewAt).getTime() <= Date.now()), [data.flashcards]);
  const visualGraphNodes = useMemo(() => data.knowledgeGraph.slice(0, 40).map((node, index, all) => {
    const angle = (Math.PI * 2 * index / Math.max(1, all.length)) - Math.PI / 2;
    const radius = all.length === 1 ? 0 : all.length < 4 ? 115 : 185;
    return { ...node, x: 400 + Math.cos(angle) * radius, y: 245 + Math.sin(angle) * radius };
  }), [data.knowledgeGraph]);
  const exportWorkspace = () => {
    const exportData = { format: "notemap-ai-workspace", version: 1, exportedAt: new Date().toISOString(), workspace: data };
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "notemap-ai-workspace-" + new Date().toISOString().slice(0, 10) + ".json";
    document.body.appendChild(anchor); anchor.click(); anchor.remove(); URL.revokeObjectURL(url);
  };
  const importWorkspace = async event => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { setMessage("Import file must be smaller than 2 MB."); return; }
    setBusy(true); setMessage("");
    try {
      const parsed = JSON.parse(await file.text());
      const incoming = parsed?.format === "notemap-ai-workspace" ? parsed.workspace : parsed;
      if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) throw new Error("Invalid NoteMap workspace JSON.");
      const collections = ["notes","collections","studyPlans","quizAttempts","flashcards","bookmarks","knowledgeGraph","pomodoroSessions","calendarEvents","studyEvents","templates"];
      let imported = 0;
      for (const collection of collections) {
        const records = incoming[collection];
        if (records === undefined) continue;
        if (!Array.isArray(records) || records.length > 5000 || records.some(item => !item || typeof item !== "object" || Array.isArray(item))) throw new Error("Invalid records in " + collection + ".");
        const normalized = records.map(item => ({ ...item, id: String(item.id || makeId()) }));
        let chunk = [], chunkBytes = 0;
        for (const item of normalized) {
          const itemBytes = new TextEncoder().encode(JSON.stringify(item)).length;
          if (itemBytes > 100_000) throw new Error("A record in " + collection + " exceeds the 100 KB import limit.");
          if (chunk.length >= 20 || chunkBytes + itemBytes > 90_000) {
            await request({ action: "upsert-many", collection, items: chunk });
            imported += chunk.length; chunk = []; chunkBytes = 0;
          }
          chunk.push(item); chunkBytes += itemBytes;
        }
        if (chunk.length) { await request({ action: "upsert-many", collection, items: chunk }); imported += chunk.length; }
      }
      await refresh();
      setMessage(imported + " records imported. Existing records with matching IDs were updated.");
    } catch (error) { setMessage(error.message || "Could not import this workspace file."); }
    finally { setBusy(false); }
  };


  if (!authenticated) return <section className="learning-hub page-section"><div className="learning-empty"><FiBookOpen /><h2>Your learning hub</h2><p>Sign in to use cloud-synced flashcards, spaced repetition, study calendar, focus sessions and learning analytics.</p><button type="button" onClick={onRequireLogin}>Sign in / Create account</button></div></section>;

  return <section className="learning-hub page-section">
    <div className="learning-hub-heading"><div><span className="section-kicker">LEARN · ORGANIZE · IMPROVE</span><h1>Learning Hub</h1><p>Your study tools, revision schedule and progress in one place.</p></div><div className="learning-hub-actions"><button type="button" className="learning-assistant-link" onClick={onOpenAssistant}><FiZap /> Ask AI Study Assistant</button><button type="button" className="learning-export-button" onClick={exportWorkspace}>Export JSON</button><label className="learning-import-button">Import JSON<input type="file" accept="application/json,.json" onChange={importWorkspace} disabled={busy} /></label></div></div>
    <div className="learning-tabs" role="tablist" aria-label="Learning tools">{TABS.map(([id, label]) => <button type="button" role="tab" aria-selected={tab === id} className={tab === id ? "active" : ""} key={id} onClick={() => setTab(id)}>{label}</button>)}</div>
    {message && <div className="learning-message" role="status">{message}</div>}
    <div className="learning-panel">
      {tab === "assistant" && <>
        <div className="learning-panel-heading"><div><h2>AI Study Assistant</h2><p>Ask questions grounded in your saved NoteMap notes, with source references.</p></div><FiZap /></div>
        <label className="learning-assistant-sources">Choose note sources (leave empty to use your five most recent notes)
          <select multiple value={selectedNoteIds} onChange={e => setSelectedNoteIds(Array.from(e.target.selectedOptions, option => option.value))} aria-label="Choose saved note sources">
            {data.notes.map(note => <option key={note.id} value={String(note.id)}>{note.title || "Untitled note"}</option>)}
          </select>
        </label>
        <form className="learning-assistant-form" onSubmit={async e => {
          e.preventDefault(); if (assistantQuestion.trim().length < 3 || assistantBusy) return;
          setAssistantBusy(true); setAssistantAnswer(""); setAssistantSources([]); setMessage("");
          try {
            const response = await fetch("/api/study-assistant", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ question: assistantQuestion.trim(), noteIds: selectedNoteIds }) });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(payload.error || "Study Assistant request failed.");
            setAssistantAnswer(payload.answer || "No answer returned."); setAssistantSources(payload.sources || []);
          } catch (error) { setMessage(error.message); }
          finally { setAssistantBusy(false); }
        }}>
          <textarea value={assistantQuestion} onChange={e => setAssistantQuestion(e.target.value)} placeholder="Ask a question about your saved notes..." aria-label="Ask the Study Assistant" rows={4} maxLength={1200} />
          <button disabled={assistantBusy || assistantQuestion.trim().length < 3}><FiZap /> {assistantBusy ? "Thinking…" : "Ask from my notes"}</button>
        </form>
        {assistantAnswer && <article className="learning-assistant-answer"><h3>Answer</h3><pre>{assistantAnswer}</pre><div><strong>Sources used</strong>{assistantSources.map(source => <span key={source.id}>[{source.reference}] {source.title}</span>)}</div></article>}
      </>}
      {tab === "exam" && <>
        <div className="learning-panel-heading"><div><h2>Timed Exam Mode</h2><p>Generate a timed practice paper, answer independently and review your result.</p></div><FiClock /></div>
        {examStatus === "idle" && <form className="learning-inline-form" onSubmit={startExam}><input value={examTopic} onChange={e => setExamTopic(e.target.value)} placeholder="Exam topic or subject" aria-label="Exam topic" maxLength={120} /><select value={examDuration} onChange={e => setExamDuration(Number(e.target.value))} aria-label="Exam duration"><option value={5}>5 minutes</option><option value={10}>10 minutes</option><option value={15}>15 minutes</option><option value={20}>20 minutes</option><option value={30}>30 minutes</option></select><button disabled={examBusy || examTopic.trim().length < 2}><FiZap /> {examBusy ? "Preparing exam…" : "Generate exam"}</button></form>}
        {examStatus === "active" && <><div className="learning-exam-timer" role="timer">Time left: {String(Math.floor(examSeconds/60)).padStart(2,"0")}:{String(examSeconds%60).padStart(2,"0")}</div>{examQuestions.map((question,index) => <article className="learning-exam-question" key={question.id}><strong>{index+1}. {question.question}</strong>{question.options.map((option,optionIndex) => <label key={optionIndex}><input type="radio" name={question.id} checked={examAnswers[question.id] === optionIndex} onChange={() => setExamAnswers(previous => ({ ...previous, [question.id]: optionIndex }))} />{option}</label>)}</article>)}<button type="button" className="learning-exam-submit" onClick={() => finishExam(false)}>Submit exam</button></>}
        {examStatus === "submitting" && <p className="learning-muted">Saving your exam result…</p>}
        {examStatus === "complete" && examScore && <div className="learning-exam-result"><span className="section-kicker">EXAM RESULT</span><strong>{examScore.percentage}%</strong><p>{examScore.correct} correct out of {examScore.total} questions · {examScore.timedOut ? "Time expired" : "Submitted"}</p><button type="button" onClick={() => { setExamStatus("idle"); setExamQuestions([]); setExamScore(null); }}>Start another exam</button></div>}
      </>}
      {tab === "flashcards" && <>
        <div className="learning-panel-heading"><div><h2>Spaced repetition</h2><p>{dueCards.length} cards due for review</p></div><span className="learning-count">{data.flashcards.length} total cards</span></div>
        <form className="learning-inline-form" onSubmit={e => { e.preventDefault(); if (!front.trim() || !back.trim()) return; save("flashcards", { id: makeId(), front: front.trim(), back: back.trim(), createdAt: new Date().toISOString(), repetitions: 0, easeFactor: 2.5, intervalDays: 0 }); setFront(""); setBack(""); }}>
          <input value={front} onChange={e => setFront(e.target.value)} placeholder="Question / front side" aria-label="Flashcard question" maxLength={500} />
          <input value={back} onChange={e => setBack(e.target.value)} placeholder="Answer / back side" aria-label="Flashcard answer" maxLength={2000} />
          <button disabled={busy}><FiPlus /> Add card</button>
        </form>
        <form className="learning-inline-form learning-ai-flashcards" onSubmit={async e => {
          e.preventDefault(); if ((aiTopic.trim().length < 2 && !flashcardSourceNoteId) || aiBusy) return;
          setAiBusy(true); setMessage("");
          try {
            const response = await fetch("/api/generate-flashcards", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ topic: aiTopic.trim(), sourceText: (() => { const note = data.notes.find(item => String(item.id) === String(flashcardSourceNoteId)); return note?.content || note?.markdown || ""; })(), count: 10, language: "hinglish" }) });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(payload.error || "AI flashcard generation failed.");
            await request({ action: "upsert-many", collection: "flashcards", items: payload.cards || [] });
            setAiTopic(""); await refresh(); setMessage((payload.cards || []).length + " AI flashcards added to your revision deck.");
          } catch (error) { setMessage(error.message); }
          finally { setAiBusy(false); }
        }}>
          <input value={aiTopic} onChange={e => setAiTopic(e.target.value)} placeholder="Generate flashcards with AI · Enter a topic" aria-label="AI flashcard topic" maxLength={120} />
          <select value={flashcardSourceNoteId} onChange={e => setFlashcardSourceNoteId(e.target.value)} aria-label="Generate flashcards from saved note"><option value="">Use general topic knowledge</option>{data.notes.map(note => <option key={note.id} value={String(note.id)}>From note: {note.title || "Untitled note"}</option>)}</select>
          <button disabled={aiBusy || (aiTopic.trim().length < 2 && !flashcardSourceNoteId)}><FiZap /> {aiBusy ? "Generating…" : "Generate 10 with AI"}</button><small className="learning-quota-hint">Free plan: up to 10 AI flashcard generations per day. Pro: no daily flashcard quota.</small>
        </form>
        <div className="learning-record-list">{dueCards.length ? dueCards.map(card => <article className="learning-record" key={card.id}><div><strong>{card.front}</strong><p>{card.back}</p><small>Next review: {card.nextReviewAt ? new Date(card.nextReviewAt).toLocaleDateString() : "Due now"}</small></div><div className="learning-record-actions">{["again","hard","good","easy"].map(rating => <button type="button" key={rating} disabled={busy} onClick={() => mutate({ action: "review-flashcard", id: String(card.id), rating }, "Review saved. Next review scheduled.")}>{rating}</button>)}</div></article>) : <p className="learning-muted">No cards due. Add a flashcard to start your revision cycle.</p>}</div>
      </>}
      {tab === "calendar" && <>
        <div className="learning-panel-heading"><div><h2>Study calendar</h2><p>Plan the next learning sessions.</p></div><FiCalendar /></div>
        <form className="learning-inline-form" onSubmit={e => { e.preventDefault(); if (!eventTitle.trim()) return; save("calendarEvents", { id: makeId(), title: eventTitle.trim(), date: eventDate, completed: false, createdAt: new Date().toISOString() }); setEventTitle(""); }}>
          <input value={eventTitle} onChange={e => setEventTitle(e.target.value)} placeholder="Study topic or task" aria-label="Study event title" maxLength={160} />
          <input type="date" value={eventDate} onChange={e => setEventDate(e.target.value)} aria-label="Study date" />
          <button disabled={busy}><FiPlus /> Add to calendar</button>
        </form>
        <div className="learning-record-list">{[...data.calendarEvents].sort((a,b) => String(a.date).localeCompare(String(b.date))).map(item => <article className="learning-record" key={item.id}><div><strong>{item.title}</strong><p>{item.date}</p></div><div className="learning-record-actions"><button type="button" onClick={() => save("calendarEvents", { ...item, completed: !item.completed })}>{item.completed ? "Completed" : "Mark done"}</button><button type="button" className="danger" onClick={() => mutate({ action: "trash", collection: "calendarEvents", id: String(item.id) }, "Event moved to Recycle bin.")}><FiTrash2 /></button></div></article>)}{!data.calendarEvents.length && <p className="learning-muted">No study events scheduled yet.</p>}</div>
      </>}
      {tab === "focus" && <div className="learning-focus"><span className="section-kicker">POMODORO FOCUS</span><div className="learning-timer">{String(Math.floor(seconds/60)).padStart(2,"0")}:{String(seconds%60).padStart(2,"0")}</div><p>Focus for 25 minutes, then take a short break.</p><div><button type="button" onClick={() => setRunning(v => !v)}>{running ? "Pause" : "Start focus"}</button><button type="button" className="secondary" onClick={() => { setRunning(false); setSeconds(25*60); }}>Reset</button></div><small>{data.pomodoroSessions.length} saved focus sessions · {stats.totalStudyMinutes || 0} total study minutes</small></div>}
      {tab === "analytics" && <><div className="learning-panel-heading"><div><h2>Learning analytics</h2><p>Your progress from recorded sessions and quizzes.</p></div></div><div className="learning-stat-grid"><article><strong>{Math.floor((stats.totalStudyMinutes || 0)/60)}h {(stats.totalStudyMinutes || 0)%60}m</strong><span>Total study time</span></article><article><strong>{stats.todayStudyMinutes || 0}m</strong><span>Today</span></article><article><strong>{stats.streakDays || 0} days</strong><span>Study streak</span></article><article><strong>{stats.averageQuizScore || 0}%</strong><span>Average quiz score</span></article><article><strong>{stats.flashcardsDue || 0}</strong><span>Flashcards due</span></article><article><strong>{stats.revisionCompletion || 0}%</strong><span>Revision completion</span></article><article><strong>{stats.quizAttempts || 0}</strong><span>Quiz attempts</span></article><article><strong>{stats.completedStudyEvents || 0}/{stats.totalStudyEvents || 0}</strong><span>Completed study tasks</span></article></div>
        <div className="learning-analytics-details"><section><h3>Last 7 days</h3><div className="learning-week-bars">{(stats.weeklyStudyMinutes || []).map(day => <div key={day.date}><span style={{height: Math.max(4, Math.min(100, (day.minutes / Math.max(30, ...(stats.weeklyStudyMinutes || []).map(item => item.minutes))) * 100)) + "%" }} /><small>{new Date(day.date + "T00:00:00").toLocaleDateString(undefined,{weekday:"short"})}</small><b>{day.minutes}m</b></div>)}</div></section><section><h3>Topics to improve</h3>{(stats.weakestTopics || []).length ? stats.weakestTopics.map(topic => <p key={topic.topic}><strong>{topic.topic}</strong><span>{topic.averageScore}% avg</span></p>) : <p className="learning-muted">Complete quizzes to see topic-level strengths and improvement areas.</p>}</section><section><h3>Strong topics</h3>{(stats.strongestTopics || []).length ? stats.strongestTopics.map(topic => <p key={topic.topic}><strong>{topic.topic}</strong><span>{topic.averageScore}% avg</span></p>) : <p className="learning-muted">Your strongest topics will appear here as quiz data builds up.</p>}</section></div></>}
      {tab === "graph" && <>
        <div className="learning-panel-heading"><div><h2>Knowledge graph</h2><p>Build a connected map of concepts and subjects.</p></div><FiGitBranch /></div>
        <form className="learning-inline-form" onSubmit={e => { e.preventDefault(); if (!graphTitle.trim()) return; save("knowledgeGraph", { id: makeId(), title: graphTitle.trim(), createdAt: new Date().toISOString(), relatedTo: [] }); setGraphTitle(""); }}><input value={graphTitle} onChange={e => setGraphTitle(e.target.value)} placeholder="Add a concept or topic" aria-label="Knowledge graph concept" maxLength={160} /><button disabled={busy}><FiPlus /> Add concept</button></form>
        {data.knowledgeGraph.length > 1 && <form className="learning-inline-form" onSubmit={e => { e.preventDefault(); if (!graphFrom || !graphTo || graphFrom === graphTo) return; const source = data.knowledgeGraph.find(node => String(node.id) === graphFrom); if (source) save("knowledgeGraph", { ...source, relatedTo: [...new Set([...(source.relatedTo || []), graphTo])] }); }}><select value={graphFrom} onChange={e => setGraphFrom(e.target.value)} aria-label="Concept to connect"><option value="">Select concept</option>{data.knowledgeGraph.map(node => <option value={node.id} key={node.id}>{node.title}</option>)}</select><select value={graphTo} onChange={e => setGraphTo(e.target.value)} aria-label="Related concept"><option value="">Connect to</option>{data.knowledgeGraph.map(node => <option value={node.id} key={node.id}>{node.title}</option>)}</select><button disabled={busy || !graphFrom || !graphTo || graphFrom === graphTo}>Set prerequisite path</button></form>}
        {visualGraphNodes.length > 0 && <div className="learning-graph-canvas" role="group" aria-label="Interactive map of connected learning concepts">
          <svg viewBox="0 0 800 490" preserveAspectRatio="xMidYMid meet">
            <defs><marker id="learning-graph-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" className="learning-graph-arrowhead" /></marker></defs>
            {visualGraphNodes.flatMap(node => (node.relatedTo || []).map(targetId => {
              const target = visualGraphNodes.find(other => String(other.id) === String(targetId));
              return target ? <line key={String(node.id) + "-" + String(target.id)} x1={node.x} y1={node.y} x2={target.x} y2={target.y} className="learning-graph-edge" markerEnd="url(#learning-graph-arrow)" /> : null;
            }))}
            {visualGraphNodes.map((node,index) => <g key={node.id} transform={`translate(${node.x} ${node.y})`} role="button" tabIndex={0} aria-label={`Select concept ${node.title}`} aria-pressed={selectedGraphNodeId === String(node.id)} onClick={() => setSelectedGraphNodeId(String(node.id))} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelectedGraphNodeId(String(node.id)); } }}>
              <circle r="42" className={selectedGraphNodeId === String(node.id) ? "learning-graph-node selected" : "learning-graph-node"} />
              <text textAnchor="middle" y="4">{String(node.title || "Concept").slice(0, 14)}</text>
              <title>{node.title}</title>
            </g>)}
          </svg>
          <small>Showing {visualGraphNodes.length} of {data.knowledgeGraph.length} concepts. Select a concept to inspect its prerequisites and downstream topics. First connected concept is treated as a prerequisite of the second.</small>
        </div>}
        {selectedGraphNodeId && (() => { const selected = data.knowledgeGraph.find(node => String(node.id) === selectedGraphNodeId); if (!selected) return null; const prerequisites = data.knowledgeGraph.filter(node => (node.relatedTo || []).some(id => String(id) === selectedGraphNodeId)); const unlocks = (selected.relatedTo || []).map(id => data.knowledgeGraph.find(node => String(node.id) === String(id))).filter(Boolean); return <aside className="learning-graph-selection"><strong>{selected.title}</strong><p>Prerequisites: {prerequisites.map(node => node.title).join(" · ") || "No prerequisite links yet"}</p><p>Unlocks: {unlocks.map(node => node.title).join(" · ") || "No downstream concepts linked"}</p></aside>; })()}
        <div className="learning-node-grid">{data.knowledgeGraph.map(node => <article key={node.id}><FiGitBranch /><strong>{node.title}</strong><small>{(node.relatedTo || []).map(id => data.knowledgeGraph.find(other => String(other.id) === String(id))?.title || "Linked concept").join(" · ") || "No connections yet"}</small></article>)}</div>
      </>}
      {tab === "bookmarks" && <>
        <div className="learning-panel-heading"><div><h2>Bookmarks & highlights</h2><p>Keep useful resources close at hand.</p></div><FiBookmark /></div>
        <form className="learning-inline-form" onSubmit={e => { e.preventDefault(); if (!bookmarkTitle.trim() || !/^https?:\/\//i.test(bookmarkUrl)) return; save("bookmarks", { id: makeId(), title: bookmarkTitle.trim(), url: bookmarkUrl.trim(), createdAt: new Date().toISOString() }); setBookmarkTitle(""); setBookmarkUrl(""); }}><input value={bookmarkTitle} onChange={e => setBookmarkTitle(e.target.value)} placeholder="Resource title" aria-label="Bookmark title" maxLength={160} /><input value={bookmarkUrl} onChange={e => setBookmarkUrl(e.target.value)} placeholder="https://..." aria-label="Bookmark URL" type="url" /><button disabled={busy}><FiPlus /> Save bookmark</button></form>
        <div className="learning-record-list">{data.bookmarks.map(item => <article className="learning-record" key={item.id}><div><strong>{item.title}</strong><p><a href={item.url} target="_blank" rel="noreferrer">{item.url}</a></p></div><button type="button" className="danger" onClick={() => mutate({ action: "trash", collection: "bookmarks", id: String(item.id) }, "Bookmark moved to Recycle bin.")}><FiTrash2 /></button></article>)}</div>
      </>}
      {tab === "templates" && <>
        <div className="learning-panel-heading"><div><h2>Note templates</h2><p>Reusable structures for consistent study notes.</p></div></div>
        <div className="learning-template-grid">{[["Cornell Notes","Cue questions · Notes · Summary"],["Lecture Notes","Topic · Key concepts · Examples · Recap"],["Interview Prep","Concept · Explanation · Code · Complexity"],["Revision Sheet","Definitions · Formulas · Common mistakes"]].map(([title,description]) => <article key={title}><strong>{title}</strong><p>{description}</p><button type="button" onClick={() => save("templates", { id: makeId(), title, description, createdAt: new Date().toISOString() })}><FiPlus /> Save template</button></article>)}</div>
        {data.templates.length > 0 && <p className="learning-muted">{data.templates.length} saved templates in your workspace.</p>}
      </>}
      {tab === "trash" && <>
        <div className="learning-panel-heading"><div><h2>Recycle bin</h2><p>Restore deleted items or permanently remove them.</p></div><FiTrash2 /></div>
        <div className="learning-record-list">{data.recycleBin.map(item => <article className="learning-record" key={item.id}><div><strong>{item.title || item.front || item.name || "Deleted item"}</strong><p>{item.originalCollection} · Deleted {item.deletedAt ? new Date(item.deletedAt).toLocaleDateString() : ""}</p></div><div className="learning-record-actions"><button type="button" disabled={busy} onClick={() => mutate({ action: "restore", id: String(item.id) }, "Item restored.")}><FiRotateCcw /> Restore</button><button type="button" className="danger" disabled={busy} onClick={() => { if (window.confirm("Permanently delete this item? This cannot be undone.")) mutate({ action: "permanently-delete", id: String(item.id) }, "Item permanently deleted."); }}><FiTrash2 /> Delete</button></div></article>)}{!data.recycleBin.length && <p className="learning-muted">Your Recycle bin is empty.</p>}</div>
      </>}
    </div>
    {tab === "goals" && <PhaseExpansion data={data} stats={stats} request={request} refresh={refresh} setMessage={setMessage} busy={busy} />}
    <div className="learning-search"><FiSearch /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search notes, flashcards, bookmarks and templates" aria-label="Search all learning content" /><button type="button" onClick={async () => { try { const payload = await request({ action: "search", query }); setResults(payload.results || []); } catch (error) { setMessage(error.message); } }}>Search</button></div>
    {results && <div className="learning-search-results"><div className="learning-panel-heading"><h2>Search results ({results.length})</h2><button type="button" onClick={() => setResults(null)}>Clear</button></div>{results.map(item => <article key={item.collection + item.id}><strong>{item.title}</strong><small>{item.collection}</small><p>{item.excerpt}</p></article>)}</div>}
  </section>;
}
