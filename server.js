// 영화 추천 서버 (외부 패키지 없음)
// 실행: node server.js  →  http://127.0.0.1:3000
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

// 같은 폴더의 .env 를 읽는다 (이미 설정된 환경변수가 우선)
try { process.loadEnvFile(path.join(__dirname, ".env")); } catch { /* 파일이 없으면 환경변수만 사용 */ }

const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT) || 3000;
const KEY = (process.env.TMDB_API_KEY || "").trim();

const LISTS = { popular: "movie/popular", now_playing: "movie/now_playing", top_rated: "movie/top_rated", upcoming: "discover/movie" };

// 추천영화: 장르마다 한 편 (TMDB 장르 번호)
const GENRES = [["액션", 28], ["SF", 878], ["판타지", 14], ["전쟁", 10752], ["공포", 27], ["스릴러", 53], ["드라마", 18], ["코미디", 35], ["로맨스", 10749], ["가족", 10751], ["애니", 16]];
const ANIMATION = 16;
// OTT 선택값 → TMDB 서비스 번호 ("1" 은 구독형 OTT 전체)
const OTT = { 1: "", netflix: "8|1796", tving: "1883", wavve: "356", watcha: "97", disney: "337" };

// seen 이 있으면(새로고침) 아직 안 보여준 상위권 영화 중에서 무작위로 고른다
const ottParams = (ott) => Object.hasOwn(OTT, ott)
  ? { watch_region: "KR", with_watch_monetization_types: "flatrate", ...(OTT[ott] ? { with_watch_providers: OTT[ott] } : {}) }
  : {};

async function recommend(ott, seen) {
  // 기준: 2000년 이후 개봉, 6개월 이상 지남, 평가 1,000명 이상 중 평점이 가장 높은 작품
  const base = {
    "primary_release_date.gte": "2000-01-01",
    "primary_release_date.lte": new Date(Date.now() - 180 * 86400e3).toISOString().slice(0, 10),
    "vote_count.gte": 1000, sort_by: "vote_average.desc", include_adult: "false",
    ...ottParams(ott),
  };
  // 애니메이션이 여러 장르를 차지하지 않도록 '애니' 칸에만 넣는다
  const results = await Promise.all(GENRES.map(([, id]) =>
    tmdb("discover/movie", { ...base, with_genres: id, ...(id === ANIMATION ? {} : { without_genres: ANIMATION }) })));
  const used = new Set(); // 같은 영화를 두 번 추천하지 않는다
  const movies = [];
  results.forEach((data, i) => {
    const pool = data.results.filter((m) => !used.has(m.id));
    const fresh = seen ? pool.filter((m) => !seen.has(m.id)) : [];
    const from = fresh.length ? fresh : pool;
    const m = from[seen ? Math.floor(Math.random() * from.length) : 0];
    if (!m) return;
    used.add(m.id);
    movies.push({ ...card(m), genre: GENRES[i][0] });
  });
  return { page: 1, more: false, movies };
}

