// 국내 박스오피스 서버 (외부 패키지 없음, 기존 server.js 와 따로 동작)
// 실행: node boxoffice.js  →  http://127.0.0.1:3100
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

try { process.loadEnvFile(path.join(__dirname, ".env")); } catch { /* 파일이 없으면 환경변수만 사용 */ }

const HOST = "127.0.0.1";
const PORT = Number(process.env.BOXOFFICE_PORT) || 3100;
const KOBIS = (process.env.KOBIS_API_KEY || "").trim();
const TMDB = (process.env.TMDB_API_KEY || "").trim();
const DAY = 86400e3;
const FIRST = "2004-01-01";

class Fail extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// 집계가 끝난 가장 최근 날짜 = 한국 시간 어제
const yesterday = () => new Date(Date.now() + 9 * 3600e3 - DAY).toISOString().slice(0, 10);
const shift = (date, n) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);

const cache = new Map(); // 날짜별 일별 순위 (10분)

async function daily(date) {
  const hit = cache.get(date);
  if (hit && Date.now() - hit.at < 10 * 60e3) return hit.list;
  const query = new URLSearchParams({ key: KOBIS, targetDt: date.replaceAll("-", "") });
  const res = await fetch(`https://www.kobis.or.kr/kobisopenapi/webservice/rest/boxoffice/searchDailyBoxOfficeList.json?${query}`,
    { signal: AbortSignal.timeout(15000) }).catch(() => null);
  const data = res?.ok ? await res.json().catch(() => null) : null;
  // KOBIS 는 키 오류도 HTTP 200 + faultInfo 로 알려 준다
  if (data?.faultInfo) throw new Fail(502, `KOBIS 조회에 실패했어요. (${data.faultInfo.message})`);
  const list = data?.boxOfficeResult?.dailyBoxOfficeList;
  if (!Array.isArray(list)) throw new Fail(502, "KOBIS에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.");
  if (list.length) cache.set(date, { at: Date.now(), list });
  return list;
}

