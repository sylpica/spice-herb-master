// 画面コンポーネント（バンドル分割バッチE1で src/App.tsx から分割。docs/DECISIONS.md #23）
// 修正バッチFIX1（DECISIONS #34）: 既定モードを正式問題（verified）に変更し、出題順
// セレクト（シャッフル=既定／登録順）を追加した。
// 監査修正バッチ2（C-01／C-02／D-04）: 絞り込み（章・節・難易度・形式）と学習フォーカス
// （未回答・誤答・苦手・ブックマーク・復習期限・記述式）を domain/practice.ts の純粋関数で
// 演習プールに反映し、セッションは「問題数」で区切って終了時に結果を表示する。
// セッション中のプールは開始時点のスナップショットで固定し、回答のたびに
// 対象が入れ替わらないようにする（組み直しは条件変更・再開ボタンのときだけ）。
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { QUESTIONS } from "../data/questions";
import { CHAPTERS, ALL_SECTIONS } from "../data/structure";
import QuestionRunner from "../components/QuestionRunner";
import { FORMAT_LABELS, type Question, type QuestionFormat } from "../domain/types";
import type { StoreData } from "../domain/store";
import { initSrs, reviewSrs, qualityFromResult, isDue } from "../domain/srs";
import { selectForPractice } from "../domain/validate";
import { seededShuffle } from "../domain/shuffle";
import { availableSearchFormats } from "../domain/search";
import {
  buildPracticePool,
  DEFAULT_PRACTICE_FILTERS,
  FOCUS_LABELS,
  PRACTICE_DIFFICULTIES,
  type PracticeFilters,
  type PracticeFocus,
} from "../domain/practice";
import type { GradeResult } from "../domain/grading";

const FORMAT_OPTIONS = availableSearchFormats(QUESTIONS);
const SECTION_BY_ID = new Map(ALL_SECTIONS.map((s) => [s.id, s]));

interface PracticePreset {
  focus?: PracticeFocus;
  sectionId?: string;
  chapterId?: string;
  questionId?: string;
  count?: number;
  /** 「とりあえず5問」からの開始。設定UI（モード・出題順・問題数・絞り込み）を出さず、問題をすぐ表示する（UX9） */
  quickStart?: boolean;
}

function buildSession(pool: Question[], orderMode: string, seed: string, count: number, firstId?: string): Question[] {
  let ordered = orderMode === "shuffle" ? seededShuffle(pool, `practice|${seed}`) : [...pool];
  if (firstId) {
    const i = ordered.findIndex((q) => q.id === firstId);
    if (i > 0) ordered = [ordered[i]!, ...ordered.slice(0, i), ...ordered.slice(i + 1)];
  }
  return ordered.slice(0, Math.max(1, count));
}

const QUESTION_BY_ID = new Map(QUESTIONS.map((q) => [q.id, q]));

/** 中断セッション（store.practiceDraft）の形。検証を通ったものだけ復元する。 */
interface PracticeDraftData {
  questionIds: string[];
  idx: number;
  results: { questionId: string; correct: boolean | null }[];
  filters: PracticeFilters;
  mode: string;
  orderMode: string;
  count: number;
  quickStart: boolean;
}

function readPracticeDraft(store: StoreData): PracticeDraftData | null {
  const d = store.practiceDraft as PracticeDraftData | null;
  if (!d || typeof d !== "object" || !Array.isArray(d.questionIds) || d.questionIds.length === 0) return null;
  if (!d.questionIds.every((id) => typeof id === "string" && QUESTION_BY_ID.has(id))) return null;
  if (!Array.isArray(d.results) || !d.results.every((r) => r && typeof r.questionId === "string")) return null;
  if (!d.filters || typeof d.filters !== "object" || typeof d.filters.focus !== "string") return null;
  return {
    questionIds: d.questionIds,
    idx: Math.min(Math.max(0, d.idx | 0), d.questionIds.length - 1),
    results: d.results,
    filters: { ...DEFAULT_PRACTICE_FILTERS, ...d.filters },
    mode: typeof d.mode === "string" ? d.mode : "verified",
    orderMode: d.orderMode === "sequence" ? "sequence" : "shuffle",
    count: typeof d.count === "number" && d.count > 0 ? d.count : d.questionIds.length,
    quickStart: !!d.quickStart,
  };
}

