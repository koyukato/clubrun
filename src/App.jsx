import React, { useEffect, useMemo, useState } from "react";
import { supabase } from "./supabaseClient";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";

/* ========= ユーティリティ ========= */
const todayStr = () => new Date().toISOString().slice(0, 10);

/* ========= メインコンポーネント ========= */
export default function App() {
  const [user, setUser] = useState(null);

  // 参加情報（localStorage 保持）
  const [clubCode, setClubCode] = useState(localStorage.getItem("clubrun/clubCode") || "");
  const [clubId, setClubId] = useState(localStorage.getItem("clubrun/clubId") || "");
  const [meName, setMeName] = useState(localStorage.getItem("clubrun/meName") || "");
  const [meId, setMeId] = useState(localStorage.getItem("clubrun/meId") || "");

  // データ
  const [students, setStudents] = useState([]);
  const [records, setRecords] = useState([]);

  // UI
  const [date, setDate] = useState(todayStr());
  const [step, setStep] = useState(1);

  /* ====== 認証監視 ====== */
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setUser(data.session?.user ?? null));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => {
      setUser(s?.user ?? null);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  /* ====== データ読み込み ====== */
  useEffect(() => {
    if (!clubId || !user) return;
    (async () => {
      await fetchStudents(clubId);
      await fetchRecords(clubId);
    })();
  }, [clubId, user]);

  /* ====== Supabase CRUD ====== */
  async function fetchStudents(cid) {
    const { data, error } = await supabase
      .from("students")
      .select("id,name,created_at")
      .eq("club_id", cid)
      .order("created_at");
    if (error) console.error(error);
    setStudents(data || []);
  }

  async function fetchRecords(cid) {
    const { data, error } = await supabase
      .from("records")
      .select("id,student_id,d,km")
      .eq("club_id", cid);
    if (error) console.error(error);
    setRecords(data || []);
  }

  /* ====== クラブ参加（UPSERT） ====== */
  const joinClub = async () => {
    if (!user) { alert("まずログインしてください。"); return; }
    if (!clubCode.trim() || !meName.trim()) {
      alert("クラブコードと表示名を入力してください。");
      return;
    }

    // クラブ取得 or 作成
    let clubIdVal = "";
    const got = await supabase.from("clubs").select("id").eq("code", clubCode).maybeSingle();
    if (got.error && got.error.code !== "PGRST116") { alert(got.error.message); return; }
    if (got.data) {
      clubIdVal = got.data.id;
    } else {
      const created = await supabase.from("clubs").insert({ code: clubCode }).select("id").single();
      if (created.error) { alert(created.error.message); return; }
      clubIdVal = created.data.id;
    }

    // 自分の students 行を UPSERT（club_id × user_id で一意）
    const up = await supabase
      .from("students")
      .upsert({ club_id: clubIdVal, name: meName }, { onConflict: "club_id,user_id" })
      .select("id,name")
      .single();

    if (up.error) { alert(up.error.message); return; }

    setClubId(clubIdVal);
    setMeId(up.data.id);
    localStorage.setItem("clubrun/clubCode", clubCode);
    localStorage.setItem("clubrun/clubId", clubIdVal);
    localStorage.setItem("clubrun/meName", meName);
    localStorage.setItem("clubrun/meId", up.data.id);

    await fetchStudents(clubIdVal);
    await fetchRecords(clubIdVal);
  };

  /* ====== クラブ退出 ====== */
  const leaveClub = () => {
    setStudents([]); setRecords([]); setMeId(""); setClubId("");
    localStorage.removeItem("clubrun/clubCode");
    localStorage.removeItem("clubrun/clubId");
    localStorage.removeItem("clubrun/meName");
    localStorage.removeItem("clubrun/meId");
  };

  /* ====== 距離調整（自分だけ） ====== */
  const adjustKm = async (studentId, delta) => {
    if (!clubId || !user) return;
    if (studentId !== meId) return; // 念のためフロントでもガード

    const existing = records.find(r => r.student_id === studentId && r.d === date);
    const next = Math.max(0, Number(((existing?.km || 0) + delta).toFixed(3)));
    const payload = { club_id: clubId, student_id: studentId, d: date, km: next };

    const { data, error } = await supabase
      .from("records")
      .upsert(payload, { onConflict: "student_id,d" })
      .select()
      .single();

    if (error) { alert(error.message); return; }

    setRecords(prev => {
      const i = prev.findIndex(r => r.student_id === studentId && r.d === date);
      if (i === -1) return [...prev, data];
      const copy = [...prev]; copy[i] = data; return copy;
    });
  };

  /* ====== 集計 ====== */
  const totalAll = useMemo(
    () => records.reduce((a, r) => a + Number(r.km || 0), 0),
    [records]
  );
  const totalToday = useMemo(
    () => records.filter(r => r.d === date).reduce((a, r) => a + Number(r.km || 0), 0),
    [records, date]
  );

  /* ====== グラフ用データ：自分を左端に ====== */
  const barData = useMemo(() => {
    const raw = students.map((s) => {
      const sum = records
        .filter((r) => r.student_id === s.id)
        .reduce((a, r) => a + Number(r.km || 0), 0);
      return { id: s.id, name: s.name, km: sum };
    });

    const mine = raw.filter(d => d.id === meId);
    const others = raw.filter(d => d.id !== meId);
    // 残りは名前順に（任意）
    others.sort((a, b) => a.name.localeCompare(b.name, "ja"));
    return [...mine, ...others];
  }, [students, records, meId]);

  /* ====== ログインUI（2行構成 & 匿名ログイン＋昇格） ====== */
  const LoginBar = () => (
    <div className="mt-2 flex flex-col gap-2 text-sm text-gray-600">
      {user ? (
        // ログイン済み（匿名も含む）
        <div className="flex items-center justify-between gap-2">
          <span className="truncate">{user.email || "（匿名ユーザー）"}</span>
          <div className="flex items-center gap-2">
            {/* 匿名ユーザーの時だけ「メール昇格」ボタンを表示 */}
            {user?.is_anonymous && (
              <button
                className="px-3 py-1 rounded bg-amber-500 text-white hover:bg-amber-600"
                onClick={async () => {
                  const email = prompt("保護用のメールアドレスを入力してください（確認リンクを送ります）");
                  if (!email) return;
                  const { error } = await supabase.auth.updateUser({ email });
                  if (error) { alert(error.message); return; }
                  alert("確認メールを送りました。リンクを開くと、このゲストアカウントにメールが紐づきます。");
                }}
              >
                メールを追加して保護
              </button>
            )}
            <button
              className="px-3 py-1 rounded bg-gray-200 hover:bg-gray-300"
              onClick={() => supabase.auth.signOut()}
            >
              ログアウト
            </button>
          </div>
        </div>
      ) : (
        // 未ログイン：Magic Link + 匿名ログイン
        <div className="flex flex-col sm:flex-row sm:items-center justify-end gap-2">
          <button
            className="px-3 py-1 rounded bg-blue-600 text-white hover:bg-blue-700"
            onClick={async () => {
              const email = prompt("学校メールを入力してください（マジックリンクを送ります）");
              if (!email) return;
              const { error } = await supabase.auth.signInWithOtp({
                email,
                options: { emailRedirectTo: `${window.location.origin}/` },
              });
              if (error) alert(error.message);
              else alert("メールのリンクを開いてログインを完了してください。");
            }}
          >
            ログイン（Magic Link）
          </button>

          <button
            className="px-3 py-1 rounded bg-gray-700 text-white hover:bg-gray-800"
            onClick={async () => {
              const { error } = await supabase.auth.signInAnonymously();
              if (error) { alert(error.message); return; }
              alert("ゲストとして開始しました。この端末で継続利用できます。");
            }}
          >
            ゲストで始める
          </button>
        </div>
      )}
    </div>
  );

  /* ====== ヘッダー（タイトル1行＋ログインバー1行） ====== */
  const Header = () => (
    <div className="mb-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">🏃‍♀️ 部活ラン距離トラッカー</h1>
      </div>
      <LoginBar />
    </div>
  );

  /* ====== JSX ====== */
  return (
    <div className="min-h-screen bg-gray-100 text-gray-800 p-6">
      <div className="max-w-4xl mx-auto bg-white shadow-lg rounded-2xl p-8">
        <Header />

        {/* 未参加：フォーム（この画面では全期間の合計は非表示） */}
        {!clubId ? (
          <div className="space-y-4">
            <input
              className="border rounded px-4 py-2 w-full"
              placeholder="クラブコードを入力（例：RUN2025）"
              value={clubCode}
              onChange={(e) => setClubCode(e.target.value)}
            />
            <input
              className="border rounded px-4 py-2 w-full"
              placeholder="あなたの表示名（例：佐藤）"
              value={meName}
              onChange={(e) => setMeName(e.target.value)}
            />
            <button
              onClick={joinClub}
              className="bg-blue-600 text-white px-4 py-2 rounded w-full hover:bg-blue-700"
            >
              参加 / 作成
            </button>
            <p className="text-xs text-gray-500">
              ※同じクラブコードを入力した人は全員、同じデータを共有します。
            </p>
          </div>
        ) : (
          <>
            {/* 参加後のみ「全期間の合計」を強調表示 */}
            <div className="text-2xl font-bold text-center mb-6 text-blue-600">
              全期間の合計：{totalAll.toFixed(1)} km
            </div>

            {/* コントロール */}
            <div className="grid md:grid-cols-3 gap-4 items-end mb-4">
              <div>
                <label className="block text-sm mb-1">対象日</label>
                <input
                  type="date"
                  className="border rounded px-3 py-2 w-full"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </div>
              <div>
                <label className="block text-sm mb-1">増分 (km)</label>
                <input
                  type="number"
                  step="0.1"
                  min="0.1"
                  className="border rounded px-3 py-2 w-full"
                  value={step}
                  onChange={(e) => setStep(Math.max(0.1, parseFloat(e.target.value || "1")))}
                />
              </div>
              <div className="text-right">
                <div className="text-sm">今日の合計: <b>{totalToday.toFixed(1)} km</b></div>
                <button className="mt-2 px-3 py-1 rounded bg-gray-200 hover:bg-gray-300" onClick={leaveClub}>
                  クラブから退出
                </button>
              </div>
            </div>

            {/* 生徒カード：自分だけ表示 */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-8">
              {students
                .filter(s => s.id === meId)
                .map((s) => {
                  const todayKm = records.find(r => r.student_id === s.id && r.d === date)?.km || 0;
                  const sum = records.filter(r => r.student_id === s.id).reduce((a, r) => a + Number(r.km || 0), 0);

                  return (
                    <div key={s.id} className="border rounded-xl p-4 shadow bg-blue-50">
                      <div className="flex justify-between items-center mb-2">
                        <div className="font-semibold">
                          {s.name}
                          <span className="text-xs bg-blue-500 text-white px-2 py-1 rounded ml-2">自分</span>
                        </div>
                        <div className="text-xs text-gray-500">
                          合計 {sum.toFixed(1)} km / 今日 {Number(todayKm).toFixed(1)} km
                        </div>
                      </div>
                      <div className="flex items-center gap-2 justify-end">
                        <button
                          className="px-3 py-2 rounded bg-gray-200 hover:bg-gray-300"
                          onClick={() => adjustKm(s.id, -step)}
                        >−</button>
                        <button
                          className="px-3 py-2 rounded bg-blue-600 text-white hover:bg-blue-700"
                          onClick={() => adjustKm(s.id, step)}
                        >＋</button>
                      </div>
                    </div>
                  );
                })}
            </div>

            {/* 合計グラフ（全員表示・自分を左端に） */}
            <div className="h-80">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={barData}>
                  <XAxis dataKey="name" />
                  <YAxis />
                  <Tooltip />
                  <Bar dataKey="km" fill="#3b82f6" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
