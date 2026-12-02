import { test, expect, type Page } from "@playwright/test";

/**
 * 横展開バッチ（2026-12-02）検証用の一時スペック。検証後に削除する。
 * 対象: R1 シャッフル既定 / R2 即時判定 / R3 間違いの記憶ルール /
 * R4・R5 セッション中断・再開 / R6 結果一覧の絞り込み / R7・R9 単語帳 /
 * R10 ブラウザの戻る・進む / 模試は即時判定しない（回帰）。
 */
test.use({ viewport: { width: 375, height: 812 } });

const STORE_KEY = "spice-herb-master:v1";
async function readStore(page: Page): Promise<any> {
  return page.evaluate((k) => {
    const raw = localStorage.getItem(k);
    return raw ? JSON.parse(raw) : null;
  }, STORE_KEY);
}

let errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
});
test.afterEach(async () => {
  expect(errors, `pageerrors: ${errors.join(" | ")}`).toEqual([]);
});

test("R1/R2: シャッフル既定ON・選択式と正誤判定は即時判定、複数選択は個数が揃った時点で判定", async ({ page }) => {
  await page.goto("#/practice");
  await expect(page.getByRole("heading", { name: "演習" })).toBeVisible();
  // R1: 出題順の既定はシャッフル
  await expect(page.getByLabel("出題順")).toHaveValue("shuffle");

  // 単一選択（四択）: 確定ボタンが無く、選んだ瞬間に判定される
  await page.getByRole("checkbox", { name: "四択" }).check();
  await page.getByLabel("出題順").selectOption("sequence");
  await expect(page.getByRole("group", { name: "選択肢" })).toBeVisible();
  await expect(page.getByRole("button", { name: "回答を確定する" })).toHaveCount(0);
  await page.getByRole("group", { name: "選択肢" }).locator("label").first().click();
  await expect(page.getByText(/（スコア \d+%）/)).toBeVisible();
  await expect(page.getByRole("button", { name: /確定済み/ })).toBeDisabled();

  // 正誤判定: ボタンを押した瞬間に判定される
  await page.getByRole("checkbox", { name: "四択" }).uncheck();
  await page.getByRole("checkbox", { name: "正誤判定" }).check();
  await expect(page.getByRole("button", { name: "○ 正しい" })).toBeVisible();
  await page.getByRole("button", { name: "○ 正しい" }).click();
  await expect(page.getByText(/（スコア \d+%）/)).toBeVisible();

  // 複数選択: 選び終わる（正解の個数に達する）まで判定されず、達した時点で判定される
  await page.getByRole("checkbox", { name: "正誤判定" }).uncheck();
  await page.getByRole("checkbox", { name: "多択" }).check();
  await expect(page.getByRole("group", { name: "選択肢" })).toBeVisible();
  const labels = page.getByRole("group", { name: "選択肢" }).locator("label");
  const n = await labels.count();
  expect(n).toBeGreaterThan(1);
  let judgedAt = -1;
  for (let k = 0; k < n; k++) {
    await labels.nth(k).click();
    if (await page.getByText(/（スコア \d+%）/).isVisible()) { judgedAt = k + 1; break; }
  }
  expect(judgedAt).toBeGreaterThan(0); // 個数が揃った時点で判定された
});

