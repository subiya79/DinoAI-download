// 국내 증시 자료 만들기: 하루 한 번 돌아서, 전 종목의 마감 값을 공개 파일 두 개로 올려요. 스토어용 휴대폰 디노가 그 파일만 읽어요.
// 자료: 금융위원회_지수시세정보(15094807), 금융위원회_주식시세정보(15094808), 공공데이터포털, 공공누리 제1유형(출처표시). 기준일 다음 영업일 오후 1시 뒤에 나와요.
// 열쇠(STOCK_KEY)는 GitHub 비밀 칸에만 있고 앱과 파일에는 들어가지 않아요. 휴대폰은 전체 파일을 받아 고른 종목을 스스로 찾으니, 누가 무엇을 골랐는지 아무도 몰라요.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'; import { join } from 'node:path'; import { pathToFileURL } from 'node:url';
const BASE = 'https://apis.data.go.kr/1160100/', STOCK = 'GetStockSecuritiesInfoService_V3/getStockPriceInfo_V3', INDEX = 'GetMarketIndexInfoService_V3/getStockMarketIndex_V3', DAYS = 30, DAY = 86400000;
const flat = (t) => new Date(t + 9 * 3600000).toISOString().slice(0, 10).replaceAll('-', ''), dash = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, num = (v) => Number(String(v).replace(/,/g, ''));
const oops = (code, message) => Object.assign(new Error(message), { code });

// 그곳은 연결이 자주 끊겨서 쉬었다가 다시 물어요. 열쇠가 틀린 것은 다시 묻지 않아요. 오류 글에 열쇠가 든 주소가 섞이지 않게 해요
export async function call(path, query, { key, go = fetch, pause = 2500, tries = 6 }) {
  const url = `${BASE}${path}?serviceKey=${/%/.test(key) ? key : encodeURIComponent(key)}&resultType=json&${new URLSearchParams(query)}`; let why = '';
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((ok) => setTimeout(ok, pause * i)); let r, t; try { r = await go(url, { signal: AbortSignal.timeout(90000) }); t = await r.text(); } catch { why = '연결이 끊겼어요'; continue; }
    if (/SERVICE_KEY|DEADLINE_HAS_EXPIRED|SERVICE_ACCESS_DENIED/.test(t)) throw oops('key', `열쇠를 받아 주지 않았어요: ${t.match(/[A-Z_]{12,}/)?.[0]}`); if (/LIMITED_NUMBER/.test(t)) throw oops('limit', '오늘 물을 수 있는 횟수를 다 썼어요');
    try { const j = JSON.parse(t), x = j.response || j, code = x.header?.resultCode; if (!/^0+$/.test(code ?? '')) { why = `답 ${code}`; continue; } const it = x.body?.items?.item ?? []; return { total: num(x.body?.totalCount) || 0, list: Array.isArray(it) ? it : [it] }; } catch { why = `알 수 없는 답 (번호 ${r.status})`; }
  } throw oops('net', why);
}
export async function all(path, query, o) { const L = []; for (let p = 1; p < 60; p++) { const { total, list } = await call(path, { ...query, numOfRows: 5000, pageNo: p }, o); L.push(...list); if (!list.length || L.length >= total) break; } return L; }

