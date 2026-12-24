// GitHub Pages 에는 서버가 없어, /api/ 요청을 미리 저장한 JSON 으로 대신 답한다
(() => {
  const real = window.fetch.bind(window);
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const read = async (name) => {
    const res = await real(`data/${name}.json`, { cache: "no-cache" });
    return res.ok ? res.json() : null;
  };
  const plain = (s) => (s || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const fail = (text) => reply({ error: text }, 404);

  async function answer(url) {
    const q = url.searchParams;
    const path = url.pathname;
    if (path === "/api/movies") {
      const list = q.get("list");
      const ott = q.get("ott") || "0";
      if (list === "recommend") {
        const variants = (await read(`recommend-${ott}`)) || [];
        if (!variants.length) return fail("추천 자료가 없어요.");
        if (!q.has("seen")) return reply(variants[0]);
        const seen = new Set(q.get("seen").split(",").map(Number));
        const fresh = (v) => v.movies.filter((m) => !seen.has(m.id)).length;
        const best = Math.max(...variants.map(fresh));
        const pool = variants.filter((v) => fresh(v) === best);
        return reply(pool[Math.floor(Math.random() * pool.length)]);
      }
      return reply((await read(`${list}-${ott}-${q.get("page") || 1}`)) || { page: 1, more: false, movies: [] });
    }
    if (path === "/api/search") {
      const word = plain(q.get("q"));
      const movies = ((await read("cards")) || []).filter((m) => word && plain(m.title).includes(word));
      return reply({ page: 1, more: false, movies: movies.slice(0, 40) });
    }
    if (path === "/api/news") {
      const title = q.get("title");
      return reply({ items: [{ title: `「${title}」 뉴스 보기`, description: "네이버 뉴스 검색으로 이동해요.", press: "네이버", date: null,
        link: `https://search.naver.com/search.naver?where=news&query=${encodeURIComponent(`영화 ${title}`)}` }] });
    }
    const id = path.match(/^\/api\/movie\/(\d+)$/)?.[1];
    if (id) {
      const movie = await read(`movie/${id}`);
      return movie ? reply(movie) : fail("이 영화의 상세 정보는 저장되어 있지 않아요.");
    }
    const meta = (await read("meta")) || { dates: [] };
    if (path === "/api/booking") {
      const data = await read("booking");
      return data ? reply(data) : fail("이번 갱신에서는 예매율을 가져오지 못했어요.");
    }
    if (path === "/api/boxoffice") {
      const date = q.get("date") || meta.dates[0];
      if (!meta.dates.includes(date)) return fail("최근 14일 안의 날짜를 선택해 주세요.");
      return reply({ ...(await read(`box-${date}`)), last: meta.dates[0], first: meta.dates.at(-1) });
    }
    return fail("없는 주소입니다.");
  }

  window.fetch = (input, init) => typeof input === "string" && input.startsWith("/api/")
    ? answer(new URL(input, location.origin)).catch(() => reply({ error: "자료를 불러오지 못했어요." }, 502))
    : real(input, init);

  addEventListener("DOMContentLoaded", async () => {
    const meta = await read("meta");
    const footer = document.querySelector("footer");
    if (meta && footer) footer.append(` 자동 갱신 사본이며 자료 기준 시각은 ${meta.time} 입니다. 검색은 저장된 영화 안에서만 됩니다.`);
  });
})();
