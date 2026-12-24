// GitHub Pages 용 정적 사본 만들기: node static/build.mjs → dist/
// 두 서버를 잠깐 띄워 응답을 JSON 으로 저장한다. 인증키는 결과물에 들어가지 않는다.
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = `${root}dist/`;
const require = createRequire(`${root}boxoffice.js`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}data/movie`, { recursive: true });
const save = (name, value) => writeFileSync(`${out}data/${name}.json`, JSON.stringify(value));

const servers = [["server.js", { PORT: "3911" }], ["boxoffice.js", { BOXOFFICE_PORT: "3912" }]].map(([file, env]) =>
  spawn(process.execPath, [root + file], { env: { ...process.env, ...env }, stdio: "inherit" }));

async function get(port, path) {
  for (let i = 0; i < 3; i++) {
    const res = await fetch(`http://127.0.0.1:${port}${path}`).catch(() => null);
    if (res?.ok) return res.json();
    await sleep(1500 * (i + 1));
  }
  return null;
}
async function each(items, size, job) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(job));
}

try {
  await sleep(1500);
  const cards = new Map();
  const keep = (movies) => movies.forEach((m) => cards.has(m.id) || cards.set(m.id, m));
  const otts = ["0", "1", "netflix", "tving", "wavve", "watcha", "disney"];

  for (const list of ["popular", "now_playing", "upcoming", "top_rated"]) {
    for (const ott of list === "now_playing" ? ["0"] : otts) {
      for (let page = 1; page <= 3; page++) {
        const data = await get(3911, `/api/movies?list=${list}&page=${page}&ott=${ott}`);
        if (!data) {
          if (list === "popular" && ott === "0" && page === 1) throw new Error("TMDB 목록을 가져오지 못해 중단");
          break;
        }
        const more = data.more && page < 3;
        keep(data.movies);
        save(`${list}-${ott}-${page}`, { ...data, more });
        if (!more) break;
      }
    }
  }

  for (const ott of otts) {
    const variants = [];
    const seen = [];
    for (let i = 0; i < 4; i++) {
      const data = await get(3911, `/api/movies?list=recommend&ott=${ott}${i ? `&seen=${seen.join(",")}` : ""}`);
      if (!data) continue;
      keep(data.movies);
      seen.push(...data.movies.map((m) => m.id));
      variants.push(data);
    }
    save(`recommend-${ott}`, variants);
  }

  await each([...cards.keys()], 6, async (id) => {
    const data = await get(3911, `/api/movie/${id}`);
    if (data) save(`movie/${id}`, data);
  });
  save("cards", [...cards.values()]);

  // 박스오피스: 최근 14개 날짜. 예매율은 실패해도 나머지는 게시한다
  const latest = await get(3912, "/api/boxoffice");
  const dates = [];
  if (latest) {
    for (let i = 0; i < 14; i++) {
      const date = new Date(Date.parse(latest.end) - i * 86400e3).toISOString().slice(0, 10);
      const data = i ? await get(3912, `/api/boxoffice?date=${date}`) : latest;
      if (data) { save(`box-${date}`, data); dates.push(date); }
    }
  }
  const booking = await get(3912, "/api/booking");
  if (booking) save("booking", booking);
  save("meta", { time: new Date().toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }), dates });
  console.log(`영화 ${cards.size}편, 박스오피스 ${dates.length}일, 예매율 ${booking ? "포함" : "실패"}`);
} finally {
  servers.forEach((s) => s.kill());
}

// 화면 파일: 내 컴퓨터용 주소를 Pages 에서 쓰는 상대 주소로 바꾼다
function page(file, pairs) {
  let html = readFileSync(root + file, "utf8");
  for (const [from, to] of pairs) {
    if (!html.includes(from)) throw new Error(`${file}: 바꿀 곳 없음 ${from}`);
    html = html.replaceAll(from, to);
  }
  writeFileSync(out + file, html);
}
page("index.html", [
  ['<script src="/banner.js"></script>', '<script src="static.js"></script>\n<script src="banner.js"></script>'],
  ['href="/" aria-label="홈"', 'href="./" aria-label="홈"'],
  ["http://127.0.0.1:3100/", "boxoffice.html"],
]);
page("boxoffice.html", [
  ['<script src="/echarts.min.js"></script>', '<script src="static.js"></script>\n<script src="echarts.min.js"></script>'],
  ['src="/echarts-gl.min.js"', 'src="echarts-gl.min.js"'],
  ["http://127.0.0.1:3000/", "./"],
]);
copyFileSync(`${root}banner.js`, `${out}banner.js`);
copyFileSync(`${root}static/static.js`, `${out}static.js`);
for (const name of ["echarts", "echarts-gl"]) copyFileSync(require.resolve(`${name}/dist/${name}.min.js`), `${out}${name}.min.js`);