// 받은 줄을 앞서 만든 자료에 이어 붙여요. 이미 있는 날은 넘겨요
export function build(old, stocks, index) {
  const last = old?.day.replaceAll('-', '') || '', by = new Map((old?.list || []).map(([code, name, close, diff, pct, line]) => [code, { name, close, diff, pct, line: [...line], at: last }]));
  for (const x of [...stocks].sort((a, b) => (a.basDt < b.basDt ? -1 : 1))) {
    const code = String(x.srtnCd).replace(/^A(?=.{6}$)/, ''), close = num(x.clpr); if (!(close > 0) || !x.itmsNm || x.basDt <= last || (by.get(code)?.at || '') >= x.basDt) continue;
    by.set(code, { name: String(x.itmsNm).trim(), close, diff: num(x.vs) || 0, pct: num(x.fltRt) || 0, line: [...(by.get(code)?.line || []), close].slice(-DAYS), at: x.basDt });
  }
  const top = [...by.values()].reduce((m, s) => (s.at > m ? s.at : m), ''), pick = (id, name) => { const x = index.filter((i) => String(i.idxNm).trim() === name && i.basDt <= top && num(i.clpr) > 0).sort((a, b) => (a.basDt < b.basDt ? 1 : -1))[0]; return x ? { id, name, date: dash(x.basDt), close: num(x.clpr), diff: num(x.vs) || 0, pct: num(x.fltRt) || 0 } : old?.index.find((i) => i.id === id); };
  const L = [pick('kospi', '코스피'), pick('kosdaq', '코스닥')]; if (!top || L.some((x) => !x)) throw oops('empty', '지수나 종목이 비어 있어요');
  const list = [...by].filter(([, s]) => s.at === top).map(([code, s]) => [code, s.name, s.close, s.diff, s.pct, s.line]); // 마지막 날에 없는 종목(상장 폐지)은 빼요
  return { v: 1, day: dash(top), from: '금융위원회, 공공데이터포털', index: L, list };
}
// dir: 파일이 있는 폴더. 새 날이 나왔을 때만 파일을 바꾸고 'made'를 돌려줘요
export async function run({ key, dir, now = Date.now(), least = 2000, log = console.log, ...o }) {
  if (!key) { const alive = await call(INDEX, { numOfRows: 1, pageNo: 1 }, { key: 'none', tries: 4, ...o }).then(() => true, (e) => e.code === 'key'); log(`::notice::비밀 칸 STOCK_KEY가 아직 비어 있어서 만들지 않았어요. 공공데이터포털에는 ${alive ? '닿아요' : '닿지 못했어요'}.`); return 'nokey'; }
  let old = null; const file = join(dir, 'stocks.json'); try { if (existsSync(file)) { const j = JSON.parse(readFileSync(file, 'utf8')); if (j.v === 1 && j.list.length) old = j; } } catch { /* 깨졌으면 처음부터 */ }
  if (old && old.day >= before(now)) { log(`${old.day} 자료가 이미 있어요.`); return 'have'; }
  try {
    const begin = old ? flat(Date.parse(old.day + 'T00:00+09:00') + DAY) : flat(now - 45 * DAY), q = { beginBasDt: begin }, index = [...(await all(INDEX, { ...q, idxNm: '코스피' }, { key, ...o })), ...(await all(INDEX, { ...q, idxNm: '코스닥' }, { key, ...o }))];
    if (!index.length) { log(`새로 나온 날이 없어요. 지금 자료: ${old?.day || '없음'}`); return stale(old, now); }
    const stocks = await all(STOCK, q, { key, ...o }); if (!stocks.length) { log('지수만 나왔어요. 다음 차례에 다시 해요.'); return stale(old, now); }
    const d = build(old, stocks, index); if (d.list.length < least || (old && d.list.length < old.list.length * 0.8)) throw oops('few', `종목이 ${d.list.length}개뿐이라 올리지 않아요`); if (d.day === old?.day) return stale(old, now);
    mkdirSync(dir, { recursive: true }); writeFileSync(file, JSON.stringify(d)); const { list, ...small } = d; writeFileSync(join(dir, 'market.json'), JSON.stringify(small)); log(`${d.day} 마감, 종목 ${list.length}개를 만들었어요.`); return 'made';
  } catch (e) { if (!e.code || e.code === 'key' || stale(old, now) === 'stale') throw e; log(`::warning::${e.message}. 다음 차례에 다시 해요.`); return 'later'; } // 며칠 밀렸을 때만 실패로 알려요
}
// 오늘 나올 수 있는 가장 새 날: 바로 앞의 평일. 이미 있으면 묻지도 않아요 (공휴일이면 물어보고 끝나요)
const before = (now) => { let t = now + 9 * 3600000 - DAY; while ([0, 6].includes(new Date(t).getUTCDay())) t -= DAY; return new Date(t).toISOString().slice(0, 10); };
const stale = (old, now) => (old && now - Date.parse(old.day + 'T00:00+09:00') > 12 * DAY ? 'stale' : 'have'); // 설과 추석 연휴는 넘겨요

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  run({ key: (process.env.STOCK_KEY || '').trim(), dir: process.argv[2] || 'data' }).then((r) => { if (r === 'stale') throw new Error('열흘 넘게 새 자료가 나오지 않았어요.'); }).catch((e) => { console.log(`::error::${e.message}`); process.exitCode = 1; });
}