/** 結果画面の見直し用に、正答を短い文字列へ要約する（採点には使わない。Exam の answerSummary と同内容）。 */
function answerSummary(q: Question): string {
  if (q.choices && q.correctChoiceIndexes) return q.correctChoiceIndexes.map((i) => q.choices?.[i] ?? "").join(" / ");
  if (q.format === "true-false") return q.correctBoolean ? "○ 正しい" : "× 誤り";
  if (q.acceptedAnswers?.length) return q.acceptedAnswers[0] ?? "";
  if (q.correctOrder?.length) return q.correctOrder.join(" → ");
  if (q.matchingPairs?.length) return q.matchingPairs.map((p) => `${p.left}→${p.right}`).join("、");
  if (q.blankCellAnswers) return Object.entries(q.blankCellAnswers).map(([k, v]) => `${k}: ${v}`).join("、");
  return q.modelAnswer ?? "";
}

type ResultFilter = "all" | "correct" | "wrong" | "partial" | "unanswered" | "bookmarks";

export default function Practice({ store, update }: { store: StoreData; update: any }) {
  const location = useLocation();
  const navigate = useNavigate();
  const preset = (location.state ?? {}) as PracticePreset;
  const presetQuestion = preset.questionId
    ? QUESTIONS.find((q) => q.id === preset.questionId)
    : undefined;
  // 横展開バッチ（2026-12-02、R5）: 中断したセッションが保存されていれば復元する。
  // プリセット付きの遷移（ホームや上部メニューの深いリンク）が優先し、その場合は従来どおり
  // プリセット条件で組み直す。進捗のないドラフトは新規セッションと区別しない。
  const hasPreset = !!(preset.focus || preset.sectionId || preset.chapterId || preset.questionId || preset.count || preset.quickStart);
  const [draft0] = useState<PracticeDraftData | null>(() => (hasPreset ? null : readPracticeDraft(store)));
  const [resumed, setResumed] = useState(!!draft0 && (draft0.results.length > 0 || draft0.idx > 0));
  const [mode, setMode] = useState(draft0?.mode ?? "verified");
  const [filters, setFilters] = useState<PracticeFilters>(
    draft0?.filters ?? {
      ...DEFAULT_PRACTICE_FILTERS,
      focus: preset.focus ?? "all",
      sectionId: preset.sectionId ?? presetQuestion?.sectionId ?? null,
      chapterIds: preset.chapterId ? [preset.chapterId] : [],
    },
  );
  const [orderMode, setOrderMode] = useState(draft0?.orderMode ?? "shuffle");
  const [count, setCount] = useState(draft0?.count ?? preset.count ?? 10);
  const [quickStart, setQuickStart] = useState(draft0?.quickStart ?? preset.quickStart ?? false);
  const [idx, setIdx] = useState(draft0?.idx ?? 0);
  const [results, setResults] = useState<{ questionId: string; correct: boolean | null }[]>(draft0?.results ?? []);
  const [done, setDone] = useState(false);
  const [resultFilter, setResultFilter] = useState<ResultFilter>("all");

  const basePool = (m: string): Question[] => selectForPractice(QUESTIONS);
  const ctx = { records: store.records, srs: store.srs, favorites: store.favorites };
  const poolCount = useMemo(
    () => buildPracticePool(basePool(mode), filters, ctx).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mode, filters, store.records, store.srs, store.favorites],
  );
  const [sessionQs, setSessionQs] = useState<Question[]>(() =>
    draft0
      ? draft0.questionIds.map((id) => QUESTION_BY_ID.get(id)!).filter(Boolean)
      : buildSession(buildPracticePool(basePool(mode), filters, ctx), "shuffle", String(Date.now()), preset.count ?? 10, preset.questionId),
  );

  const restart = (next: { mode?: string; filters?: PracticeFilters; orderMode?: string; count?: number }) => {
    const m = next.mode ?? mode;
    const f = next.filters ?? filters;
    const o = next.orderMode ?? orderMode;
    const c = next.count ?? count;
    setSessionQs(buildSession(buildPracticePool(basePool(m), f, ctx), o, String(Date.now()), c));
    setIdx(0);
    setResults([]);
    setDone(false);
    setResumed(false);
    setResultFilter("all");
  };

  // R5: セッションの途中状態は store.practiceDraft へ逐次保存し、再読み込み・再訪でも
  // 中断したところから再開できるようにする。完了時は finishSession がドラフトを消す。
  const currentDraft = (): PracticeDraftData => ({ questionIds: sessionQs.map((x) => x.id), idx, results, filters, mode, orderMode, count, quickStart });
  useEffect(() => {
    if (done || sessionQs.length === 0) return;
    update((d: StoreData) => { d.practiceDraft = currentDraft(); return d; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionQs, idx, results, done]);
  const finishSession = () => {
    setDone(true);
    update((d: StoreData) => { d.practiceDraft = null; return d; });
  };
  const suspendSession = () => {
    update((d: StoreData) => { d.practiceDraft = currentDraft(); return d; });
    navigate("/");
  };
  const discardDraft = () => {
    update((d: StoreData) => { d.practiceDraft = null; return d; });
    restart({});
  };
  const applyFilters = (f: PracticeFilters) => { setFilters(f); restart({ filters: f }); };

  // ユーザー要望対応（DECISIONS #35）: 演習画面を開いたまま上部メニューの
  // 苦手・間違い・ブックマーク等を押してもプリセットが効くよう、マウント後に
  // location.state が変わったら条件とセッションを組み直す。マウント時の適用は
  // useState の初期化側で行うため、初期キーと一致する間は何もしない。
  // questionId（1問だけの深いリンク）はマウント時のみ扱う。
  const presetKey = [preset.focus ?? "", preset.count ?? "", preset.sectionId ?? "", preset.chapterId ?? "", preset.quickStart ? "q" : ""].join("|");
  const appliedPresetKey = useRef(presetKey);
  useEffect(() => {
    if (appliedPresetKey.current === presetKey) return;
    appliedPresetKey.current = presetKey;
    const f: PracticeFilters = {
      ...DEFAULT_PRACTICE_FILTERS,
      focus: preset.focus ?? "all",
      sectionId: preset.sectionId ?? null,
      chapterIds: preset.chapterId ? [preset.chapterId] : [],
    };
    setFilters(f);
    setQuickStart(preset.quickStart ?? false);
    if (preset.count) setCount(preset.count);
    restart({ filters: f, count: preset.count ?? count });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetKey]);

  const toggleChapter = (chapterId: string, checked: boolean) => {
    const chapterIds = checked ? [...filters.chapterIds, chapterId] : filters.chapterIds.filter((c) => c !== chapterId);
    const section = filters.sectionId ? SECTION_BY_ID.get(filters.sectionId) : undefined;
    const sectionId = section && chapterIds.length > 0 && !chapterIds.includes(section.chapterId) ? null : filters.sectionId;
    applyFilters({ ...filters, chapterIds, sectionId });
  };
  const sectionChapters = filters.chapterIds.length > 0 ? CHAPTERS.filter((c) => filters.chapterIds.includes(c.id)) : CHAPTERS;

  const q = sessionQs[idx];
  const isFav = q ? store.favorites.includes(q.id) : false;
  const answeredInSession = results.length;
  const correctInSession = results.filter((r) => r.correct === true).length;

  // 横展開バッチ（2026-12-02、R6）: 結果画面ではセッションの全問題を状態タグ付きで
  // 一覧し、正解・不正解・部分点・未回答・ブックマークで絞り込めるようにする。
  // 同じ問題を戻って解き直した場合は最後の結果を採用する（records の直近優先と同じ）。
  type SessionStatus = "correct" | "wrong" | "partial" | "unanswered";
  const STATUS_LABELS: Record<SessionStatus, string> = { correct: "正解", wrong: "不正解", partial: "部分点", unanswered: "未回答" };
  const lastResultByQuestion = new Map<string, boolean | null>();
  for (const r of results) lastResultByQuestion.set(r.questionId, r.correct);
  const statusOf = (question: Question): SessionStatus => {
    if (!lastResultByQuestion.has(question.id)) return "unanswered";
    const c = lastResultByQuestion.get(question.id);
    return c === true ? "correct" : c === false ? "wrong" : "partial";
  };
  const statusCounts: Record<SessionStatus, number> = { correct: 0, wrong: 0, partial: 0, unanswered: 0 };
  let bookmarkCount = 0;
  for (const question of sessionQs) {
    statusCounts[statusOf(question)]++;
    if (store.favorites.includes(question.id)) bookmarkCount++;
  }
  const filteredSessionQs = sessionQs.filter((question) =>
    resultFilter === "all" ? true : resultFilter === "bookmarks" ? store.favorites.includes(question.id) : statusOf(question) === resultFilter,
  );

  return (
    <main>
      <h1>演習</h1>
      {done ? (
        <>
        <section className="card" aria-label="セッション結果">
          <h2>セッション完了</h2>
          <p>
            {answeredInSession} 問に回答し、正解 {correctInSession} 問（正答率{" "}
            {answeredInSession ? Math.round((correctInSession / answeredInSession) * 100) : 0}%）でした。記録は学習分析に保存されています。
          </p>
          <p>
            <button onClick={() => restart({})}>同じ条件でもう一度</button>
            {!quickStart && (
              <>
                {" "}
                <button
                  className="ghost"
                  onClick={() => { setFilters(DEFAULT_PRACTICE_FILTERS); restart({ filters: DEFAULT_PRACTICE_FILTERS }); }}
                >
                  条件をリセット
                </button>
              </>
            )}
          </p>
        </section>
        <section aria-label="セッション結果一覧">
          <h2>結果一覧（全{sessionQs.length}問）</h2>
          <p role="group" aria-label="結果の絞り込み">
            <button type="button" aria-pressed={resultFilter === "all"} className={resultFilter === "all" ? "" : "ghost"} onClick={() => setResultFilter("all")}>すべて（{sessionQs.length}）</button>{" "}
            <button type="button" aria-pressed={resultFilter === "correct"} className={resultFilter === "correct" ? "" : "ghost"} onClick={() => setResultFilter("correct")}>正解（{statusCounts.correct}）</button>{" "}
            <button type="button" aria-pressed={resultFilter === "wrong"} className={resultFilter === "wrong" ? "" : "ghost"} onClick={() => setResultFilter("wrong")}>不正解（{statusCounts.wrong}）</button>{" "}
            {statusCounts.partial > 0 && (
              <>
                <button type="button" aria-pressed={resultFilter === "partial"} className={resultFilter === "partial" ? "" : "ghost"} onClick={() => setResultFilter("partial")}>部分点（{statusCounts.partial}）</button>{" "}
              </>
            )}
            <button type="button" aria-pressed={resultFilter === "unanswered"} className={resultFilter === "unanswered" ? "" : "ghost"} onClick={() => setResultFilter("unanswered")}>未回答（{statusCounts.unanswered}）</button>{" "}
            <button type="button" aria-pressed={resultFilter === "bookmarks"} className={resultFilter === "bookmarks" ? "" : "ghost"} onClick={() => setResultFilter("bookmarks")}>ブックマーク（{bookmarkCount}）</button>
          </p>
          {filteredSessionQs.length === 0 ? (
            <p className="card">該当する問題はありません。</p>
          ) : (
            filteredSessionQs.map((question) => {
              const st = statusOf(question);
              return (
                <div className="card" key={question.id}>
                  <p>
                    <span className="badge">{STATUS_LABELS[st]}</span>{" "}
                    {store.favorites.includes(question.id) && (
                      <>
                        <span className="badge">★ブックマーク</span>{" "}
                      </>
                    )}
                    <span className="muted">{FORMAT_LABELS[question.format]}</span>
                  </p>
                  <p>{question.prompt}</p>
                  {st !== "correct" && (
                    <details>
                      <summary>正解と解説を見る（見直し）</summary>
                      <p>
                        <strong>正解:</strong> {answerSummary(question)}
                      </p>
                      <p>
                        <strong>解説:</strong> {question.explanation}
                      </p>
                    </details>
                  )}
                </div>
              );
            })
          )}
        </section>
        </>
      ) : !q ? (
        <p className="card">
          現在の条件に合う問題がありません。条件を緩めるか、学習フォーカスを「すべて」に戻してください。「問題が存在しない」ことを学習済みと誤認しないでください。
        </p>
      ) : (
        <>
          {resumed && (
            <section className="card" aria-label="再開したセッション">
              <p>中断したセッションを再開しました（{results.length} 問回答済み）。このまま続きを解けます。</p>
              <p>
                <button className="ghost" onClick={discardDraft}>
                  破棄して最初から
                </button>
              </p>
            </section>
          )}
          <p className="muted">セッション {Math.min(idx + 1, sessionQs.length)} / {sessionQs.length} 問</p>
          <QuestionRunner
            key={q.id}
            q={q}
            instant
            onGraded={(r: GradeResult, self, responseMs) => {
              update((d: StoreData) => {
                d.records.push({ questionId: q.id, answeredAt: new Date().toISOString(), correct: r.correct, scoreRatio: r.scoreRatio, autoScoreRatio: r.autoScoreRatio, selfScoreRatio: self, responseMs });
                // 横展開バッチ（2026-12-02、R3 間違いの記憶ルール）: 解答記録（records）は
                // 従来どおり追記のみで消えない。SRS は、間違えたら間隔1日へ戻して登録する。
                // 正解で SRS が進むのは「復習期限」フォーカスで期限到来済みの問題を解いた
                // ときだけで、既存の SRS がある問題を通常演習で解き直して正解しても、
                // 間違いの記録も SRS も消えない・進まない。
                // なお初回正解での SRS 新規登録（間隔1日・翌日期限）は本アプリの従来設計
                // （SM-2 の初期スケジューリング）として維持する。
                const failed = r.correct === false || (r.correct === null && (r.scoreRatio ?? 0) < 0.5);
                if (failed) {
                  const cur = d.srs[q.id] ?? initSrs(q.id);
                  d.srs[q.id] = reviewSrs(cur, 1);
                } else {
                  const cur = d.srs[q.id];
                  if (!cur) {
                    d.srs[q.id] = reviewSrs(initSrs(q.id), qualityFromResult(r.correct, r.scoreRatio));
                  } else if (filters.focus === "due" && isDue(cur)) {
                    d.srs[q.id] = reviewSrs(cur, qualityFromResult(r.correct, r.scoreRatio));
                  }
                }
                return d;
              });
              setResults((rs) => [...rs, { questionId: q.id, correct: r.correct }]);
            }}
            onSelfScore={(self) => {
              update((d: StoreData) => {
                const i = d.records.map((x, j) => (x.questionId === q.id ? j : -1)).filter((j) => j >= 0).pop();
                if (i !== undefined) { const rec = d.records[i]; if (rec) rec.selfScoreRatio = self; }
                return d;
              });
            }}
            onOpenSection={(sectionId) => {
              update((d: StoreData) => { d.reader.sectionId = sectionId; return d; });
              navigate("/reader");
            }}
          />
          <p>
            <button className="ghost" disabled={idx === 0} onClick={() => setIdx(idx - 1)}>
              前の問題へ
            </button>{" "}
            <button className="ghost" onClick={() => (idx + 1 >= sessionQs.length ? finishSession() : setIdx(idx + 1))}>
              {idx + 1 >= sessionQs.length ? "セッションを終了する" : "次の問題へ"}
            </button>{" "}
            <button className="ghost" onClick={suspendSession}>
              中断する
            </button>{" "}
            <button className="ghost" onClick={finishSession}>
              終了する
            </button>{" "}
            <button
              className="ghost"
              onClick={() =>
                update((d: StoreData) => ({
                  ...d,
                  favorites: isFav ? d.favorites.filter((x) => x !== q.id) : [...d.favorites, q.id],
                }))
              }
            >
              {isFav ? "ブックマークから外す" : "ブックマークに追加"}
            </button>
          </p>
        </>
      )}
      {/* UX13: 設定と絞り込みは問題の下に置く（ユーザー指示） */}
      {!quickStart && (
        <>
      <label>
        モード
        <select
          value={mode}
          onChange={(e) => { setMode(e.target.value); restart({ mode: e.target.value }); }}
        >
          <option value="verified">通常演習（検証済みのみ）</option>
        </select>
      </label>
      <label>
        出題順
        <select
          aria-label="出題順"
          value={orderMode}
          onChange={(e) => { setOrderMode(e.target.value); restart({ orderMode: e.target.value }); }}
        >
          <option value="shuffle">シャッフル</option>
          <option value="sequence">登録順</option>
        </select>
      </label>
      <label>
        問題数（セッションの長さ）
        <input
          type="number"
          min={1}
          value={count}
          onChange={(e) => setCount(Number(e.target.value) || 10)}
          onBlur={() => restart({})}
        />
      </label>
      <section className="card" aria-label="演習の絞り込み">
        <h2>絞り込みと学習フォーカス</h2>
        <label>
          学習フォーカス
          <select
            aria-label="学習フォーカス"
            value={filters.focus}
            onChange={(e) => applyFilters({ ...filters, focus: e.target.value as PracticeFocus })}
          >
            {(Object.keys(FOCUS_LABELS) as PracticeFocus[]).map((f) => (
              <option key={f} value={f}>{FOCUS_LABELS[f]}</option>
            ))}
          </select>
        </label>
        <label>
          節
          <select
            aria-label="節"
            value={filters.sectionId ?? ""}
            onChange={(e) => applyFilters({ ...filters, sectionId: e.target.value || null })}
          >
            <option value="">すべて</option>
            {sectionChapters.map((c) => (
              <optgroup key={c.id} label={c.label}>
                {c.sections.map((s) => (
                  <option key={s.id} value={s.id}>{s.title}（p.{s.bookPage}）</option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <div style={{ marginTop: ".8rem" }}>
          <span>章（複数選択可）</span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: ".3rem 1rem" }}>
            {CHAPTERS.map((c) => (
              <label key={c.id}>
                <input type="checkbox" checked={filters.chapterIds.includes(c.id)} onChange={(e) => toggleChapter(c.id, e.target.checked)} /> {c.label}
              </label>
            ))}
          </div>
        </div>
        <div style={{ marginTop: ".8rem" }}>
          <span>難易度（複数選択可）</span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: ".3rem 1rem" }}>
            {PRACTICE_DIFFICULTIES.map((d) => (
              <label key={d}>
                <input
                  type="checkbox"
                  checked={filters.difficulties.includes(d)}
                  onChange={(e) =>
                    applyFilters({
                      ...filters,
                      difficulties: e.target.checked ? [...filters.difficulties, d] : filters.difficulties.filter((x) => x !== d),
                    })
                  }
                />{" "}
                難易度{d}
              </label>
            ))}
          </div>
        </div>
        <div style={{ marginTop: ".8rem" }}>
          <span>問題形式（複数選択可）</span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: ".3rem 1rem" }}>
            {FORMAT_OPTIONS.map((f: QuestionFormat) => (
              <label key={f}>
                <input
                  type="checkbox"
                  checked={filters.formats.includes(f)}
                  onChange={(e) =>
                    applyFilters({
                      ...filters,
                      formats: e.target.checked ? [...filters.formats, f] : filters.formats.filter((x) => x !== f),
                    })
                  }
                />{" "}
                {FORMAT_LABELS[f]}
              </label>
            ))}
          </div>
        </div>
        <p className="muted">
          対象プール {poolCount} 問から、問題数ぶんを1セッションとして出題します。条件を変えるとセッションは組み直されます。
        </p>
      </section>
        </>
      )}
    </main>
  );
}