class Fail extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// 키는 서버에서만 쓴다. v4 읽기 액세스 토큰(eyJ…)은 헤더로, v3 API 키는 api_key 로 보낸다
async function tmdb(resource, params = {}) {
  if (!KEY) throw new Fail(500, ".env 파일의 TMDB_API_KEY 에 키를 넣고 서버를 다시 실행해 주세요.");
  const token = KEY.startsWith("eyJ");
  const query = new URLSearchParams({ language: "ko-KR", ...params, ...(token ? {} : { api_key: KEY }) });
  const res = await fetch(`https://api.themoviedb.org/3/${resource}?${query}`, {
    headers: token ? { Authorization: `Bearer ${KEY}` } : {},
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  if (!res) throw new Fail(502, "TMDB에 연결하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.");
  if (res.status === 401) throw new Fail(502, "TMDB가 키를 거절했어요. .env 의 TMDB_API_KEY 를 확인해 주세요.");
  if (res.status === 404) throw new Fail(404, "영화 정보를 찾을 수 없어요.");
  if (!res.ok) throw new Fail(502, `TMDB 조회에 실패했어요. (HTTP ${res.status})`);
  return res.json();
}

const card = (m) => ({
  id: m.id, title: m.title, date: m.release_date || "", rating: m.vote_average || 0, votes: m.vote_count || 0,
  poster: m.poster_path, backdrop: m.backdrop_path, overview: m.overview || "",
});

const page = (data) => ({ page: data.page, more: data.page < Math.min(data.total_pages, 500), movies: data.results.map(card) });

// ── OTT 공개 예정작: TMDB 디지털 공개일의 메모(note)에 적힌 서비스 이름으로 고른다
// 티빙·웨이브·왓챠는 TMDB에 예정 정보가 없다
const SOON = { netflix: /netflix|넷플릭스/i, disney: /disney|디즈니/i };
const SOON_NAMES = { netflix: "넷플릭스", disney: "디즈니+" };
let schedule; // { at, items } 조회가 많아 1시간 동안 다시 쓴다

async function buildSchedule() {
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 33 * 3600e3).toISOString().slice(0, 10);
  const query = (region, page) => tmdb("discover/movie", { region, page, "release_date.gte": tomorrow, with_release_type: "4", sort_by: "popularity.desc", include_adult: "false" });
  const [kr, us] = await Promise.all([query("KR", 1), query("US", 1)]);
  const rest = await Promise.all(Array.from({ length: Math.max(Math.min(us.total_pages, 15) - 1, 0) }, (_, i) => query("US", i + 2)));
  const movies = new Map([kr, us, ...rest].flatMap((d) => d.results).map((m) => [m.id, m]));

  const items = [];
  const all = [...movies.values()];
  for (let i = 0; i < all.length; i += 15) { // TMDB 호출 제한을 넘지 않게 나눠 부른다
    await Promise.all(all.slice(i, i + 15).map(async (m) => {
      const data = await tmdb(`movie/${m.id}/release_dates`).catch(() => null);
      for (const [service, pattern] of Object.entries(SOON)) {
        const found = (data?.results || []).flatMap((r) => r.release_dates
          .filter((d) => d.type === 4 && pattern.test(d.note || "") && d.release_date.slice(0, 10) > today)
          .map((d) => ({ region: r.iso_3166_1, date: d.release_date.slice(0, 10) })));
        const korea = found.find((f) => f.region === "KR");
        // 한국 날짜가 있거나, 여러 나라에 함께 공개되는 작품만 넣는다 (한 나라에서만 하는 판권 공개는 제외)
        if (!korea && new Set(found.map((f) => f.region)).size < 5) continue;
        const date = korea?.date || found.map((f) => f.date).sort()[0];
        items.push({ ...card(m), date, service, serviceName: SOON_NAMES[service], abroad: !korea });
      }
    }));
  }
  return items.sort((a, b) => a.date.localeCompare(b.date));
}

async function scheduled(ott, n) {
  if (!schedule || Date.now() - schedule.at > 3600e3) {
    const at = Date.now();
    schedule = { at, items: buildSchedule() };
    schedule.items.catch(() => { schedule = null; });
  }
  const items = (await schedule.items).filter((m) => ott === "1" || m.service === ott);
  return { page: n, more: n * 20 < items.length, movies: items.slice((n - 1) * 20, n * 20) };
}

async function list(name, n, ott) {
  const params = { page: n, region: "KR" };
  const day = (offset) => new Date(Date.now() + 9 * 3600e3 + offset * 86400e3).toISOString().slice(0, 10);
  // 현재 상영작은 OTT 구분을 하지 않는다
  const filtered = name !== "now_playing" && Object.hasOwn(OTT, ott);
  if (name === "upcoming" && filtered) return scheduled(ott, n);
  if (name === "upcoming") {
    // movie/upcoming 은 이미 개봉한 영화가 섞여서, 내일(한국 시간) 이후 개봉작만 직접 고른다
    Object.assign(params, { "release_date.gte": day(1), with_release_type: "2|3", sort_by: "popularity.desc", include_adult: "false" });
  }
  if (!filtered) return page(await tmdb(LISTS[name], params));
  // OTT 를 고르면 discover 로 같은 목록 기준을 만들고 서비스 조건을 더한다
  if (name === "top_rated") Object.assign(params, { "vote_count.gte": 300 });
  Object.assign(params, { sort_by: name === "top_rated" ? "vote_average.desc" : "popularity.desc", include_adult: "false" });
  return page(await tmdb("discover/movie", { ...params, ...ottParams(ott) }));
}

// 공식 YouTube 영상만: 한국어를 먼저, 같은 언어에서는 예고편 → 티저, 그중 최신 것
function trailer(videos = []) {
  const rank = (v) => (v.iso_639_1 === "ko" ? 0 : 2) + (v.type === "Trailer" ? 0 : 1);
  const v = videos
    .filter((v) => v.site === "YouTube" && v.official && ["Trailer", "Teaser"].includes(v.type) && ["ko", "en"].includes(v.iso_639_1) && /^[\w-]{11}$/.test(v.key))
    .sort((a, b) => rank(a) - rank(b) || (b.published_at || "").localeCompare(a.published_at || ""))[0];
  return v ? { key: v.key, name: v.name, english: v.iso_639_1 === "en", teaser: v.type === "Teaser" } : null;
}

// 한국 제공처를 구독·대여·구매로 나눈다 (TMDB Watch Providers, 원자료는 JustWatch)
function watchProviders(id, data) {
  const kr = data?.results?.KR || {};
  const of = (type) => [...(kr[type] || [])].sort((a, b) => a.display_priority - b.display_priority)
    .map((p) => ({ name: p.provider_name, logo: p.logo_path }));
  return {
    flatrate: of("flatrate"), rent: of("rent"), buy: of("buy"),
    link: kr.link || `https://www.themoviedb.org/movie/${id}/watch?locale=KR`,
  };
}

async function detail(id) {
  const m = await tmdb(`movie/${id}`, { append_to_response: "credits,videos,watch/providers", include_video_language: "ko,en" });
  // 한국어 줄거리가 없으면 영어 원문을 보여준다
  let overview = m.overview;
  let english = false;
  if (!overview) {
    overview = (await tmdb(`movie/${id}`, { language: "en-US" }).catch(() => null))?.overview || "";
    english = Boolean(overview);
  }
  return {
    ...card(m), overview, english,
    trailer: trailer(m.videos?.results),
    watch: watchProviders(m.id, m["watch/providers"]),
    original: m.original_title, tagline: m.tagline || "", runtime: m.runtime || 0,
    genres: (m.genres || []).map((g) => g.name),
    directors: (m.credits?.crew || []).filter((c) => c.job === "Director").map((c) => c.name),
    cast: (m.credits?.cast || []).slice(0, 10).map((c) => ({ name: c.name, role: c.character, photo: c.profile_path })),
  };
}

// ── 영화 뉴스: naver-news-search 스킬 지침대로 k-skill-proxy 를 호출한다 (API 키 불필요)
const NEWS_BASE = process.env.KSKILL_PROXY_BASE_URL || "https://k-skill-proxy.nomadamas.org";
// 네이버 검색 API 는 언론사 이름을 주지 않아 원문 주소로 알아낸다. 목록에 없으면 주소를 그대로 보여준다
const PRESS = {
  "yna.co.kr": "연합뉴스", "newsis.com": "뉴시스", "news1.kr": "뉴스1", "chosun.com": "조선일보", "joongang.co.kr": "중앙일보",
  "donga.com": "동아일보", "hani.co.kr": "한겨레", "khan.co.kr": "경향신문", "mk.co.kr": "매일경제", "hankyung.com": "한국경제",
  "maxmovie.com": "맥스무비", "cine21.com": "씨네21", "sportsseoul.com": "스포츠서울", "sportsworldi.com": "스포츠월드",
  "sportschosun.com": "스포츠조선", "sportsdonga.com": "스포츠동아", "starnewskorea.com": "스타뉴스", "osen.co.kr": "OSEN",
  "xportsnews.com": "엑스포츠뉴스", "tenasia.co.kr": "텐아시아", "topstarnews.net": "톱스타뉴스", "spotvnews.co.kr": "스포티비뉴스",
  "mydaily.co.kr": "마이데일리", "joynews24.com": "조이뉴스24", "heraldcorp.com": "헤럴드경제", "edaily.co.kr": "이데일리",
  "mt.co.kr": "머니투데이", "sedaily.com": "서울경제", "nocutnews.co.kr": "노컷뉴스", "kbs.co.kr": "KBS", "imbc.com": "MBC",
  "sbs.co.kr": "SBS", "jtbc.co.kr": "JTBC", "ytn.co.kr": "YTN", "segye.com": "세계일보", "kmib.co.kr": "국민일보",
  "hankookilbo.com": "한국일보", "seoul.co.kr": "서울신문", "munhwa.com": "문화일보", "isplus.com": "일간스포츠", "jemin.com": "제민일보",
};
const press = (link) => {
  const host = new URL(link).hostname.replace(/^(www|m)\./, "");
  return Object.entries(PRESS).find(([domain]) => host === domain || host.endsWith(`.${domain}`))?.[1] || host;
};
const plain = (s) => (s || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

async function news(title) {
  const url = new URL(`${NEWS_BASE.replace(/\/$/, "")}/v1/naver-news/search`);
  url.search = new URLSearchParams({ q: `영화 ${title}`, display: "50", sort: "date" });
  // 지침: 실패해도 자동으로 다시 시도하지 않는다
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) }).catch(() => null);
  if (res?.status === 429) throw new Fail(429, "뉴스 호출 한도를 넘었어요. 잠시 후 다시 열어 주세요.");
  const data = res?.ok ? await res.json().catch(() => null) : null;
  if (!Array.isArray(data?.items)) throw new Fail(502, "지금은 뉴스를 불러올 수 없어요.");
  // 제목에 영화 이름이 있고 영화 이야기인 기사만 고른다 (같은 낱말의 다른 뉴스를 거른다)
  const seen = new Set();
  const items = [];
  for (const n of data.items) {
    const link = n.original_link || n.link;
    const key = plain(n.title);
    if (!/^https?:\/\//.test(link) || seen.has(key) || !key.includes(plain(title))) continue;
    if (!/영화|개봉|감독|배우|관객|극장|예고편|박스오피스|흥행|넷플릭스|OTT/i.test(`${n.title} ${n.description}`)) continue;
    seen.add(key);
    items.push({ title: n.title, description: n.description, press: press(link), date: n.pub_date_iso, link });
    if (items.length === 3) break;
  }
  return { items };
}

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(body);
}

