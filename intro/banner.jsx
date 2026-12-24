// 고정 배너를 Remotion 으로 그린다: 영화가 차례로 넘어가고, 카드에 마우스를 올리면 그 영화로 바뀐다
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Player } from '@remotion/player';
import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';

const IMG = 'https://image.tmdb.org/t/p/';
const FPS = 30;
const DURATION = 150; // 한 편을 보여주는 시간
const MOVE = 30;      // 넘어가는 시간
const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' };
const ease = Easing.bezier(0.7, 0, 0.2, 1);

const poster = (movie, size, style) => movie?.poster && (
  <img src={`${IMG}${size}${movie.poster}`} alt="" style={{ position: 'absolute', objectFit: 'cover', borderRadius: 12,
    border: '1px solid rgba(255,255,255,.45)', boxShadow: '0 18px 40px rgba(0,0,0,.6)', ...style }} />
);

const Scene = ({ movie, previous, queue, onOpen }) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const narrow = width < 640;
  const turn = previous ? interpolate(frame, [0, MOVE], [0, 1], { ...clamp, easing: ease }) : 1;

  const posterH = narrow ? height - 92 : height - 56;
  const posterW = posterH * 2 / 3;
  const front = { left: narrow ? width - posterW - 14 : width - posterW - 190, top: narrow ? 14 : 26, width: posterW, height: posterH };
  const float = Math.sin((frame / DURATION) * Math.PI * 2) * 4;
  const backdrop = (m, opacity) => <img src={`${IMG}w1280${m.backdrop}`} alt="" style={{ position: 'absolute', width: '100%', height: '100%',
    objectFit: 'cover', opacity, transform: `scale(${1.04 + (frame / DURATION) * 0.05})` }} />;

  return (
    <AbsoluteFill style={{ background: '#000', color: '#fff', overflow: 'hidden', fontFamily: '"Noto Sans KR", "Malgun Gothic", sans-serif' }}>
      {previous && turn < 1 && backdrop(previous, 1 - turn)}
      {backdrop(movie, turn)}
      <AbsoluteFill style={{ background: 'linear-gradient(to right, rgba(0,0,0,.8), rgba(0,0,0,.2) 55%, rgba(0,0,0,.55))' }} />

      {/* 다음에 나올 포스터들이 뒤에 겹쳐 있다 */}
      {!narrow && queue.map((m, i) => poster(m, 'w185', { ...front, left: front.left + 62 * (i + 1) + (1 - turn) * 62,
        transform: `scale(${0.84 - i * 0.12})`, opacity: (0.6 - i * 0.22) * turn, zIndex: 2 - i }))}
      {previous && turn < 1 && poster(previous, 'w342', { ...front, zIndex: 4, opacity: 1 - turn,
        transform: `translateX(${-turn * 90}px) rotate(${-turn * 8}deg)` })}
      {poster(movie, 'w342', { ...front, zIndex: 3, opacity: turn,
        transform: `translate(${(1 - turn) * 80}px, ${float}px) rotate(${(1 - turn) * 6}deg)` })}

      {/* 유리 카드 */}
      <div style={{ position: 'absolute', zIndex: 5, left: narrow ? 12 : 26, bottom: narrow ? 12 : 22,
        width: narrow ? width - posterW - 36 : Math.min(470, width - posterW - 280), padding: narrow ? '12px 14px' : '20px 24px',
        borderRadius: 20, background: 'rgba(255,255,255,.12)', border: '1px solid rgba(255,255,255,.32)', overflow: 'hidden',
        backdropFilter: 'blur(18px) saturate(150%)', WebkitBackdropFilter: 'blur(18px) saturate(150%)',
        boxShadow: '0 18px 44px rgba(0,0,0,.45), inset 0 1px 0 rgba(255,255,255,.25)' }}>
        <div style={{ opacity: interpolate(turn, [0.3, 1], [0, 1], clamp), transform: `translateY(${(1 - turn) * 24}px)` }}>
          <h2 style={{ margin: 0, fontSize: narrow ? 19 : Math.min(36, height * 0.105), lineHeight: 1.3, fontWeight: 900, letterSpacing: '-0.04em',
            wordBreak: 'keep-all', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>{movie.title}</h2>
          {!narrow && height >= 270 && (
            <p style={{ margin: '8px 0 0', fontSize: 14, lineHeight: 1.6, color: 'rgba(255,255,255,.85)', overflow: 'hidden',
              display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>{movie.overview}</p>
          )}
          <button type="button" onClick={() => onOpen(movie.id)} style={{ marginTop: narrow ? 10 : 14, padding: narrow ? '6px 12px' : '8px 20px',
            borderRadius: 999, border: '1px solid rgba(255,255,255,.6)', background: '#e71a0f', color: '#fff', font: 'inherit', fontSize: 13,
            fontWeight: 700, cursor: 'pointer' }}>예고편·상세 보기</button>
        </div>
      </div>
      <div style={{ position: 'absolute', zIndex: 6, left: 0, bottom: 0, height: 3, width: `${(frame / DURATION) * 100}%`, background: '#e71a0f' }} />
    </AbsoluteFill>
  );
};

const Banner = ({ register, onOpen }) => {
  const box = useRef(null);
  const player = useRef(null);
  const [state, setState] = useState({ list: [], movie: null, previous: null });
  const [size, setSize] = useState({ width: 0, height: 0 });
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [playing, setPlaying] = useState(!reduced);
  const flags = useRef({ playing: !reduced, held: false, visible: true, current: null });
  flags.current.playing = playing;
  flags.current.current = state.movie?.id ?? null;

  const go = (movie) => setState((s) => (s.movie?.id === movie.id ? s : { ...s, movie, previous: s.movie }));
  const advance = () => setState((s) => {
    if (s.list.length < 2) return s;
    const i = s.list.findIndex((m) => m.id === s.movie?.id);
    return { ...s, movie: s.list[(i + 1) % s.list.length], previous: s.movie };
  });

  useEffect(() => register({
    setList: (list) => setState((s) => ({ list, movie: list[0] || s.movie, previous: s.movie?.id === list[0]?.id ? null : s.movie })),
    show: go,
    hold: (on) => { flags.current.held = on; },
    current: () => flags.current.current,
  }), []);

  // 화면 크기를 그대로 영상 크기로 써서 글자가 줄어들지 않게 한다
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setSize({ width: Math.round(e.contentRect.width), height: Math.round(e.contentRect.height) }));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const ready = Boolean(state.movie && size.width && size.height);

  // 영화가 바뀌면 전환을 처음부터
  useEffect(() => {
    if (!ready) return;
    player.current.seekTo(flags.current.playing ? 0 : MOVE);
    if (flags.current.playing && flags.current.visible) player.current.play();
  }, [state.movie?.id, ready]);

  // 끝까지 보면 다음 영화로. 마우스를 올리고 있는 동안은 머문다
  useEffect(() => {
    if (!ready) return;
    const current = player.current;
    const ended = () => { if (!flags.current.held) advance(); };
    current.addEventListener('ended', ended);
    return () => current.removeEventListener('ended', ended);
  }, [ready]);

  useEffect(() => {
    const io = new IntersectionObserver(([e]) => {
      flags.current.visible = e.isIntersecting;
      if (!flags.current.playing) return;
      e.isIntersecting ? player.current?.play() : player.current?.pause();
    });
    io.observe(box.current);
    return () => io.disconnect();
  }, []);

  const toggle = () => { playing ? player.current.pause() : player.current.play(); setPlaying(!playing); };
  const index = state.list.findIndex((m) => m.id === state.movie?.id);
  const queue = state.list.length > 2 ? [1, 2].map((n) => state.list[(index + n) % state.list.length]) : [];

  return (
    <div ref={box} style={{ position: 'absolute', inset: 0 }}>
      {ready && (
        <Player ref={player} component={Scene} inputProps={{ movie: state.movie, previous: state.previous, queue, onOpen }}
          durationInFrames={DURATION} fps={FPS} compositionWidth={size.width} compositionHeight={size.height} initiallyMuted
          clickToPlay={false} moveToBeginningWhenEnded={false} acknowledgeRemotionLicense style={{ width: '100%', height: '100%' }} />
      )}
      {ready && (
        <button type="button" className="banner-toggle" onClick={toggle} aria-label={playing ? '배너 멈추기' : '배너 움직이기'}>
          {playing ? '❚❚' : '▶'}
        </button>
      )}
    </div>
  );
};

// 페이지 스크립트가 쓰는 창구. 배너가 준비되기 전에 온 요청은 모아 두었다가 전달한다
let api = null;
const waiting = [];
const call = (name) => (...args) => (api ? api[name](...args) : waiting.push([name, args]));
window.movieBanner = { setList: call('setList'), show: call('show'), hold: call('hold'), current: () => api?.current() ?? null };

const register = (methods) => {
  api = methods;
  for (const [name, args] of waiting.splice(0)) api[name](...args);
};
const onOpen = (id) => document.dispatchEvent(new CustomEvent('open-movie', { detail: id }));
flushSync(() => createRoot(document.getElementById('hero')).render(<Banner register={register} onOpen={onOpen} />));