test("R3: 間違いはリセットされ、通常演習の解き直し正解では進まず、期限到来の復習正解でのみ進む", async ({ page }) => {
  const tomorrow = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  await page.addInitScript(
    ({ key, due }) => {
      if (localStorage.getItem(key)) return; // 初回ロード時のみシード（再読み込みで状態を潰さない）
      localStorage.setItem(key, JSON.stringify({
        records: [],
        srs: { "q1-b-def": { itemId: "q1-b-def", easeFactor: 2.5, intervalDays: 6, repetitions: 2, dueAt: due, lastReviewedAt: "2026-12-01T00:00:00.000Z" } },
        favorites: [], goalPerDay: 10,
        reader: { sectionId: "", fontSize: 16, dark: false, bookmarks: [], highlights: {}, notes: {} },
        examDraft: null,
      }));
    },
    { key: STORE_KEY, due: tomorrow },
  );
  await page.goto("#/practice");
  await expect(page.getByRole("heading", { name: "演習" })).toBeVisible();
  await page.getByLabel("出題順").selectOption("sequence");
  await expect(page.getByRole("heading", { name: /両者は何という植物の一部/ })).toBeVisible();

  // 1) 間違える → SRS は repetitions=0・intervalDays=1 にリセットされる（間違いの登録）
  await page.getByLabel("回答入力").fill("ミント");
  await page.getByRole("button", { name: "回答を確定する" }).click();
  await expect(page.getByText(/不正解（スコア/)).toBeVisible();
  await expect.poll(async () => { const s = await readStore(page); const e = s?.srs?.["q1-b-def"]; return e ? `${e.repetitions}/${e.intervalDays}` : "none"; }).toBe("0/1");

  // 期限を過去にして再読み込み → 通常演習（フォーカス=すべて）で解き直して正解しても SRS は進まない
  await page.evaluate((key) => {
    const s = JSON.parse(localStorage.getItem(key)!);
    s.srs["q1-b-def"].dueAt = new Date(Date.now() - 3600 * 1000).toISOString();
    localStorage.setItem(key, JSON.stringify(s));
  }, STORE_KEY);
  await page.reload();
  await expect(page.getByRole("heading", { name: /両者は何という植物の一部/ })).toBeVisible();
  await page.getByLabel("回答入力").fill("芳香性植物");
  await page.getByRole("button", { name: "回答を確定する" }).click();
  await expect(page.getByText(/正解（スコア/)).toBeVisible();
  await expect.poll(async () => { const s = await readStore(page); const e = s?.srs?.["q1-b-def"]; return e ? `${e.repetitions}/${e.intervalDays}` : "none"; }).toBe("0/1");

  // 2) 復習期限フォーカスで正解すると SRS が進む（repetitions 0→1）
  await page.goto("#/");
  await page.getByRole("link", { name: "復習を始める" }).click();
  await expect(page.getByRole("heading", { name: /両者は何という植物の一部/ })).toBeVisible();
  await page.getByLabel("回答入力").fill("芳香性植物");
  await page.getByRole("button", { name: "回答を確定する" }).click();
  await expect(page.getByText(/正解（スコア/)).toBeVisible();
  await expect.poll(async () => { const s = await readStore(page); const e = s?.srs?.["q1-b-def"]; return e ? `${e.repetitions}/${e.intervalDays}` : "none"; }).toBe("1/1");
  // 解答記録は追記のみ（消えていない）: 誤答1件＋正解2件
  const s = await readStore(page);
  expect(s.records.filter((r: any) => r.questionId === "q1-b-def").length).toBe(3);
});

test("R4/R5/R6: 中断→再開（再読み込み耐性）→終了→結果一覧の絞り込みと見直し", async ({ page }) => {
  await page.goto("#/practice");
  await expect(page.getByRole("heading", { name: "演習" })).toBeVisible();
  await page.getByLabel("出題順").selectOption("sequence");
  await page.getByLabel("問題数（セッションの長さ）").fill("3");
  await page.getByRole("heading", { name: "演習" }).click(); // blur で組み直し
  await expect(page.getByText(/セッション 1 \/ 3 問/)).toBeVisible();
  await page.getByLabel("回答入力").fill("芳香性植物");
  await page.getByRole("button", { name: "回答を確定する" }).click();
  await expect(page.getByText(/正解（スコア/)).toBeVisible();
  await page.getByRole("button", { name: "次の問題へ" }).click();
  await expect(page.getByText(/セッション 2 \/ 3 問/)).toBeVisible();

  // 中断する → ホームへ。演習に戻ると再開バナーと進捗が復元される
  await page.getByRole("button", { name: "中断する" }).click();
  await expect(page.getByRole("heading", { name: "スパイス＆ハーブ検定1級 学習アプリ" })).toBeVisible();
  await page.goto("#/practice");
  await expect(page.getByText(/中断したセッションを再開しました/)).toBeVisible();
  await expect(page.getByText(/セッション 2 \/ 3 問/)).toBeVisible();
  // 再読み込みでもセッションは保持される
  await page.reload();
  await expect(page.getByText(/セッション 2 \/ 3 問/)).toBeVisible();

  // 終了する → 結果一覧（全問・状態タグ・件数つきチップ）
  await page.getByRole("button", { name: "終了する" }).click();
  await expect(page.getByText("セッション完了")).toBeVisible();
  await expect(page.getByText(/結果一覧（全3問）/)).toBeVisible();
  await expect(page.getByRole("button", { name: /すべて（3）/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /正解（1）/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /未回答（2）/ })).toBeVisible();
  // 未回答で絞り込むと2件だけになり、見直し（正解・解説）が開ける
  await page.getByRole("button", { name: /未回答（2）/ }).click();
  await expect(page.locator("section[aria-label='セッション結果一覧'] .card")).toHaveCount(2);
  await page.getByText("正解と解説を見る（見直し）").first().click();
  await expect(page.getByText(/解説:/).first()).toBeVisible();
  // 終了したのでドラフトは消えている
  const s = await readStore(page);
  expect(s.practiceDraft).toBeNull();
});

