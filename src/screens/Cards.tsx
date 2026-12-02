// 画面コンポーネント（バンドル分割バッチE1で src/App.tsx から分割。docs/DECISIONS.md #23）
// バッチC1で自己評価UIを追加（docs/DECISIONS.md #32）: 裏面表示後に3段階の自己評価を記録し、
// 演習と共通の SRS（store.srs、キーはカードID）に反映する。解答記録（records）には追加しない。
// 修正バッチFIX1（DECISIONS #34）: 種別フィルタ・章フィルタ・シャッフル有無を追加し、
// 既定では全種別をシャッフルして開始する（毎回同じ先頭カードから始まらない）。
// 自己評価→SRS の仕様は全種別で従来どおり維持する。
// UX10（DECISIONS #46）: 自己評価と「次のカード」のボタンをカードの真下へ移し、
// スクロールなしで操作できるようにした（状態表示はボタンの下へ）。
// 横展開バッチ（2026-12-02、R7/R9）: 画面名を「単語帳」に統一し、自己評価ラベルを
// 知ってる／あいまい／知らない に変更（内部の selfEval 語彙は従来どおり）。
// セッションの終了・結果画面（評価した単語の一覧に裏面＝定義も表示）、単語ブックマーク
// （☆、store.cardBookmarks）、中断セッションの保存・再開（store.cardDraft）を追加した。
// デッキが循環式で「最後のカード」が存在しない設計は従来どおりとし、終了はボタンで行う。
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { CARDS } from "../data/questions";
import { CHAPTERS } from "../data/structure";
import type { StoreData } from "../domain/store";
import { applyCardReview, isDue, type CardSelfEval } from "../domain/srs";
import { CARD_KIND_LABELS, cardKindOf, countCardsByKind, filterCards } from "../domain/cards";
import { seededShuffle } from "../domain/shuffle";
import type { FlashcardKind } from "../domain/types";

const EVAL_OPTIONS: { key: CardSelfEval; label: string }[] = [
 { key: "known", label: "知ってる" },
 { key: "unsure", label: "あいまい" },
 { key: "unknown", label: "知らない" },
];
const EVAL_LABELS: Record<CardSelfEval, string> = { known: "知ってる", unsure: "あいまい", unknown: "知らない" };
const KIND_ORDER: FlashcardKind[] = ["qa", "profile", "term", "reverse"];

const CARD_BY_ID = new Map(CARDS.map((c) => [c.id, c]));

interface CardDraftData {
 kind: FlashcardKind | null;
 chapterId: string | null;
 shuffleOn: boolean;
 seed: string;
 i: number;
 sessionEvals: { cardId: string; eval: CardSelfEval }[];
}

function readCardDraft(store: StoreData): CardDraftData | null {
 const d = store.cardDraft as CardDraftData | null;
 if (!d || typeof d !== "object" || typeof d.seed !== "string" || typeof d.i !== "number") return null;
 if (!Array.isArray(d.sessionEvals) || !d.sessionEvals.every((e) => e && typeof e.cardId === "string" && CARD_BY_ID.has(e.cardId))) return null;
 return {
  kind: d.kind ?? null,
  chapterId: d.chapterId ?? null,
  shuffleOn: d.shuffleOn !== false,
  seed: d.seed,
  i: Math.max(0, d.i | 0),
  sessionEvals: d.sessionEvals,
 };
}