async function api(url) {
  const n = Math.min(Math.max(parseInt(url.searchParams.get("page"), 10) || 1, 1), 500);
  if (url.pathname === "/api/movies") {
    const name = url.searchParams.get("list");
    if (name === "recommend") {
      const seen = url.searchParams.get("seen");
      return recommend(url.searchParams.get("ott"), seen === null ? null : new Set(seen.split(",").map(Number)));
    }
    if (!Object.hasOwn(LISTS, name)) throw new Fail(400, "없는 목록이에요.");
    return list(name, n, url.searchParams.get("ott"));
  }
  if (url.pathname === "/api/search") {
    const query = (url.searchParams.get("q") || "").trim().slice(0, 100);
    if (!query) throw new Fail(400, "검색어를 입력해 주세요.");
    return page(await tmdb("search/movie", { query, page: n, include_adult: "false", region: "KR" }));
  }
  if (url.pathname === "/api/news") {
    const title = (url.searchParams.get("title") || "").trim().slice(0, 100);
    if (!plain(title)) throw new Fail(400, "영화 제목이 필요해요.");
    return news(title);
  }
  const id = url.pathname.match(/^\/api\/movie\/(\d{1,10})$/)?.[1];
  if (id) return detail(id);
  throw new Fail(404, "없는 주소입니다.");
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, `http://${HOST}`);
    // 화면 파일은 index.html 하나만 내보낸다 (.env 는 절대 제공하지 않음)
    if (url.pathname === "/banner.js") {
      return send(res, 200, fs.readFileSync(path.join(__dirname, "banner.js")), "text/javascript; charset=utf-8");
    }
    if (url.pathname === "/") {
      return send(res, 200, fs.readFileSync(path.join(__dirname, "index.html")), "text/html; charset=utf-8");
    }
    try {
      send(res, 200, JSON.stringify(await api(url)));
    } catch (e) {
      console.error(e.message);
      const known = e instanceof Fail;
      send(res, known ? e.status : 502, JSON.stringify({ error: known ? e.message : "영화 정보를 가져오지 못했어요. 잠시 후 다시 시도해 주세요." }));
    }
  })
  .listen(PORT, HOST, () => {
    console.log(`http://${HOST}:${PORT} 에서 실행 중 (종료: Ctrl+C)`);
    if (!KEY) console.log("주의: .env 의 TMDB_API_KEY 가 비어 있어요.");
  });