test("R7/R9: 単語帳の名称・評価で次へ・ブックマーク・結果に定義・中断再開", async ({ page }) => {
  await page.goto("#/cards");
  await expect(page.getByRole("heading", { name: "単語帳" })).toBeVisible();
  await page.getByLabel("並び").selectOption("sequence");
  const card = page.getByRole("button", { name: "カード反転" });
  const front = (await card.textContent())?.trim();
  await card.click();
  const back = (await card.textContent())?.trim();
  expect(back).not.toBe(front);
  // ブックマーク ☆
  await page.getByRole("button", { name: /ブックマーク/ }).click();
  await expect(page.getByRole("button", { name: /ブックマーク済み/ })).toBeVisible();
  // 評価ボタン（知ってる）で次のカードへ進む
  await page.getByRole("button", { name: "知ってる" }).click();
  await expect.poll(async () => (await card.textContent())?.trim()).not.toBe(back);
  let s = await readStore(page);
  expect(s.cardBookmarks.length).toBe(1);
  expect(Object.keys(s.srs).filter((k) => k.startsWith("card-")).length).toBe(1);
  // 終了する → 結果に評価した単語と定義（裏面）が出る
  await page.getByRole("button", { name: "終了する" }).click();
  await expect(page.getByText(/評価した単語: 1 件/)).toBeVisible();
  await expect(page.getByText(front!, { exact: false })).toBeVisible();
  await expect(page.getByText(back!, { exact: false })).toBeVisible();
  // 戻って1件評価し、中断→再訪で再開バナー、破棄できる
  await page.getByRole("button", { name: "単語帳に戻る" }).click();
  await card.click();
  await page.getByRole("button", { name: "あいまい" }).click();
  await page.getByRole("button", { name: "中断する" }).click();
  await expect(page.getByRole("heading", { name: "スパイス＆ハーブ検定1級 学習アプリ" })).toBeVisible();
  await page.goto("#/cards");
  await expect(page.getByText(/中断した単語帳を再開しました/)).toBeVisible();
  await page.getByRole("button", { name: "破棄して最初から" }).click();
  await expect(page.getByText(/中断した単語帳を再開しました/)).toHaveCount(0);
  s = await readStore(page);
  expect(s.cardDraft?.sessionEvals?.length ?? 0).toBe(0);
});

test("R10/回帰: ブラウザの戻る・進むが効き、模試では即時判定しない", async ({ page }) => {
  await page.goto("#/");
  await expect(page.getByRole("heading", { name: "スパイス＆ハーブ検定1級 学習アプリ" })).toBeVisible();
  await page.getByRole("navigation", { name: "メインナビゲーション" }).getByRole("link", { name: "演習", exact: true }).click();
  await expect(page.getByRole("heading", { name: "演習" })).toBeVisible();
  await page.getByRole("navigation", { name: "メインナビゲーション" }).getByRole("link", { name: "単語帳" }).click();
  await expect(page.getByRole("heading", { name: "単語帳" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "演習" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "スパイス＆ハーブ検定1級 学習アプリ" })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole("heading", { name: "演習" })).toBeVisible();

  // 模試: 選択しても即時判定されず、終了まで正誤は出ない
  await page.goto("#/exam");
  await expect(page.getByRole("heading", { name: "模擬試験（練習用）" })).toBeVisible();
  await page.getByRole("button", { name: "開始（途中状態を保存）" }).click();
  await expect(page.getByText(/問題 1 \//)).toBeVisible();
  const group = page.getByRole("group", { name: "選択肢" });
  if (await group.isVisible()) {
    await group.locator("label").first().click();
    await expect(page.getByText(/（スコア \d+%）/)).toHaveCount(0);
  }
  await page.getByRole("button", { name: "模試を中止する（記録しません）" }).click();
  await expect(page.getByRole("button", { name: "開始（途中状態を保存）" })).toBeVisible();
});