export default function Cards({store, update}:{store:StoreData; update:any}){
 const navigate = useNavigate();
 const all=useMemo(()=>[...CARDS], []);
 const [draft0]=useState<CardDraftData|null>(()=>readCardDraft(store));
 const [resumed,setResumed]=useState(!!draft0 && (draft0.sessionEvals.length>0 || draft0.i>0));
 const [kind,setKind]=useState<FlashcardKind|null>(draft0?.kind ?? null);
 const [chapterId,setChapterId]=useState<string|null>(draft0?.chapterId ?? null);
 const [shuffleOn,setShuffleOn]=useState(draft0?.shuffleOn ?? true);
 const [seed,setSeed]=useState(()=>draft0?.seed ?? String(Date.now()));
 const [i,setI]=useState(draft0?.i ?? 0); const [flip,setFlip]=useState(false);
 const [phase,setPhase]=useState<"deck"|"result">("deck");
 const [sessionEvals,setSessionEvals]=useState<{cardId:string; eval:CardSelfEval}[]>(draft0?.sessionEvals ?? []);
 const filtered=useMemo(()=>filterCards(all, { kind, chapterId }), [all, kind, chapterId]);
 const ordered=useMemo(()=> shuffleOn? seededShuffle(filtered, `cards|${kind ?? "all"}|${chapterId ?? "all"}|${seed}`) : filtered, [filtered, shuffleOn, kind, chapterId, seed]);
 const kindCounts=useMemo(()=>countCardsByKind(all), [all]);
 const resetPosition=()=>{ setI(0); setFlip(false); };
 const c=ordered[i % Math.max(1,ordered.length)];
 // 前のカードへ（ユーザー指示 2026-10-31）: 表示中インデックス基準で循環する
 const prevCard=()=>{ if(ordered.length===0) return; const cur=((i % ordered.length)+ordered.length)%ordered.length; setFlip(false); setI((cur-1+ordered.length)%ordered.length); };
 const st=c? store.srs[c.id] : undefined;
 const evaluated=all.filter(x=>store.srs[x.id]).length;
 const evaluate=(ev:CardSelfEval)=>{ if(!c) return; update((d:StoreData)=>{ d.srs[c.id]=applyCardReview(d.srs[c.id], c.id, ev); return d; }); setSessionEvals(es=>[...es, { cardId: c.id, eval: ev }]); setFlip(false); setI(i+1); };
 const isBookmarked = c ? store.cardBookmarks.includes(c.id) : false;
 const toggleBookmark=()=>{ if(!c) return; update((d:StoreData)=>{ d.cardBookmarks = d.cardBookmarks.includes(c.id) ? d.cardBookmarks.filter(x=>x!==c.id) : [...d.cardBookmarks, c.id]; return d; }); };

 // 中断セッションの保存（再読み込み・再訪で再開できるように）。結果表示中は保存しない。
 useEffect(()=>{
  if (phase!=="deck") return;
  const data: CardDraftData = { kind, chapterId, shuffleOn, seed, i, sessionEvals };
  update((d:StoreData)=>{ d.cardDraft = data; return d; });
  // eslint-disable-next-line react-hooks/exhaustive-deps
 }, [kind, chapterId, shuffleOn, seed, i, sessionEvals, phase]);
 const suspend=()=>{ const data: CardDraftData = { kind, chapterId, shuffleOn, seed, i, sessionEvals }; update((d:StoreData)=>{ d.cardDraft = data; return d; }); navigate("/"); };
 const finish=()=>{ update((d:StoreData)=>{ d.cardDraft = null; return d; }); setPhase("result"); };
 const discardDraft=()=>{ update((d:StoreData)=>{ d.cardDraft = null; return d; }); setResumed(false); setSessionEvals([]); resetPosition(); };
 const restartSession=()=>{ setSessionEvals([]); resetPosition(); setPhase("deck"); };

 if (phase==="result") {
  const lastEvalByCard = new Map<string, CardSelfEval>();
  for (const e of sessionEvals) lastEvalByCard.set(e.cardId, e.eval);
  const rows = [...lastEvalByCard.entries()];
  const counts = { known: 0, unsure: 0, unknown: 0 };
  for (const [, ev] of rows) counts[ev]++;
  return <main><h1>単語帳</h1>
  <section className="card" aria-label="単語帳の結果">
   <h2>結果</h2>
   <p>評価した単語: {rows.length} 件 ・ 知ってる {counts.known} ・ あいまい {counts.unsure} ・ 知らない {counts.unknown}</p>
   <p><button type="button" onClick={restartSession}>最初から</button>{" "}<button type="button" className="ghost" onClick={()=>setPhase("deck")}>単語帳に戻る</button></p>
  </section>
  {rows.length===0 ? <p className="card">このセッションで評価した単語はまだありません。</p> :
   rows.map(([cardId, ev])=>{ const card=CARD_BY_ID.get(cardId); if(!card) return null; return <div className="card" key={cardId}>
    <p><span className="badge">{EVAL_LABELS[ev]}</span> {store.cardBookmarks.includes(cardId) && <><span className="badge">★ブックマーク</span> </>}<strong>{card.front}</strong></p>
    <p style={{whiteSpace:"pre-wrap"}}>{card.back}</p>
   </div>; })}
  </main>;
 }

 return <main><h1>単語帳</h1>
 {resumed && <section className="card" aria-label="再開したセッション"><p>中断した単語帳を再開しました（このセッションで {sessionEvals.length} 件評価済み）。</p><p><button type="button" className="ghost" onClick={discardDraft}>破棄して最初から</button></p></section>}
 {!c ? <p className="card">対象カードがありません。種別・章の条件を変えてください。</p> :
 <><div className="card flash" role="button" aria-label="カード反転" tabIndex={0} onClick={()=>setFlip(!flip)} onKeyDown={e=>{ if(e.key==="Enter"||e.key===" "){ e.preventDefault(); setFlip(!flip); } }}>{flip? c.back : c.front}</div>
 {/* UX10: 操作ボタンはカードの真下に置く（スクロールなしで届くように） */}
 {flip
  ? <p>自己評価: {EVAL_OPTIONS.map(o=><button key={o.key} onClick={()=>evaluate(o.key)}>{o.label}</button>)}{" "}<button type="button" className="ghost" onClick={prevCard}>前のカード</button>{" "}<button type="button" className="ghost" onClick={()=>{setFlip(false); setI(i+1);}}>次のカード</button></p>
  : <p><button type="button" onClick={()=>setFlip(true)}>裏面を表示</button>{" "}<button type="button" className="ghost" onClick={prevCard}>前のカード</button>{" "}<button type="button" className="ghost" onClick={()=>{setFlip(false); setI(i+1);}}>次のカード</button> <span className="muted">裏面を表示すると自己評価を記録できます。</span></p>}
 <p><button type="button" className="ghost" onClick={toggleBookmark}>{isBookmarked? "★ ブックマーク済み（外す）" : "☆ ブックマーク"}</button>{" "}<button type="button" className="ghost" onClick={suspend}>中断する</button>{" "}<button type="button" className="ghost" onClick={finish}>終了する</button></p>
 <p className="muted">正式カード ／ 種別: {CARD_KIND_LABELS[cardKindOf(c)]} ／ 章: {c.chapterId} ／ 節: {c.sectionId} ／ 対象カード {ordered.length} 件（全 {all.length} 件）</p>
 <p className="muted">{st? <>このカードの状態: 評価済み（復習 {st.repetitions} 回 ・ 次回 {st.dueAt.slice(0,10)}{isDue(st)?" ・ 期限到来":""}）</> : "このカードの状態: 未評価"} ／ 評価済み {evaluated} / 全 {all.length} 件</p></>}
 <p><label>種別<select aria-label="種別" value={kind ?? ""} onChange={e=>{ setKind(e.target.value===""? null : e.target.value as FlashcardKind); setSessionEvals([]); resetPosition(); }}><option value="">すべて（{all.length}件）</option>{KIND_ORDER.map(k=><option key={k} value={k}>{CARD_KIND_LABELS[k]}（{kindCounts[k]}件）</option>)}</select></label>{" "}
 <label>章<select aria-label="章" value={chapterId ?? ""} onChange={e=>{ setChapterId(e.target.value===""? null : e.target.value); setSessionEvals([]); resetPosition(); }}><option value="">すべて</option>{CHAPTERS.map(ch=><option key={ch.id} value={ch.id}>{ch.label}</option>)}</select></label>{" "}
 <label>並び<select aria-label="並び" value={shuffleOn? "shuffle" : "sequence"} onChange={e=>{ setShuffleOn(e.target.value==="shuffle"); resetPosition(); }}><option value="shuffle">シャッフル</option><option value="sequence">登録順</option></select></label>{" "}
 {shuffleOn && <button className="ghost" onClick={()=>{ setSeed(String(Date.now())); resetPosition(); }}>シャッフルし直す</button>}</p>
 <p className="muted">カードは一問一答・プロフィール・用語・逆引きの4種別があります。自己評価はSRS（間隔反復）に反映され、学習分析・ホームの期限到来件数にも数えられます（解答記録には追加されません）。</p></main>;
}