// ── 포스터: TMDB 검색 결과에서 제목과 개봉연도가 모두 같은 영화 하나만 인정한다
const posters = new Map();
const plain = (s) => (s || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

async function findPoster(title, openDt) {
  const year = (openDt || "").slice(0, 4);
  if (!TMDB || !/^\d{4}$/.test(year)) return null;
  const id = `${plain(title)}|${year}`;
  if (posters.has(id)) return posters.get(id);
  const token = TMDB.startsWith("eyJ");
  const query = new URLSearchParams({ query: title, language: "ko-KR", region: "KR", include_adult: "false", ...(token ? {} : { api_key: TMDB }) });
  const res = await fetch(`https://api.themoviedb.org/3/search/movie?${query}`,
    { headers: token ? { Authorization: `Bearer ${TMDB}` } : {}, signal: AbortSignal.timeout(8000) }).catch(() => null);
  const data = res?.ok ? await res.json().catch(() => null) : null;
  if (!data) return null; // 일시 오류는 저장하지 않아 다음에 다시 찾는다
  const same = data.results.filter((m) =>
    (m.release_date || "").startsWith(year) && [m.title, m.original_title].some((t) => plain(t) === plain(title)));
  const poster = same.length === 1 ? same[0].poster_path : null; // 여러 편이 겹치면 표시하지 않는다
  posters.set(id, poster);
  return poster;
}

const entry = (m) => ({
  code: m.movieCd, title: m.movieNm, openDt: m.openDt.trim(),
  audience: Number(m.audiCnt), sales: Number(m.salesAmt), total: Number(m.audiAcc),
});

async function boxoffice(end) {
  if (!KOBIS) throw new Fail(500, ".env 파일의 KOBIS_API_KEY 에 키를 넣고 서버를 다시 실행해 주세요.");
  const dates = Array.from({ length: 7 }, (_, i) => shift(end, i - 6));
  const lists = await Promise.all(dates.map(daily));

  // 7일 합계: 누적 관객은 그 영화가 마지막으로 순위에 든 날의 값
  const sum = new Map();
  lists.forEach((list, i) => {
    for (const m of list.map(entry)) {
      const prev = sum.get(m.code);
      sum.set(m.code, { ...m, audience: m.audience + (prev?.audience || 0), sales: m.sales + (prev?.sales || 0), days: (prev?.days || 0) + 1, totalDate: dates[i] });
    }
  });
  const week = [...sum.values()].sort((a, b) => b.audience - a.audience).slice(0, 10);
  const day = lists[6].map((m) => ({ ...entry(m), totalDate: end })); // KOBIS 순위(매출액 기준) 그대로

  await Promise.all([...week, ...day].map(async (m) => { m.poster = await findPoster(m.title, m.openDt); }));
  return { start: dates[0], end, week, day };
}

// ── 실시간 예매율: 오픈 API 에는 없어서 KOBIS 공개 페이지가 열릴 때 보내는 조회를 그대로 한다
const BOOKING_URL = "https://www.kobis.or.kr/kobis/business/stat/boxs/findRealTicketList.do";
const entities = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", "#039": "'" };
const decode = (s) => s.replace(/&(amp|lt|gt|quot|#0?39);/g, (_, k) => entities[k]);
let booked = null; // { at, data } 5분 저장, 동시에 여러 번 요청하지 않는다
let booking = null;

async function fetchBooking() {
  const first = await fetch(BOOKING_URL, { signal: AbortSignal.timeout(20000) });
  const token = (await first.text()).match(/name="CSRFToken" value="([^"]+)"/)?.[1];
  const cookie = first.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  if (!first.ok || !token) throw new Error("token");
  const res = await fetch(BOOKING_URL, {
    method: "POST", headers: { Cookie: cookie }, signal: AbortSignal.timeout(30000),
    body: new URLSearchParams({ CSRFToken: token, loadEnd: "0", dmlMode: "search", repNationCd: "", areaCd: "" }),
  });
  const html = await res.text();
  const body = html.split("<tbody")[1]?.split("</tbody>")[0] || "";
  const movies = [...body.matchAll(/<tr[^>]*id="tr_"[^>]*>([\s\S]*?)<\/tr>/g)].map(([, row]) => {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(([, c]) => c.replace(/<[^>]*>/g, "").trim());
    const count = (s) => Number((s || "").replace(/[,%]/g, ""));
    return {
      title: decode(row.match(/title="([^"]*)"/)?.[1] || cells[1] || ""),
      openDt: cells[2] || "", rate: count(cells[3]), audience: count(cells[6]),
    };
  }).filter((m) => m.title && Number.isFinite(m.rate)).sort((a, b) => b.rate - a.rate).slice(0, 10);
  if (!movies.length) throw new Error("empty"); // 페이지 구조가 바뀌면 여기서 걸린다
  return { movies, time: html.match(/조회일시\s*:\s*([\d/]+ [\d:]+)/)?.[1] || "" };
}

async function bookingTop() {
  if (booked && Date.now() - booked.at < 5 * 60e3) return booked.data;
  booking ||= fetchBooking()
    .then((data) => { booked = { at: Date.now(), data }; return data; })
    .catch(() => { throw new Fail(502, "KOBIS 실시간 예매율을 가져오지 못했어요. 잠시 후 새로고침해 주세요."); })
    .finally(() => { booking = null; });
  return booking;
}

// 차트 라이브러리는 이 두 파일만 내보낸다 (상위 폴더의 node_modules 도 찾는다)
const LIBS = {
  "/echarts.min.js": "echarts/dist/echarts.min.js",
  "/echarts-gl.min.js": "echarts-gl/dist/echarts-gl.min.js",
};

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(body);
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, `http://${HOST}`);
    if (url.pathname === "/") {
      return send(res, 200, fs.readFileSync(path.join(__dirname, "boxoffice.html")), "text/html; charset=utf-8");
    }
    try {
      if (Object.hasOwn(LIBS, url.pathname)) {
        return send(res, 200, fs.readFileSync(require.resolve(LIBS[url.pathname])), "text/javascript; charset=utf-8");
      }
      if (url.pathname === "/api/booking") return send(res, 200, JSON.stringify(await bookingTop()));
      if (url.pathname !== "/api/boxoffice") throw new Fail(404, "없는 주소입니다.");
      const last = yesterday();
      const date = url.searchParams.get("date") || last;
      const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) && shift(date, 0) === date && date >= FIRST && date <= last;
      if (!valid) throw new Fail(400, `${FIRST}부터 ${last}까지의 날짜를 선택해 주세요.`);
      send(res, 200, JSON.stringify({ ...(await boxoffice(date)), last, first: FIRST }));
    } catch (e) {
      const known = e instanceof Fail;
      console.error(known ? e.message : e.name); // 키가 든 주소가 남지 않게 한다
      send(res, known ? e.status : 502, JSON.stringify({ error: known ? e.message : "박스오피스를 가져오지 못했어요. 잠시 후 다시 시도해 주세요." }));
    }
  })
  .listen(PORT, HOST, () => console.log(`http://${HOST}:${PORT} 에서 실행 중 (종료: Ctrl+C)`));
