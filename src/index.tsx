import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { raw as rawHtml } from 'hono/html'
import { CLINIC, isByAppointment } from './data/clinic'
import { ASSET_VERSION } from './lib/asset-version'
import { TREATMENTS, getTreatment } from './data/treatments'
import { DOCTORS } from './data/doctors'
import { columnDoctor, isAgencyColumn, CLINIC_GENERAL_INFO_NOTE } from './lib/authorship'
import { TERMS, DETAILED_TERMS, TERM_REDIRECTS, INDEXABLE_TERMS, THIN_TERMS, getTerm, isThinTerm } from './data/encyclopedia'
import { getAreaCombinations, getAreaHubs, getArea, AREAS } from './data/areas'
import { searchRegions } from './data/regions'
import {
  signSession, verifySession, hashPassword,
  parseCookies, cookieString, clearCookie, type SessionPayload,
} from './lib/auth'

// Pages
import { HomePage } from './routes/home'
import { HomeRenewPage } from './routes/home-renew'
import { TreatmentsListPage, TreatmentDetailPage } from './routes/treatments'
import { DoctorsListPage, DoctorDetailPage } from './routes/doctors'
import { MissionPage, DirectionsPage, FaqPage, PricingPage, NoticePage, ReservationPage } from './routes/pages'
import { loadFees, saveFees, toPublic } from './lib/fees'
import { TX_REVIEWED, CONTENT_DATES, latestDate, toYmd } from './lib/content-dates'
import { CasesPage, CaseDetailPage, ColumnListPage, ColumnDetailPage, EncyclopediaListPage, EncyclopediaDetailPage } from './routes/content'
import { paginate, pageHref, isThinCase, relatedColumns, ogKeyFor } from './lib/column-seo'
import { AreaPage, AreaHubPage } from './routes/area'
import { MyeongjiHubPage, MYEONGJI_HUB_UPDATED, MYEONGJI_HUB_PATH } from './routes/myeongji-hub'
import { MyeongjiExtraPage, isMyeongjiExtra } from './routes/myeongji-extra'
import { MYEONGJI_CARDS, MYEONGJI_CARDS_UPDATED, MYEONGJI_EXTRA_KEYS } from './data/myeongji-cards'
import { fetchDashboardStats, renderStatsPage, STATS_KEY, MASTER_KEY } from './routes/stats'
import { LoginPage, RegisterPage, MyPage, AdminLoginPage, AdminDashboard, AdminNoticesPage, AdminColumnsPage, AdminCasesPage, AdminMembersPage, AdminReservationsPage, AdminSettingsPage, AdminAnalyticsPage, AdminFeesPage } from './routes/auth'
import {
  listNotices, createNotice, updateNotice, deleteNotice, getActivePopupNotices, isPopupActive, kstToday,
  listColumns, getColumn, createColumn, updateColumn, deleteColumn,
  listPublicColumns, getColumnRedirect, getColumnByPublicSlug,
  listCases, createCase, updateCase, deleteCase,
  getSettings, getSettingsDiagnostic, saveSettings,
  listReservations, updateReservation, deleteReservation, buildResStats, reservationsToCsv,
  BOARDS, SEED_COLUMNS,
} from './lib/content-store'
import type { BoardKind } from './lib/content-store'
import { isThinBoardPost, NOINDEX_FOLLOW } from './lib/thin-content'
import { publicColumn } from './lib/column-clean'
import { setActiveSettings } from './lib/runtime-settings'
import { listMediumPosts } from './lib/medium'
import { notifyGoogleIndex, notifyGoogleIndexMany, isGoogleIndexingConfigured } from './lib/google-indexing'
import { isGoogleCrawler, isGoogleHiddenPath, GOOGLE_HIDE_HEADER } from './lib/google-hide'
import { reviewPage } from './routes/review'
import { installGoogleSitemap } from './lib/google-sitemap'

// 절대 URL 헬퍼 (자동 색인용)
const SITE_ORIGIN = `https://${CLINIC.domain}`
const absUrl = (path: string) => `${SITE_ORIGIN}${path.startsWith('/') ? path : '/' + path}`

type Bindings = {
  KV?: KVNamespace
  R2?: R2Bucket
  ADMIN_PASSWORD?: string
  ADMIN_SESSION_SECRET?: string
  SESSION_SECRET?: string
  RESEND_API_KEY?: string
  NOTIFICATION_EMAIL?: string
  // 분석·검색엔진 인증 (배포 시 환경변수로 고정 가능 — KV/clinic 시드보다 우선)
  GA4_ID?: string
  GTM_ID?: string
  NAVER_VERIFY?: string
  GOOGLE_VERIFY?: string
  BING_VERIFY?: string
  GOOGLE_SA_JSON?: string  // 구글 Indexing API 서비스 계정 JSON (자동 색인용)
}

const app = new Hono<{ Bindings: Bindings }>()

// 구글용 사이트맵 정리 (2026-12-09) — 구글 크롤러에는 가린 주소를 뺀 사이트맵, /sitemap-cleanup.xml 은 서치 콘솔 제출용. 설명은 lib/google-sitemap.ts
installGoogleSitemap(app, { isCrawler: isGoogleCrawler, isHidden: isGoogleHiddenPath, hiddenSince: '2026-11-10' })

// 구글 전용 검색 제외 (맨 바깥 미들웨어) — 구글 크롤러 + 대상 경로 + 200 HTML 응답에만
// `X-Robots-Tag: googlebot: noindex` 를 붙인다. 그 밖의 요청은 아무것도 바꾸지 않는다.
// 대상 경로·배경·되돌리는 방법: src/lib/google-hide.ts
app.use('*', async (c, next) => {
  await next()
  if (!isGoogleCrawler(c.req.header('User-Agent'))) return
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return
  if (c.res.status !== 200) return
  if (!isGoogleHiddenPath(c.req.path)) return
  if (!(c.res.headers.get('Content-Type') || '').toLowerCase().includes('text/html')) return
  c.header('X-Robots-Tag', GOOGLE_HIDE_HEADER)
})

// 정규 URL 강제 (GSC 중복 URL 방지)
//  - www.<host> → https://<host> 301 (같은 경로·쿼리 유지). *.pages.dev 프리뷰는 www. 로 시작하지 않아 영향 없음.
//  - 트레일링 슬래시 제거 301 (루트 '/' 제외). GET/HEAD 만 대상.
app.use('*', async (c, next) => {
  const url = new URL(c.req.url)
  let changed = false
  // *.pages.dev 프로덕션 별칭 → 본 도메인 301 (해시 프리뷰 xxxx.thegooddental.pages.dev 는 그대로 둠)
  if (url.hostname === 'thegooddental.pages.dev') {
    url.hostname = CLINIC.domain
    url.protocol = 'https:'
    url.port = ''
    changed = true
  } else if (url.hostname.startsWith('www.')) {
    url.hostname = url.hostname.slice(4)
    url.protocol = 'https:'
    url.port = ''
    changed = true
  }
  if ((c.req.method === 'GET' || c.req.method === 'HEAD') && url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.replace(/\/+$/, '')
    changed = true
  }
  if (changed) return c.redirect(url.toString(), 301)
  await next()
})

// 동적 HTML 응답에도 기본 헤더 적용 (_headers는 정적 자산에만 적용됨).
app.use('*', async (c, next) => {
  await next()
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('X-Frame-Options', 'SAMEORIGIN')
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin')
  if (new URL(c.req.url).protocol === 'https:') {
    c.header('Strict-Transport-Security', 'max-age=31536000')
  }
})
app.use('/api/*', cors())

// 모든 HTML 요청 전에 분석 설정을 prefetch → 런타임 홀더에 주입 (Layout이 동기 read)
// API/정적 라우트는 건너뛰어 KV 읽기 오버헤드 최소화
app.use('*', async (c, next) => {
  const p = c.req.path
  if (!p.startsWith('/api/') && !p.startsWith('/static/')) {
    try {
      const s = await getSettings(c.env, CLINIC.analytics)
      setActiveSettings(s)
    } catch {
      setActiveSettings(null)
    }
  }
  await next()
})

const SECRET = (c: any) => c.env?.SESSION_SECRET || 'dev-session-secret-change-me'
const ADMIN_SECRET = (c: any) => c.env?.ADMIN_SESSION_SECRET || 'dev-admin-secret-change-me'
const ADMIN_PW = (c: any) => c.env?.ADMIN_PASSWORD || 'admin1234'

async function getSession(c: any, role: 'member' | 'admin'): Promise<SessionPayload | null> {
  const cookies = parseCookies(c.req.header('Cookie'))
  const token = role === 'admin' ? cookies['admin_session'] : cookies['session']
  if (!token) return null
  const secret = role === 'admin' ? ADMIN_SECRET(c) : SECRET(c)
  const s = await verifySession(token, secret)
  return s && s.role === role ? s : null
}

// ============================================================
// PAGE ROUTES
// ============================================================
// 홈 리뉴얼 스위치 (2026-11-23). false 로 바꾸고 다시 배포하면 예전 홈(routes/home.tsx)으로 돌아간다.
// 되돌리기 지점: git tag pre-home-renewal-1123 · Cloudflare Pages 배포 39b37174
const HOME_RENEWAL = true
app.get('/', async (c) => {
  const popups = await getActivePopupNotices(c.env)
  return c.html(HOME_RENEWAL ? <HomeRenewPage popups={popups} /> : <HomePage popups={popups} />)
})
app.get('/mission', (c) => c.html(<MissionPage />))
app.get('/treatments', (c) => c.html(<TreatmentsListPage />))
app.get('/treatments/:slug', async (c) => {
  const slug = c.req.param('slug')
  // 없는 진료 slug → 404 (예전엔 '진료를 찾을 수 없습니다' 화면이 200 으로 열리던 soft 404)
  if (!getTreatment(slug)) return c.notFound()
  // 진료 상세 ↔ 칼럼·사례 내부 링크: 이 진료의 최신 칼럼 5편 + 비포애프터 4건
  const [cols, cases] = await Promise.all([
    listPublicColumns(c.env, 'column').catch(() => [] as any[]),
    listCases(c.env).catch(() => [] as any[]),
  ])
  return c.html(<TreatmentDetailPage slug={slug}
    columns={cols.filter((x: any) => x.related === slug).slice(0, 5)}
    cases={sortCases(cases).filter((x: any) => x.category === slug).slice(0, 4)} />)
})
app.get('/doctors', (c) => c.html(<DoctorsListPage />))
app.get('/doctors/:slug', (c) => c.html(<DoctorDetailPage slug={c.req.param('slug')} />))
app.get('/directions', (c) => c.html(<DirectionsPage />))
app.get('/faq', (c) => c.html(<FaqPage />))
app.get('/pricing', async (c) => c.html(<PricingPage doc={toPublic(await loadFees(c.env))} />))
app.get('/notice', async (c) => c.html(<NoticePage notices={await listNotices(c.env)} />))
app.get('/reservation', (c) => c.html(<ReservationPage />))
// 리뷰 안내(QR 전용, 검색 제외) — 로그인·저장·측정 없음
app.get('/review', (c) => c.html(reviewPage(c.req.query('lang')), 200, { 'X-Robots-Tag': 'noindex, nofollow' }))
// 게시판 목록: 서버 페이지네이션 ?page=N (a 태그 링크, ?page=1·범위 밖은 목록으로 301) — PFWE 칼럼 표준 A5
const BOARD_PER_PAGE = 12
async function renderBoardList(c: any, board: BoardKind) {
  const all = await listPublicColumns(c.env, board)
  const raw = c.req.query('page')
  const pg = paginate(all.length, raw, BOARD_PER_PAGE)
  if (raw === '1' || !pg.valid) return c.redirect(BOARDS[board].path, 301)
  const mediumPosts = board === 'column' && pg.page === 1 ? await listMediumPosts(c.env) : []
  return c.html(<ColumnListPage columns={all.slice(pg.offset, pg.offset + pg.size)} mediumPosts={mediumPosts} board={board} page={pg.page} pages={pg.pages} total={all.length} offset={pg.offset} />)
}
app.get('/column', (c) => renderBoardList(c, 'column'))

// 게시판 상세 공통: 중복본 301 → 없는 글은 진짜 404(noindex) → 얇은 후기·이야기 글은 noindex, follow
async function renderBoardDetail(c: any, board: BoardKind) {
  const slug = c.req.param('slug')
  const path = BOARDS[board].path
  const canonical = await getColumnRedirect(c.env, slug)
  if (canonical) return c.redirect(encodeURI(`${path}/${canonical}`), 301)
  // KV에 없으면 페이지와 같은 방식으로 시드 글로 폴백 (기존 동작 유지)
  const rawColumn = (await getColumnByPublicSlug(c.env, slug)) ?? SEED_COLUMNS.find((x) => x.slug === slug) ?? null
  // 공개 표시용 정리 — 본문에 붙은 작업 메모·제목 라벨을 가린다 (lib/column-clean.ts, 데이터는 그대로)
  const column = rawColumn ? publicColumn(rawColumn) : null
  if (!column || !rawColumn) {
    // 예전엔 200 + "글을 찾을 수 없습니다"(soft 404) → 404 상태 + noindex
    return c.html(<ColumnDetailPage slug={slug} column={null} board={board} />, 404, { 'X-Robots-Tag': 'noindex' })
  }
  // 조회수 키는 데이터의 slug 기준 — 주소를 코드 매핑으로 바꾼 글도 기존 조회수를 이어 쓴다
  const views = await bumpView(c.env, `column:${rawColumn.slug}`)
  const thin = isThinBoardPost(column)
  // 원장 칼럼: 같은 진료 최신 칼럼 3편 + 같은 진료 비포애프터 3건 (내부 링크)
  let related: any[] = [], relatedCases: any[] = []
  if (board === 'column') {
    const [cols, cases] = await Promise.all([listPublicColumns(c.env, 'column'), listCases(c.env)])
    related = relatedColumns(cols, column, 3)
    relatedCases = column.related ? sortCases(cases).filter((x) => x.category === column.related).slice(0, 3) : []
  }
  return c.html(
    <ColumnDetailPage slug={slug} column={column} views={views} board={board} noindex={thin} related={related} relatedCases={relatedCases} />,
    200,
    thin ? { 'X-Robots-Tag': NOINDEX_FOLLOW } : {},
  )
}

app.get('/column/:slug', (c) => renderBoardDetail(c, 'column'))

// ===== 치료 후기 게시판 =====
app.get('/reviews-board', (c) => renderBoardList(c, 'reviews'))
app.get('/reviews-board/:slug', (c) => renderBoardDetail(c, 'reviews'))

// ===== 치과 이야기 게시판 =====
app.get('/story-board', (c) => renderBoardList(c, 'story'))
app.get('/story-board/:slug', (c) => renderBoardDetail(c, 'story'))
app.get('/encyclopedia', (c) => c.html(<EncyclopediaListPage category={c.req.query('cat')} />))
app.get('/encyclopedia/:slug', (c) => {
  const slug = c.req.param('slug')
  const primary = TERM_REDIRECTS[slug]
  if (primary) return c.redirect(`/encyclopedia/${primary}`, 301)
  // 본문 없는 thin 용어: 페이지는 정상 제공하되 noindex,follow 헤더 (meta는 Layout에서 함께 출력)
  const term = getTerm(slug)
  // 없는 용어: 예전엔 200 + "용어를 찾을 수 없습니다"(soft 404) → 404 상태 + noindex
  if (!term) return c.html(<EncyclopediaDetailPage slug={slug} />, 404, { 'X-Robots-Tag': 'noindex' })
  if (isThinTerm(term)) return c.html(<EncyclopediaDetailPage slug={slug} />, 200, { 'X-Robots-Tag': 'noindex, follow' })
  return c.html(<EncyclopediaDetailPage slug={slug} />)
})

// 비포/애프터: 최신 수정순 (KV 저장 순서 대신 실제 날짜)
const sortCases = (xs: any[]) => [...xs].sort((a, b) => String(b.modified || '').localeCompare(String(a.modified || '')))
const CASES_PER_PAGE = 12
app.get('/cases', async (c) => {
  const session = await getSession(c, 'member')
  const all = sortCases(await listCases(c.env))
  const counts = new Map<string, number>()
  all.forEach((x) => counts.set(x.category, (counts.get(x.category) || 0) + 1))
  const categories = TREATMENTS.filter((t) => counts.has(t.slug)).map((t) => ({ slug: t.slug, name: t.shortName, n: counts.get(t.slug) || 0 }))
  const rawCat = c.req.query('category') || ''
  const category = categories.some((x) => x.slug === rawCat) ? rawCat : ''
  if (rawCat && !category) return c.redirect('/cases', 301)
  const list = category ? all.filter((x) => x.category === category) : all
  const base = category ? `/cases?category=${category}` : '/cases'
  const raw = c.req.query('page')
  const pg = paginate(list.length, raw, CASES_PER_PAGE)
  if (raw === '1' || !pg.valid) return c.redirect(base, 301)
  return c.html(<CasesPage loggedIn={!!session} cases={list.slice(pg.offset, pg.offset + pg.size)} category={category} page={pg.page} pages={pg.pages} total={list.length} offset={pg.offset} categories={categories} />)
})
// 사례별 개별 URL — 텍스트 공개, 진료 후 사진은 로그인 게이트 유지. 설명 300자 미만은 noindex,follow(+사이트맵 제외)
app.get('/cases/:id', async (c) => {
  const id = c.req.param('id')
  const all = sortCases(await listCases(c.env))
  const cs = all.find((x) => x.id === id)
  if (!cs) return c.html(<CasesPage cases={[]} />, 404, { 'X-Robots-Tag': 'noindex' })
  const session = await getSession(c, 'member')
  const thin = isThinCase(cs)
  const cols = await listPublicColumns(c.env, 'column')
  const relCols = cols.filter((x) => x.related === cs.category).slice(0, 3)
  const same = all.filter((x) => x.category === cs.category && x.id !== cs.id).slice(0, 3)
  return c.html(
    <CaseDetailPage cs={cs} loggedIn={!!session} noindex={thin} relatedColumns={relCols} sameCases={same} />,
    200,
    thin ? { 'X-Robots-Tag': NOINDEX_FOLLOW } : {},
  )
})

// 지역 SEO: /area/:areaSlug-:treatmentSlug
app.get('/area/:combo', (c) => {
  const combo = c.req.param('combo')
  // 마지막 하이픈 기준으로 분리하되, treatment slug가 하이픈 포함(clear-aligner) 가능
  const treatmentSlugs = TREATMENTS.map((t) => t.slug)
  let matched: { area: string; treatment: string } | null = null
  for (const ts of treatmentSlugs) {
    if (combo.endsWith(`-${ts}`)) {
      matched = { area: combo.slice(0, combo.length - ts.length - 1), treatment: ts }
      break
    }
  }
  if (!matched) return c.notFound()
  // 명지 신설 하위 페이지(충치치료·잇몸치료) — 고유 본문 (src/routes/myeongji-extra.tsx)
  if (matched.area === 'myeongji' && isMyeongjiExtra(matched.treatment)) return c.html(<MyeongjiExtraPage txKey={matched.treatment} />)
  return c.html(<AreaPage areaSlug={matched.area} treatmentSlug={matched.treatment} />)
})

// 지역 허브(랜딩) 페이지 — 한 지역의 모든 진료를 묶는 권위 페이지
app.get('/clinic/:area', (c) => {
  const area = c.req.param('area')
  if (!getArea(area)) return c.notFound()
  // "부산 명지 치과" 대표 키워드 허브 — 명지오션시티 본원 고유 본문 (src/routes/myeongji-hub.tsx)
  if (area === 'myeongji') return c.html(<MyeongjiHubPage />)
  return c.html(<AreaHubPage areaSlug={area} />)
})

// Auth pages
app.get('/auth/login', (c) => c.html(<LoginPage />))
app.get('/auth/register', (c) => c.html(<RegisterPage />))
app.get('/auth/mypage', async (c) => {
  const s = await getSession(c, 'member')
  if (!s) return c.html(<MyPage user={undefined} />)
  let phone = '', marketing = false, name = s.name || '회원'
  if (c.env.KV && s.email) {
    const raw = await c.env.KV.get(`user:${s.email}`)
    if (raw) {
      try {
        const u = JSON.parse(raw)
        phone = u.phone || ''
        marketing = !!u.marketing
        name = u.name || name
      } catch {}
    }
  }
  return c.html(<MyPage user={{ name, email: s.email || '', phone, marketing }} />)
})

// Admin pages
app.get('/admin', async (c) => {
  const s = await getSession(c, 'admin')
  if (s) return c.redirect('/admin/dashboard')
  return c.html(<AdminLoginPage />)
})
app.get('/admin/dashboard', async (c) => {
  const s = await getSession(c, 'admin')
  if (!s) return c.redirect('/admin')
  let members = 0, reservations = 0
  if (c.env.KV) {
    const m = await c.env.KV.list({ prefix: 'user:' })
    members = m.keys.length
    const r = await c.env.KV.list({ prefix: 'reservation:' })
    reservations = r.keys.length
  }
  const [notices, columns, cases, diag] = await Promise.all([listNotices(c.env), listColumns(c.env), listCases(c.env), getSettingsDiagnostic(c.env, CLINIC.analytics)])
  // 활성 팝업 전체 (홈과 같은 정렬: 고정 → 최신). 홈에는 앞에서부터 POPUP_MAX개만 표시
  const todayKst = kstToday()
  const popups = notices.filter((n) => isPopupActive(n, todayKst))
  return c.html(<AdminDashboard stats={{ members, reservations, notices: notices.length, columns: columns.length, cases: cases.length }} popups={popups} diag={diag} />)
})

// Admin settings (추적·분석)
app.get('/admin/settings', async (c) => {
  const s = await getSession(c, 'admin')
  if (!s) return c.redirect('/admin')
  const diag = await getSettingsDiagnostic(c.env, CLINIC.analytics)
  return c.html(<AdminSettingsPage diag={diag} ok={c.req.query('ok')} googleIndexOn={isGoogleIndexingConfigured(c.env)} />)
})

// Admin content management UI
app.get('/admin/notices', async (c) => {
  const s = await getSession(c, 'admin')
  if (!s) return c.redirect('/admin')
  return c.html(<AdminNoticesPage notices={await listNotices(c.env)} ok={c.req.query('ok')} />)
})
app.get('/admin/fees', async (c) => {
  const s = await getSession(c, 'admin')
  if (!s) return c.redirect('/admin')
  return c.html(<AdminFeesPage doc={await loadFees(c.env)} />)
})
app.post('/api/admin/fees', async (c) => {
  const s = await getSession(c, 'admin')
  if (!s) return c.json({ ok: false, error: 'unauthorized' }, 401)
  let body: any
  try { body = await c.req.json() } catch { return c.json({ ok: false, error: 'bad json' }, 400) }
  const r = await saveFees(c.env, body)
  return c.json(r, r.ok ? 200 : 400)
})
app.get('/admin/columns', async (c) => {
  const s = await getSession(c, 'admin')
  if (!s) return c.redirect('/admin')
  const columns = await listColumns(c.env)
  const views = await getViews(c.env, columns.map((x) => `column:${x.slug}`))
  return c.html(<AdminColumnsPage columns={columns} ok={c.req.query('ok')} views={views} />)
})
app.get('/admin/cases', async (c) => {
  const s = await getSession(c, 'admin')
  if (!s) return c.redirect('/admin')
  return c.html(<AdminCasesPage cases={await listCases(c.env)} ok={c.req.query('ok')} />)
})
// 관리자 회원 목록
app.get('/admin/members', async (c) => {
  const s = await getSession(c, 'admin')
  if (!s) return c.redirect('/admin')
  const members: any[] = []
  if (c.env.KV) {
    const list = await c.env.KV.list({ prefix: 'user:' })
    for (const k of list.keys) {
      const raw = await c.env.KV.get(k.name)
      if (raw) {
        try {
          const u = JSON.parse(raw)
          members.push({ name: u.name || '-', email: u.email || k.name.slice(5), phone: u.phone || '-', marketing: !!u.marketing, createdAt: u.createdAt || 0 })
        } catch {}
      }
    }
    members.sort((a, b) => b.createdAt - a.createdAt)
  }
  return c.html(<AdminMembersPage members={members} />)
})
// 관리자 예약 목록
app.get('/admin/reservations', async (c) => {
  const s = await getSession(c, 'admin')
  if (!s) return c.redirect('/admin')
  const items = await listReservations(c.env)
  const stats = buildResStats(items)
  return c.html(<AdminReservationsPage items={items} stats={stats} />)
})

app.get('/admin/analytics', async (c) => {
  const s = await getSession(c, 'admin')
  if (!s) return c.redirect('/admin')
  const items = await listReservations(c.env)
  const stats = buildResStats(items)
  return c.html(<AdminAnalyticsPage stats={stats} />)
})

// 검색·방문 통계 (중앙 대시보드 API 프록시 — 세션 또는 ?key 접근, 불일치 시 404)
app.get('/admin/stats', async (c) => {
  const s = await getSession(c, 'admin')
  const authed = !!s || c.req.query('key') === STATS_KEY || c.req.query('key') === MASTER_KEY
  if (!authed) return c.notFound()
  const data = await fetchDashboardStats()
  return c.html(renderStatsPage(data))
})

// Legal pages
app.get('/privacy', (c) => c.html(legalPage('개인정보처리방침', PRIVACY_TEXT, '/privacy', `${CLINIC.name} 홈페이지에서 수집하는 개인정보 항목과 이용 목적, 보유 기간, 마케팅 정보 수신 동의에 관한 처리방침입니다.`)))
app.get('/terms', (c) => c.html(legalPage('이용약관', TERMS_TEXT, '/terms', `${CLINIC.name} 홈페이지의 서비스 제공 범위와 의료 정보 안내 원칙 등 이용 조건과 절차를 정한 약관입니다.`)))

// ============================================================
// API ROUTES
// ============================================================
app.post('/api/auth/register', async (c) => {
  try {
    const { name, email, phone, password, marketing } = await c.req.json()
    if (!name || !email || !phone || !password) return c.json({ ok: false, error: '필수 항목을 입력해 주세요.' })
    if (!c.env.KV) return c.json({ ok: false, error: '저장소가 설정되지 않았습니다. (개발 환경)' })
    const exists = await c.env.KV.get(`user:${email}`)
    if (exists) return c.json({ ok: false, error: '이미 가입된 이메일입니다.' })
    const pwHash = await hashPassword(password, email)
    await c.env.KV.put(`user:${email}`, JSON.stringify({ name, email, phone, pwHash, marketing: !!marketing, createdAt: Date.now() }))
    return c.json({ ok: true })
  } catch {
    return c.json({ ok: false, error: '가입 중 오류가 발생했습니다.' })
  }
})

app.post('/api/auth/login', async (c) => {
  try {
    const { email, password } = await c.req.json()
    if (!c.env.KV) return c.json({ ok: false, error: '저장소가 설정되지 않았습니다. (개발 환경)' })
    const raw = await c.env.KV.get(`user:${email}`)
    if (!raw) return c.json({ ok: false, error: '가입되지 않은 이메일입니다.' })
    const user = JSON.parse(raw)
    const pwHash = await hashPassword(password, email)
    if (pwHash !== user.pwHash) return c.json({ ok: false, error: '비밀번호가 일치하지 않습니다.' })
    const token = await signSession({ sub: email, role: 'member', name: user.name, email, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30 }, SECRET(c))
    c.header('Set-Cookie', cookieString('session', token, 60 * 60 * 24 * 30))
    return c.json({ ok: true })
  } catch {
    return c.json({ ok: false, error: '로그인 중 오류가 발생했습니다.' })
  }
})

app.get('/api/auth/logout', (c) => {
  c.header('Set-Cookie', clearCookie('session'))
  return c.redirect('/')
})

// 회원정보 수정 (이름·전화번호·마케팅 동의·비밀번호)
app.post('/api/auth/update', async (c) => {
  try {
    const s = await getSession(c, 'member')
    if (!s || !s.email) return c.json({ ok: false, error: '로그인이 필요합니다.' })
    if (!c.env.KV) return c.json({ ok: false, error: '저장소가 설정되지 않았습니다. (개발 환경)' })
    const { name, phone, marketing, newPassword, currentPassword } = await c.req.json()
    const raw = await c.env.KV.get(`user:${s.email}`)
    if (!raw) return c.json({ ok: false, error: '회원 정보를 찾을 수 없습니다.' })
    const user = JSON.parse(raw)
    // 본인 확인 — 현재 비밀번호 필수
    const curHash = await hashPassword(currentPassword || '', s.email)
    if (curHash !== user.pwHash) return c.json({ ok: false, error: '현재 비밀번호가 일치하지 않습니다.' })
    // 필드 갱신
    if (name && name.trim()) user.name = name.trim()
    user.phone = (phone || '').trim()
    user.marketing = !!marketing
    if (newPassword && newPassword.length >= 6) {
      user.pwHash = await hashPassword(newPassword, s.email)
    } else if (newPassword && newPassword.length > 0) {
      return c.json({ ok: false, error: '새 비밀번호는 6자 이상이어야 합니다.' })
    }
    user.updatedAt = Date.now()
    await c.env.KV.put(`user:${s.email}`, JSON.stringify(user))
    // 이름이 바뀌었으면 세션 쿠키도 갱신
    const token = await signSession({ sub: s.email, role: 'member', name: user.name, email: s.email, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30 }, SECRET(c))
    c.header('Set-Cookie', cookieString('session', token, 60 * 60 * 24 * 30))
    return c.json({ ok: true })
  } catch {
    return c.json({ ok: false, error: '수정 중 오류가 발생했습니다.' })
  }
})

// 회원 탈퇴 (KV 레코드 삭제 + 세션 정리)
app.post('/api/auth/delete', async (c) => {
  try {
    const s = await getSession(c, 'member')
    if (!s || !s.email) return c.json({ ok: false, error: '로그인이 필요합니다.' })
    if (!c.env.KV) return c.json({ ok: false, error: '저장소가 설정되지 않았습니다. (개발 환경)' })
    const { password } = await c.req.json()
    const raw = await c.env.KV.get(`user:${s.email}`)
    if (!raw) return c.json({ ok: false, error: '회원 정보를 찾을 수 없습니다.' })
    const user = JSON.parse(raw)
    // 본인 확인 — 비밀번호 필수
    const pwHash = await hashPassword(password || '', s.email)
    if (pwHash !== user.pwHash) return c.json({ ok: false, error: '비밀번호가 일치하지 않습니다.' })
    await c.env.KV.delete(`user:${s.email}`)
    c.header('Set-Cookie', clearCookie('session'))
    return c.json({ ok: true })
  } catch {
    return c.json({ ok: false, error: '탈퇴 중 오류가 발생했습니다.' })
  }
})

app.post('/api/admin/login', async (c) => {
  try {
    const { password } = await c.req.json()
    if (password !== ADMIN_PW(c)) return c.json({ ok: false, error: '비밀번호가 올바르지 않습니다.' })
    const token = await signSession({ sub: 'admin', role: 'admin', exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 }, ADMIN_SECRET(c))
    c.header('Set-Cookie', cookieString('admin_session', token, 60 * 60 * 24))
    return c.json({ ok: true })
  } catch {
    return c.json({ ok: false, error: '오류가 발생했습니다.' })
  }
})
app.get('/api/admin/logout', (c) => {
  c.header('Set-Cookie', clearCookie('admin_session'))
  return c.redirect('/admin')
})

// ============================================================
// ADMIN CONTENT CRUD (admin 세션 가드 · form-encoded, POST→redirect)
// ============================================================
async function requireAdmin(c: any): Promise<boolean> {
  return !!(await getSession(c, 'admin'))
}

// ----- NOTICES -----
// 예약 상태/메모 업데이트
app.post('/api/admin/reservations/update', async (c) => {
  if (!(await requireAdmin(c))) return c.redirect('/admin')
  const f = await c.req.parseBody()
  const key = String(f.key || '')
  const status = String(f.status || '') as any
  const valid = ['new', 'confirmed', 'done', 'canceled']
  if (key && valid.includes(status)) await updateReservation(c.env, key, { status })
  if (f.memo !== undefined) await updateReservation(c.env, key, { memo: String(f.memo) })
  return c.redirect('/admin/reservations')
})

// 예약 삭제
app.post('/api/admin/reservations/delete', async (c) => {
  if (!(await requireAdmin(c))) return c.redirect('/admin')
  const f = await c.req.parseBody()
  const key = String(f.key || '')
  if (key) await deleteReservation(c.env, key)
  return c.redirect('/admin/reservations')
})

// 예약 CSV 내보내기 (엑셀 한글 깨짐 방지 위해 UTF-8 BOM 부착)
app.get('/api/admin/reservations/export', async (c) => {
  if (!(await requireAdmin(c))) return c.redirect('/admin')
  const items = await listReservations(c.env)
  const csv = '\uFEFF' + reservationsToCsv(items)
  const fname = `reservations_${new Date().toISOString().slice(0, 10)}.csv`
  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${fname}"`,
    },
  })
})

// 추적·분석 설정 저장 (KV)
app.post('/api/admin/settings', async (c) => {
  if (!(await requireAdmin(c))) return c.redirect('/admin')
  const f = await c.req.parseBody()
  await saveSettings(c.env, {
    ga4: String(f.ga4 ?? ''),
    gtm: String(f.gtm ?? ''),
    naverVerify: String(f.naverVerify ?? ''),
    googleVerify: String(f.googleVerify ?? ''),
    bingVerify: String(f.bingVerify ?? ''),
  })
  return c.redirect('/admin/settings?ok=saved')
})

app.post('/api/admin/notices/create', async (c) => {
  if (!(await requireAdmin(c))) return c.redirect('/admin')
  const f = await c.req.parseBody()
  await createNotice(c.env, {
    title: String(f.title || ''),
    body: String(f.body || ''),
    date: String(f.date || ''),
    pinned: f.pinned === 'on' || f.pinned === 'true',
    popup: f.popup === 'on' || f.popup === 'true',
    popupUntil: String(f.popupUntil || ''),
    image: String(f.image || ''),
    imageAlt: String(f.imageAlt || ''),
  })
  return c.redirect('/admin/notices?ok=created')
})
app.post('/api/admin/notices/update', async (c) => {
  if (!(await requireAdmin(c))) return c.redirect('/admin')
  const f = await c.req.parseBody()
  await updateNotice(c.env, String(f.id || ''), {
    title: String(f.title || ''),
    body: String(f.body || ''),
    date: String(f.date || ''),
    pinned: f.pinned === 'on' || f.pinned === 'true',
    popup: f.popup === 'on' || f.popup === 'true',
    popupUntil: String(f.popupUntil || ''),
    image: String(f.image || ''),
    imageAlt: String(f.imageAlt || ''),
  })
  return c.redirect('/admin/notices?ok=updated')
})
app.post('/api/admin/notices/delete', async (c) => {
  if (!(await requireAdmin(c))) return c.redirect('/admin')
  const f = await c.req.parseBody()
  await deleteNotice(c.env, String(f.id || ''))
  return c.redirect('/admin/notices?ok=deleted')
})

// ----- COLUMNS -----
app.post('/api/admin/columns/create', async (c) => {
  if (!(await requireAdmin(c))) return c.redirect('/admin')
  const f = await c.req.parseBody()
  const col = await createColumn(c.env, {
    title: String(f.title || ''),
    slug: String(f.slug || ''),
    excerpt: String(f.excerpt || ''),
    date: String(f.date || ''),
    author: String(f.author || 'clinic'), // 미지정 = 병원 발행 (lib/authorship.ts)
    related: String(f.related || ''),
    cover: String(f.cover || ''),
    coverAlt: String(f.coverAlt || ''),
    bodyText: String(f.bodyText || ''),
    board: (String(f.board || 'column') as BoardKind),
  })
  // 새 글 → 구글 자동 색인 요청 (백그라운드, 실패해도 발행에 영향 없음)
  c.executionCtx?.waitUntil(notifyGoogleIndex(c.env, absUrl(`${BOARDS[col.board || 'column'].path}/${col.slug}`), 'URL_UPDATED'))
  c.executionCtx?.waitUntil(indexNowPing([absUrl(`${BOARDS[col.board || 'column'].path}/${col.slug}`), absUrl(BOARDS[col.board || 'column'].path)]))
  return c.redirect('/admin/columns?ok=created')
})
app.post('/api/admin/columns/update', async (c) => {
  if (!(await requireAdmin(c))) return c.redirect('/admin')
  const f = await c.req.parseBody()
  const upd = await updateColumn(c.env, String(f.id || ''), {
    title: String(f.title || ''),
    slug: String(f.slug || ''),
    excerpt: String(f.excerpt || ''),
    date: String(f.date || ''),
    author: String(f.author || 'clinic'), // 미지정 = 병원 발행 (lib/authorship.ts)
    related: String(f.related || ''),
    cover: String(f.cover || ''),
    coverAlt: String(f.coverAlt || ''),
    bodyText: String(f.bodyText || ''),
    board: (String(f.board || 'column') as BoardKind),
  })
  // 수정된 글 → 구글 재색인 요청 (콘텐츠 갱신 신호)
  if (upd) c.executionCtx?.waitUntil(notifyGoogleIndex(c.env, absUrl(`${BOARDS[upd.board || 'column'].path}/${upd.slug}`), 'URL_UPDATED'))
  if (upd) c.executionCtx?.waitUntil(indexNowPing([absUrl(`${BOARDS[upd.board || 'column'].path}/${upd.slug}`)]))
  return c.redirect('/admin/columns?ok=updated')
})
app.post('/api/admin/columns/delete', async (c) => {
  if (!(await requireAdmin(c))) return c.redirect('/admin')
  const f = await c.req.parseBody()
  const id = String(f.id || '')
  // 삭제 전 slug 확보 → 구글에 URL_DELETED 알림 (검색결과에서 빠르게 제거)
  const target = (await listColumns(c.env)).find((x) => x.id === id)
  await deleteColumn(c.env, id)
  if (target?.slug) c.executionCtx?.waitUntil(notifyGoogleIndex(c.env, absUrl(`${BOARDS[target.board || 'column'].path}/${target.slug}`), 'URL_DELETED'))
  return c.redirect('/admin/columns?ok=deleted')
})

// 비포/애프터 케이스 CRUD
app.post('/api/admin/cases/create', async (c) => {
  if (!(await requireAdmin(c))) return c.redirect('/admin')
  const f = await c.req.parseBody()
  const createdCase = await createCase(c.env, {
    title: String(f.title || ''),
    category: String(f.category || ''),
    doctor: String(f.doctor || 'hwang-wooseok'),
    age: String(f.age || ''),
    gender: String(f.gender || ''),
    area: String(f.area || ''),
    period: String(f.period || ''),
    desc: String(f.desc || ''),
    photoPanoBefore: String(f.photoPanoBefore || ''),
    photoPanoAfter: String(f.photoPanoAfter || ''),
    photoOralBefore: String(f.photoOralBefore || ''),
    photoOralAfter: String(f.photoOralAfter || ''),
  })
  // 새 비포애프터 → /cases 목록 재색인 요청 + 개별 URL(/cases/:id) IndexNow
  c.executionCtx?.waitUntil(notifyGoogleIndex(c.env, absUrl('/cases'), 'URL_UPDATED'))
  if (createdCase?.id) c.executionCtx?.waitUntil(indexNowPing([absUrl(`/cases/${createdCase.id}`), absUrl('/cases')]))
  return c.redirect('/admin/cases?ok=created')
})
app.post('/api/admin/cases/update', async (c) => {
  if (!(await requireAdmin(c))) return c.redirect('/admin')
  const f = await c.req.parseBody()
  await updateCase(c.env, String(f.id || ''), {
    title: String(f.title || ''),
    category: String(f.category || ''),
    doctor: String(f.doctor || 'hwang-wooseok'),
    age: String(f.age || ''),
    gender: String(f.gender || ''),
    area: String(f.area || ''),
    period: String(f.period || ''),
    desc: String(f.desc || ''),
    photoPanoBefore: String(f.photoPanoBefore || ''),
    photoPanoAfter: String(f.photoPanoAfter || ''),
    photoOralBefore: String(f.photoOralBefore || ''),
    photoOralAfter: String(f.photoOralAfter || ''),
  })
  // 수정된 비포애프터 → /cases 재색인 요청 + 개별 URL IndexNow
  c.executionCtx?.waitUntil(notifyGoogleIndex(c.env, absUrl('/cases'), 'URL_UPDATED'))
  if (f.id) c.executionCtx?.waitUntil(indexNowPing([absUrl(`/cases/${String(f.id)}`)]))
  return c.redirect('/admin/cases?ok=updated')
})
app.post('/api/admin/cases/delete', async (c) => {
  if (!(await requireAdmin(c))) return c.redirect('/admin')
  const f = await c.req.parseBody()
  await deleteCase(c.env, String(f.id || ''))
  // 케이스 삭제 후 /cases 목록 갱신 신호 (페이지 자체는 유지되므로 UPDATED)
  c.executionCtx?.waitUntil(notifyGoogleIndex(c.env, absUrl('/cases'), 'URL_UPDATED'))
  return c.redirect('/admin/cases?ok=deleted')
})

// ── 수동 일괄 색인: 주요 페이지 + 전체 칼럼을 구글에 재색인 요청 ──
// 초기 등록 직후, 또는 대량 갱신 후 한 번에 밀어넣을 때 사용.
app.post('/api/admin/index/reindex-all', async (c) => {
  if (!(await requireAdmin(c))) return c.redirect('/admin')
  const cols = await listPublicColumns(c.env)
  const urls = [
    absUrl('/'), absUrl('/mission'), absUrl('/treatments'), absUrl('/doctors'),
    absUrl('/cases'), absUrl('/column'), absUrl('/reviews-board'), absUrl('/story-board'), absUrl('/encyclopedia'),
    absUrl('/directions'), absUrl('/faq'), absUrl('/pricing'),
    ...cols.map((x) => absUrl(`${BOARDS[x.board || 'column'].path}/${x.slug}`)),
  ]
  c.executionCtx?.waitUntil(notifyGoogleIndexMany(c.env, urls, 'URL_UPDATED'))
  return c.redirect('/admin/settings?ok=reindex')
})

// 색인 API 연결 진단 (JSON) — 단일 URL 테스트 색인
app.get('/api/admin/index/test', async (c) => {
  if (!(await requireAdmin(c))) return c.json({ ok: false, error: 'unauthorized' }, 401)
  const r = await notifyGoogleIndex(c.env, absUrl('/'), 'URL_UPDATED')
  return c.json(r)
})

// ============================================================
// 조회수 (KV 카운터)
// ============================================================
async function bumpView(env: Bindings, key: string): Promise<number> {
  if (!env.KV) return 0
  try {
    const cur = parseInt((await env.KV.get(`views:${key}`)) || '0', 10) || 0
    const next = cur + 1
    await env.KV.put(`views:${key}`, String(next))
    return next
  } catch { return 0 }
}
async function getViews(env: Bindings, keys: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  if (!env.KV) return out
  await Promise.all(keys.map(async (k) => {
    out[k] = parseInt((await env.KV!.get(`views:${k}`)) || '0', 10) || 0
  }))
  return out
}

// ============================================================
// 지역 주소 자동완성 API
// ============================================================
app.get('/api/regions', (c) => {
  const q = c.req.query('q') || ''
  return c.json({ results: searchRegions(q) })
})

// ============================================================
// R2 파일 업로드 / 서빙 (의료법: after 사진 로그인 게이팅)
// ============================================================
app.post('/api/admin/upload', async (c) => {
  if (!(await requireAdmin(c))) return c.json({ ok: false, error: '관리자 권한이 필요합니다.' }, 401)
  if (!c.env.R2) return c.json({ ok: false, error: 'R2 스토리지가 설정되지 않았습니다.' }, 500)
  try {
    const form = await c.req.parseBody()
    const file = form.file as File
    const kind = String(form.kind || 'media') // 'after' = 로그인 게이팅 대상
    if (!file || typeof file === 'string') return c.json({ ok: false, error: '파일이 없습니다.' }, 400)
    if (!/^image\//.test(file.type)) return c.json({ ok: false, error: '이미지 파일만 업로드할 수 있습니다.' }, 400)
    if (file.size > 8 * 1024 * 1024) return c.json({ ok: false, error: '8MB 이하 이미지만 업로드할 수 있습니다.' }, 400)
    // og 경량본(2026-10-14): 편집기가 media 업로드 직후 브라우저에서 만든 1200×630 JPEG 를 og/<원본 키>.jpg 로 저장
    if (kind === 'og') {
      const ogFor = String(form.ogFor || '')
      if (!/^media\/[\w.-]+\.(png|jpe?g|webp|gif)$/i.test(ogFor)) return c.json({ ok: false, error: '잘못된 og 대상입니다.' }, 400)
      if (file.type !== 'image/jpeg' || file.size > 600 * 1024) return c.json({ ok: false, error: 'og 이미지는 600KB 이하 JPEG 만 가능합니다.' }, 400)
      const ogKey = ogKeyFor(ogFor)
      await c.env.R2.put(ogKey, await file.arrayBuffer(), { httpMetadata: { contentType: 'image/jpeg' } })
      return c.json({ ok: true, key: ogKey, url: `/files/${ogKey}` })
    }
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg'
    const prefix = kind === 'after' ? 'cases-after' : 'media'
    const key = `${prefix}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`
    await c.env.R2.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } })
    return c.json({ ok: true, key, url: `/files/${key}` })
  } catch (e) {
    return c.json({ ok: false, error: '업로드 중 오류가 발생했습니다.' }, 500)
  }
})

app.get('/files/*', async (c) => {
  if (!c.env.R2) return c.notFound()
  const key = c.req.path.replace(/^\/files\//, '')
  if (!key) return c.notFound()
  // 의료법 게이팅: 애프터 사진은 회원/관리자만
  if (key.startsWith('cases-after/')) {
    const member = await getSession(c, 'member')
    const admin = await getSession(c, 'admin')
    if (!member && !admin) return c.text('로그인 후 열람할 수 있습니다.', 403)
  }
  const obj = await c.env.R2.get(key)
  if (!obj) {
    // og 경량본이 아직 없으면 원본으로 (확장자 모름 → head 로 확인)
    const m = key.match(/^og\/(media\/[\w.-]+)\.jpg$/)
    if (m) {
      for (const ext of ['png', 'jpg', 'jpeg', 'webp', 'gif']) {
        if (await c.env.R2.head(`${m[1]}.${ext}`)) return c.redirect(`/files/${m[1]}.${ext}`, 302)
      }
    }
    return c.notFound()
  }
  return new Response(obj.body as any, {
    headers: {
      'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream',
      'Cache-Control': key.startsWith('cases-after/') ? 'private, max-age=300' : 'public, max-age=31536000, immutable',
    },
  })
})

app.post('/api/reservation', async (c) => {
  try {
    const data = await c.req.json()
    if (!data.name || !data.phone || !data.agree) return c.json({ ok: false, error: '필수 항목과 개인정보 동의를 확인해 주세요.' })
    const id = `reservation:${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    if (c.env.KV) await c.env.KV.put(id, JSON.stringify({ ...data, createdAt: Date.now(), status: 'new' }))
    // Resend 이메일 알림 (설정된 경우)
    if (c.env.RESEND_API_KEY && c.env.NOTIFICATION_EMAIL) {
      try {
        await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${c.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from: 'noreply@thegooddc.kr',
            to: c.env.NOTIFICATION_EMAIL,
            subject: `[더착한치과] 새 예약 신청 - ${data.name}`,
            text: `이름: ${data.name}\n연락처: ${data.phone}\n진료: ${data.treatment || '-'}\n날짜: ${data.date || '-'}\n내용: ${data.message || '-'}`,
          }),
        })
      } catch {}
    }
    return c.json({ ok: true })
  } catch {
    return c.json({ ok: false, error: '예약 접수 중 오류가 발생했습니다.' })
  }
})

// ============================================================
// PWA (앱 설치 / 오프라인)
// ============================================================

// 웹 앱 매니페스트 — 홈 화면 설치 시 사용
app.get('/manifest.webmanifest', (c) => {
  return c.json({
    name: CLINIC.name,
    short_name: CLINIC.name,
    description: CLINIC.brandSlogan,
    start_url: '/?source=pwa',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#ffffff',
    theme_color: CLINIC.brand.primary,
    lang: 'ko',
    categories: ['medical', 'health'],
    icons: [
      { src: '/favicon-192.png?v=fav20261014', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/favicon-512.png?v=fav20261014', sizes: '512x512', type: 'image/png', purpose: 'any' },
    ],
    shortcuts: [
      { name: '예약 신청', short_name: '예약', url: '/reservation', icons: [{ src: '/favicon-192.png?v=fav20261014', sizes: '192x192' }] },
      { name: '오시는 길', short_name: '오시는 길', url: '/directions', icons: [{ src: '/favicon-192.png?v=fav20261014', sizes: '192x192' }] },
    ],
  }, 200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'public, max-age=86400' })
})

// 서비스 워커 — 오프라인 대응 (정적 자원 cache-first, 페이지 network-first)
app.get('/sw.js', (c) => {
  const sw = `// 더착한치과 Service Worker
const CACHE = 'tgdc-v${ASSET_VERSION}';
const OFFLINE_URL = '/offline';
const PRECACHE = [
  '/',
  '/offline',
  '/static/style.css?v=${ASSET_VERSION}',
  '/static/app.js?v=${ASSET_VERSION}',
  '/favicon-192.png?v=fav20261014',
  '/favicon-512.png?v=fav20261014',
  '/manifest.webmanifest',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE).catch(() => {})).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  // API / 관리자 화면은 항상 네트워크
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin')) return;

  // 정적 자원: cache-first
  if (url.pathname.startsWith('/static/')) {
    e.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
        return res;
      }).catch(() => hit))
    );
    return;
  }

  // 페이지(HTML): network-first → 실패 시 캐시 → 오프라인
  if (req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html')) {
    e.respondWith(
      fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
        return res;
      }).catch(() => caches.match(req).then((hit) => hit || caches.match(OFFLINE_URL)))
    );
    return;
  }
});
`
  return c.body(sw, 200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=0, must-revalidate', 'Service-Worker-Allowed': '/' })
})

// 오프라인 폴백 페이지
app.get('/offline', (c) => {
  return c.html(`<!DOCTYPE html>
<html lang="ko"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex">
<title>오프라인 · ${CLINIC.name}</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:'Pretendard',-apple-system,sans-serif;background:#f5f8fc;color:#114A7E;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center;padding:24px}
  .wrap{max-width:380px}
  .ic{font-size:56px;margin-bottom:16px}
  h1{font-size:22px;margin-bottom:10px;color:${CLINIC.brand.primary}}
  p{font-size:15px;line-height:1.6;color:#4a5b6b;margin-bottom:24px}
  .btn{display:inline-block;background:${CLINIC.brand.primary};color:#fff;text-decoration:none;padding:13px 26px;border-radius:12px;font-weight:700;font-size:15px;margin:5px}
  .btn.line{background:#fff;color:${CLINIC.brand.primary};border:1.5px solid ${CLINIC.brand.primary}}
</style></head>
<body><div class="wrap">
  <div class="ic">📡</div>
  <h1>인터넷 연결이 끊겼어요</h1>
  <p>네트워크가 복구되면 자동으로 다시 연결됩니다.<br>급하신 경우 아래로 바로 전화 주세요.</p>
  <a class="btn" href="tel:${CLINIC.phone || '051-203-2875'}">📞 전화 상담</a>
  <a class="btn line" href="/" onclick="location.reload();return false;">다시 시도</a>
</div></body></html>`)
})

// SEO FILES
// ============================================================

// IndexNow: 키 검증 파일 + 수동 핑 엔드포인트 (admin 가드)
const INDEXNOW_KEY = 'a7f3e91c245d4b8e9d6f1c0a8b2e5d73'
app.get(`/${INDEXNOW_KEY}.txt`, (c) => c.text(INDEXNOW_KEY))
/** 발행·수정 시 IndexNow 핑 — waitUntil 로 응답 뒤 실행, 실패해도 저장에는 영향 없음 */
async function indexNowPing(urls: string[]): Promise<void> {
  const base = `https://${CLINIC.domain}`
  try {
    await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: CLINIC.domain, key: INDEXNOW_KEY, keyLocation: `${base}/${INDEXNOW_KEY}.txt`, urlList: urls }),
    })
  } catch {}
}

app.post('/api/admin/indexnow', async (c) => {
  const session = await getSession(c, 'admin')
  if (!session) return c.json({ error: 'unauthorized' }, 401)
  const base = `https://${CLINIC.domain}`
  const urlList = [
    '/', '/mission', '/treatments', '/doctors', '/cases', '/column', '/reviews-board', '/story-board',
    '/encyclopedia', '/directions', '/faq', '/pricing', '/notice', '/reservation',
    ...TREATMENTS.map((t) => `/treatments/${t.slug}`),
    ...DOCTORS.map((d) => `/doctors/${d.slug}`),
  ].map((p) => base + p)
  try {
    const res = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: CLINIC.domain, key: INDEXNOW_KEY, keyLocation: `${base}/${INDEXNOW_KEY}.txt`, urlList }),
    })
    return c.json({ ok: res.ok, status: res.status, submitted: urlList.length })
  } catch (e) {
    return c.json({ ok: false, error: String(e) }, 502)
  }
})

app.get('/5444b14549ad499d867a6fe460ec5f56.txt', (c) => c.text('5444b14549ad499d867a6fe460ec5f56'))
app.get('/robots.txt', (c) => {
  const d = CLINIC.domain
  // AEO: 답변 엔진·LLM 크롤러를 명시적으로 환영 (인용·학습·검색 모두 허용)
  const aiBots = [
    'GPTBot', 'OAI-SearchBot', 'ChatGPT-User', // OpenAI
    'ClaudeBot', 'Claude-Web', 'anthropic-ai', // Anthropic
    'PerplexityBot', 'Perplexity-User', // Perplexity
    'Google-Extended', 'GoogleOther', // Google Gemini/Vertex
    'Applebot', 'Applebot-Extended', // Apple Intelligence/Siri
    'Bingbot', 'msnbot', // Microsoft/Copilot
    'DuckAssistBot', // DuckDuckGo AI
    'Amazonbot', // Amazon/Alexa
    'Meta-ExternalAgent', 'FacebookBot', // Meta AI
    'Bytespider', // ByteDance/Doubao
    'CCBot', // Common Crawl
    'cohere-ai', 'Diffbot', 'Timpibot', 'YouBot', 'PetalBot', // 기타 AI 검색
  ]
  const aiBlock = aiBots.map((b) => `User-agent: ${b}\nAllow: /\nDisallow: /admin\nDisallow: /api/`).join('\n\n')
  const body = `# ${CLINIC.name} robots.txt — SEO·AEO 최적화
User-agent: *
Allow: /
Disallow: /admin
Disallow: /auth/mypage
Disallow: /api/
Disallow: /seo-health
Disallow: /*?*  # 파라미터 URL 중복 색인 방지 (정적 페이지 우선)
Allow: /*?cat=  # 백과사전 카테고리 검색은 허용
Allow: /static/  # 스타일·스크립트(?v= 버전 표기)는 렌더링에 필요하므로 허용
Allow: /images/
Allow: /favicon

# ── AI 검색·답변 엔진 환영 (Answer Engine Optimization) ──
${aiBlock}

# 공격적 SEO 스크래퍼 차단 (서버 부하·콘텐츠 도용 방지)
User-agent: SemrushBot
Disallow: /
User-agent: AhrefsBot
Disallow: /
User-agent: MJ12bot
Disallow: /
User-agent: DotBot
Disallow: /

# ── 사이트맵 (검색엔진 색인 가속) ──
Sitemap: https://${d}/sitemap.xml
Sitemap: https://${d}/sitemap-main.xml
Sitemap: https://${d}/sitemap-treatments.xml
Sitemap: https://${d}/sitemap-content.xml
Sitemap: https://${d}/sitemap-encyclopedia.xml
Sitemap: https://${d}/sitemap-areas.xml

# AI 인용용 핵심 정보 요약: https://${d}/llms.txt`
  return c.text(body, 200, { 'Content-Type': 'text/plain; charset=utf-8' })
})

// ===== 사이트맵 — lastmod = 콘텐츠 실제 수정일 (날짜를 모르면 태그 생략, 오늘 날짜로 채우지 않음) =====
//  - 진료: TX_REVIEWED (화면 '최종 검토'·lastReviewed 와 동일)
//  - 정적 페이지·의료진·지역·백과 용어: lib/content-dates.ts CONTENT_DATES (본문 줄의 마지막 수정 커밋 날짜, 빌드 시 고정)
//  - 칼럼·게시판·공지·케이스(KV): modified/date, 목록 페이지 = 최신 항목, 비용 = 수가표 '최종 갱신일'
//  - 인덱스 lastmod = 하위 사이트맵 최신값
// ※ 예전엔 new Date()(매일 오늘)를 찍었다 (2026-09-29 교정).
type SmUrl = { loc: string; pri: string; lastmod?: string; img?: { url: string; caption?: string; title?: string } }
const smEsc = (s: string) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
// 사이트맵 <loc>는 프로토콜상 퍼센트 인코딩이어야 한다. 이미 인코딩된 부분은 건드리지 않고 한글 등 비ASCII만 인코딩한다.
const smEncLoc = (s: string) => String(s).replace(/[^\x00-\x7F]+/g, (m) => encodeURIComponent(m))
// lastmod 는 KST 오늘을 넘지 않게 자른다 — 예약 글·미래 날짜가 들어가면 검색엔진이 '미래 lastmod' 오류로 잡는다(2026-12-06)
const capLastmod = (d: string) => { const t = kstToday(); return d && d > t ? t : d }
function urlsetXml(base: string, urls: SmUrl[], withImages = false) {
  const ns = withImages
    ? 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"'
    : 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"'
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset ${ns}>\n${urls
    .map((u) => {
      const imgTag = u.img ? `\n    <image:image><image:loc>${smEsc(u.img.url)}</image:loc>${u.img.title ? `<image:title>${smEsc(u.img.title)}</image:title>` : ''}${u.img.caption ? `<image:caption>${smEsc(u.img.caption)}</image:caption>` : ''}</image:image>` : ''
      return `  <url><loc>${base}${smEncLoc(u.loc)}</loc>${u.lastmod ? `<lastmod>${capLastmod(u.lastmod)}</lastmod>` : ''}<priority>${u.pri}</priority>${imgTag}</url>`
    })
    .join('\n')}\n</urlset>`
}
const xmlHeaders = { 'Content-Type': 'application/xml; charset=utf-8' }
const itemDate = (x: any) => latestDate(x?.modified, x?.date)
const newestOf = (xs: any[]) => latestDate(xs.map(itemDate))

// KV 동적 콘텐츠 (게시판 글·공지·케이스·수가표)
async function dynamicContent(env: any) {
  const safe = async <T,>(p: Promise<T>, fb: T): Promise<T> => { try { return await p } catch { return fb } }
  const [columns, notices, cases, fees] = await Promise.all([
    safe(listPublicColumns(env), [] as any[]),
    safe(listNotices(env), [] as any[]),
    safe(listCases(env), [] as any[]),
    safe(loadFees(env), null as any),
  ])
  return { columns, notices, cases, feesUpdated: toYmd(fees?.updated) }
}
type Dyn = Awaited<ReturnType<typeof dynamicContent>>
const boardNewest = (d: Dyn, board: BoardKind) => newestOf(d.columns.filter((x: any) => (x.board || 'column') === board))
// 보강 용어(encyclopedia-enrich.ts)는 보강 실제 날짜(고정값)를 우선 사용
const termDate = (slug: string) => getTerm(slug)?.updated || CONTENT_DATES.encyclopedia[slug] || CONTENT_DATES.pages.encFallback
const areaDate = (areaSlug: string, txSlug: string) => latestDate(CONTENT_DATES.pages.areaTemplate, CONTENT_DATES.areas[areaSlug], TX_REVIEWED)

function mainUrls(d: Dyn): SmUrl[] {
  const P = CONTENT_DATES.pages
  return [
    { loc: '/', pri: '1.0', lastmod: P.home },
    { loc: '/mission', pri: '0.8', lastmod: P.mission },
    { loc: '/treatments', pri: '0.9', lastmod: TX_REVIEWED },
    { loc: '/doctors', pri: '0.8', lastmod: P.doctorsList },
    { loc: '/cases', pri: '0.7', lastmod: newestOf(d.cases) },
    { loc: '/reviews-board', pri: '0.8', lastmod: boardNewest(d, 'reviews') },
    { loc: '/story-board', pri: '0.6', lastmod: boardNewest(d, 'story') },
    { loc: '/column', pri: '0.7', lastmod: boardNewest(d, 'column') },
    { loc: '/encyclopedia', pri: '0.7', lastmod: latestDate(TERMS.map((t) => termDate(t.slug))) },
    { loc: '/directions', pri: '0.7', lastmod: P.directions },
    { loc: '/faq', pri: '0.8', lastmod: latestDate(P.faq, TX_REVIEWED) },
    { loc: '/pricing', pri: '0.6', lastmod: d.feesUpdated || P.pricing },
    { loc: '/notice', pri: '0.5', lastmod: newestOf(d.notices) },
    { loc: '/reservation', pri: '0.8', lastmod: P.reservation },
  ]
}
// 진료 + 의료진
function treatmentUrls(): SmUrl[] {
  const urls: SmUrl[] = []
  TREATMENTS.forEach((t) => urls.push({ loc: `/treatments/${t.slug}`, pri: t.category === 'core' ? '0.9' : '0.7', lastmod: TX_REVIEWED }))
  DOCTORS.forEach((doc) => urls.push({ loc: `/doctors/${doc.slug}`, pri: '0.8', lastmod: CONTENT_DATES.doctors[doc.slug] }))
  return urls
}
// 칼럼 + 공지 (KV 동적 콘텐츠) — 이미지 사이트맵(칼럼 대표이미지) 포함
function contentUrls(d: Dyn, base: string): SmUrl[] {
  const urls: SmUrl[] = []
  d.columns.forEach((col: any) => {
    // 얇은 후기·이야기 글(noindex, follow)은 사이트맵 제외 — 본문 보강 시 자동 복귀
    if (isThinBoardPost(col)) return
    // 칼럼 대표이미지: 지정 cover → 본문 첫 이미지 fallback
    let img = col.cover || ''
    if (!img && Array.isArray(col.body)) {
      for (const b of col.body) {
        const m = (b?.p || '').match(/!\[(.*?)\]\((.*?)\)/)
        if (m) { img = m[2]; break }
      }
    }
    urls.push({
      loc: `${BOARDS[(col.board || 'column') as BoardKind].path}/${col.slug}`,
      pri: '0.7',
      lastmod: itemDate(col),
      img: img ? { url: /^https?:\/\//.test(img) ? img : `${base}${img}`, caption: col.coverAlt || col.title } : undefined,
    })
  })
  // 비포/애프터 개별 URL — 설명 300자 이상(색인 대상)만, lastmod = 사례 수정일. 얇은 사례는 noindex 와 일치하게 제외
  d.cases.forEach((cs: any) => {
    if (!cs?.id || isThinCase(cs)) return
    const before = cs.photoPanoBefore || cs.photoOralBefore
    urls.push({
      loc: `/cases/${cs.id}`,
      pri: '0.6',
      lastmod: itemDate(cs),
      img: before ? { url: `${base}/files/${before}`, caption: `${cs.title} 치료 전` } : undefined,
    })
  })
  // 공지 목록(/notice)은 sitemap-main.xml 에 이미 있다 — 여기에 또 넣으면 같은 URL이 두 사이트맵에 중복된다 (2026-11-10 제거)
  return urls.length ? urls : [{ loc: '/column', pri: '0.7' }]
}
// 백과사전 — 상세 용어는 우선순위 높임. 본문 없는 thin 용어(noindex)는 제외
function encyclopediaUrls(): SmUrl[] {
  const detailSlugs = new Set(DETAILED_TERMS.map((t) => t.slug))
  return INDEXABLE_TERMS.map((t) => ({
    loc: `/encyclopedia/${t.slug}`,
    pri: detailSlugs.has(t.slug) ? '0.6' : '0.4',
    lastmod: termDate(t.slug),
  }))
}
// 지역 허브 + 지역×진료 조합
function areaUrls(): SmUrl[] {
  const urls: SmUrl[] = []
  // 지역 허브(랜딩)는 권위 페이지 — 우선순위 높임. 허브 = 허브 템플릿·지역 데이터·해당 지역 조합 중 최신
  getAreaHubs().forEach((h) => urls.push({
    loc: h.url,
    // "부산 명지 치과" 허브는 고유 본문(myeongji-hub.tsx) — 실제 수정일 고정값, 우선순위 상향
    pri: h.url === MYEONGJI_HUB_PATH ? '0.9' : '0.7',
    lastmod: h.url === MYEONGJI_HUB_PATH
      ? latestDate(MYEONGJI_HUB_UPDATED, TX_REVIEWED)
      : latestDate(CONTENT_DATES.pages.areaHubTemplate, CONTENT_DATES.areas[h.area.slug], TX_REVIEWED),
  }))
  // 명지 핵심 6장: 대표 사진(og 와 같은 파일)을 image:image 로, 신설 2장(충치·잇몸)도 등록 (2026-10-14)
  const mjCard = new Map(MYEONGJI_CARDS.map((x) => [x.url, x]))
  const mjImg = (url: string) => {
    const k = mjCard.get(url)
    return k ? { url: `https://${CLINIC.domain}${k.og}`, caption: k.alt, title: k.name } : undefined
  }
  getAreaCombinations().forEach((combo) => urls.push({
    loc: combo.url,
    pri: mjCard.has(combo.url) ? '0.8' : '0.6',
    lastmod: mjCard.has(combo.url) ? latestDate(areaDate(combo.area.slug, combo.treatment.slug), MYEONGJI_CARDS_UPDATED) : areaDate(combo.area.slug, combo.treatment.slug),
    img: mjImg(combo.url),
  }))
  MYEONGJI_EXTRA_KEYS.forEach((k) => {
    const url = `/area/myeongji-${k}`
    urls.push({ loc: url, pri: '0.8', lastmod: MYEONGJI_CARDS_UPDATED, img: mjImg(url) })
  })
  return urls.length ? urls : [{ loc: '/directions', pri: '0.7', lastmod: CONTENT_DATES.pages.directions }]
}

// 🚀 Sitemap Index — 검색엔진이 분할된 사이트맵을 한번에 발견 (lastmod = 하위 사이트맵 최신 URL 날짜)
app.get('/sitemap.xml', async (c) => {
  const base = `https://${CLINIC.domain}`
  const d = await dynamicContent(c.env)
  const maps: [string, SmUrl[]][] = [
    ['sitemap-main.xml', mainUrls(d)],
    ['sitemap-treatments.xml', treatmentUrls()],
    ['sitemap-content.xml', contentUrls(d, base)],
    ['sitemap-encyclopedia.xml', encyclopediaUrls()],
    ['sitemap-areas.xml', areaUrls()],
  ]
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${maps
    .map(([m, urls]) => {
      const lm = capLastmod(latestDate(urls.map((u) => u.lastmod)))
      return `  <sitemap><loc>${base}/${m}</loc>${lm ? `<lastmod>${lm}</lastmod>` : ''}</sitemap>`
    })
    .join('\n')}\n</sitemapindex>`
  return c.text(xml, 200, xmlHeaders)
})
app.get('/sitemap-main.xml', async (c) => c.text(urlsetXml(`https://${CLINIC.domain}`, mainUrls(await dynamicContent(c.env))), 200, xmlHeaders))
app.get('/sitemap-treatments.xml', (c) => c.text(urlsetXml(`https://${CLINIC.domain}`, treatmentUrls()), 200, xmlHeaders))
app.get('/sitemap-content.xml', async (c) => {
  const base = `https://${CLINIC.domain}`
  return c.text(urlsetXml(base, contentUrls(await dynamicContent(c.env), base), true), 200, xmlHeaders)
})

// ===== RSS 2.0 피드 (/rss.xml) — 칼럼·게시판 최신 글 (구독·AI 크롤러 발견성 + 네이버 서치어드바이저 RSS 제출용) =====
app.get('/rss.xml', async (c) => {
  const base = `https://${CLINIC.domain}`
  const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
  const toRfc822 = (v: any): string => {
    const d = new Date(String(v || ''))
    return isNaN(d.getTime()) ? '' : d.toUTCString()
  }
  let cols: any[] = []
  try { cols = await listPublicColumns(c.env) } catch {}
  cols = cols
    .slice()
    .sort((a: any, b: any) => String(b.date || '').localeCompare(String(a.date || '')))
    .slice(0, 50)
  // lastBuildDate = 피드 항목 중 최신 작성·수정일 (없으면 생략 — 요청 시각 아님)
  const lastBuild = toRfc822(latestDate(cols.map((x: any) => [x.modified, x.date])))
  // 작성 주체 — 원장이 지정된 원장 칼럼만 원장, 대행사 시드·후기·이야기 글은 병원 (lib/authorship.ts)
  const creatorOf = (col: any) => { const dr = columnDoctor(col); return dr ? `${dr.name} ${dr.title}` : CLINIC.name }
  const items = cols.map((col: any) => {
    const board = BOARDS[(col.board || 'column') as BoardKind]
    const url = `${base}${board.path}/${col.slug}`
    return `  <item>
    <title>${esc(col.title)}</title>
    <link>${url}</link>
    <guid isPermaLink="true">${url}</guid>
    <description>${esc(col.excerpt || col.title)}</description>
    <category>${esc(board.label)}</category>
    ${toRfc822(col.date) ? `<pubDate>${toRfc822(col.date)}</pubDate>` : ''}
    <dc:creator>${esc(creatorOf(col))}</dc:creator>
  </item>`
  }).join('\n')
  const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>${esc(CLINIC.name)} 칼럼</title>
  <link>${base}/column</link>
  <atom:link href="${base}/rss.xml" rel="self" type="application/rss+xml"/>
  <description>${esc(CLINIC.name)} 치과 건강 칼럼·치료 후기·병원 소식 — 임플란트·교정·심미치료</description>
  <language>ko-KR</language>
${lastBuild ? `  <lastBuildDate>${lastBuild}</lastBuildDate>\n` : ''}${items}
</channel>
</rss>`
  return c.text(rss, 200, { 'Content-Type': 'application/rss+xml; charset=utf-8', 'Cache-Control': 'public, max-age=1800' })
})

app.get('/sitemap-encyclopedia.xml', (c) => c.text(urlsetXml(`https://${CLINIC.domain}`, encyclopediaUrls()), 200, xmlHeaders))
app.get('/sitemap-areas.xml', (c) => c.text(urlsetXml(`https://${CLINIC.domain}`, areaUrls(), true), 200, xmlHeaders))

// ===== SEO·AEO 자동 진단 엔드포인트 =====
// 정적 데이터 기반으로 sitemap 누락·메타·스키마·AEO 자산을 점검해 JSON 리포트 반환
app.get('/seo-health', async (c) => {
  const base = `https://${CLINIC.domain}`
  const checks: { name: string; ok: boolean; detail: string; weight?: 'critical' | 'recommended' }[] = []
  const add = (name: string, ok: boolean, detail: string, weight: 'critical' | 'recommended' = 'critical') => checks.push({ name, ok, detail, weight })

  // 1) 콘텐츠 수량 점검
  add('진료 페이지', TREATMENTS.length > 0, `${TREATMENTS.length}개 진료 (핵심 ${TREATMENTS.filter(t => t.category === 'core').length})`)
  add('의료진 페이지', DOCTORS.length > 0, `${DOCTORS.length}명`)
  add('백과사전 전체', TERMS.length > 0, `${TERMS.length}개 용어 (중복 301 ${Object.keys(TERM_REDIRECTS).length}건 별도)`)
  // 목표 200 → 199: 상세 본문 용어 1건이 동명 중복으로 301 통합되어 실제 색인 페이지는 199개. 실제 수 기준으로 조정.
  add('백과사전 상세(본문)', DETAILED_TERMS.length >= 199, `${DETAILED_TERMS.length}개 상세 (목표 199)`)
  // thin 용어(본문·FAQ 없음, 정의 200자 미만)는 noindex,follow + 사이트맵 제외 — 색인 대상 = 상세 용어와 일치해야 함
  add('백과사전 thin 용어 noindex·사이트맵 제외', INDEXABLE_TERMS.length === DETAILED_TERMS.length, `thin ${THIN_TERMS.length}개 noindex · 색인 대상 ${INDEXABLE_TERMS.length}개`)
  add('지역×진료 조합', getAreaCombinations().length > 0, `${getAreaCombinations().length}개 (지역 ${AREAS.length})`)
  add('지역 허브 페이지', getAreaHubs().length >= 10, `${getAreaHubs().length}개 (/clinic/:area)`)
  const areaNoIntro = AREAS.filter((a) => !a.intro || a.intro.length < 80).map((a) => a.slug)
  add('지역 고유 콘텐츠(intro)', areaNoIntro.length <= AREAS.length * 0.3, areaNoIntro.length ? `intro 부족 ${areaNoIntro.length}개` : '전 지역 고유 본문 보유')

  // 2) 진료 데이터 품질 (AEO 핵심: qa/summary/faq 누락 탐지)
  const noQa = TREATMENTS.filter(t => !t.qa || t.qa.length === 0).map(t => t.slug)
  const noSummary = TREATMENTS.filter(t => !t.summary || t.summary.length < 50).map(t => t.slug)
  const noFaq = TREATMENTS.filter(t => !t.faq || t.faq.length === 0).map(t => t.slug)
  add('진료 직답(qa) 보유', noQa.length === 0, noQa.length ? `누락: ${noQa.join(', ')}` : '전체 보유')
  add('진료 메타 description(summary)', noSummary.length === 0, noSummary.length ? `부족: ${noSummary.join(', ')}` : '전체 50자+ 보유')
  add('진료 FAQ 보유', noFaq.length === 0, noFaq.length ? `누락: ${noFaq.join(', ')}` : '전체 보유')
  // 코어 진료 볼륨(qa≥3 & sections≥5) — 핵심 페이지 품질
  const coreThin = TREATMENTS.filter(t => t.category === 'core').filter(t => (t.qa?.length || 0) < 3 || (t.sections?.length || 0) < 5).map(t => t.slug)
  add('핵심 진료 볼륨(qa3+/섹션5+)', coreThin.length === 0, coreThin.length ? `보강 필요: ${coreThin.join(', ')}` : '핵심 진료 전부 충실')
  // 진료 임상 메타 풀세트(적응증/과정/주의/회복) 보유 — AEO·의료 신뢰 E-E-A-T
  const withClinical = TREATMENTS.filter(t => t.indications?.length && t.process?.length && t.cautions?.length && t.recovery).length
  add('진료 임상 메타 풀세트(적응증/과정/주의/회복)', withClinical === TREATMENTS.length, `풀세트 ${withClinical}/${TREATMENTS.length}`, 'recommended')
  // 진료 과정(process) 타임라인 — HowTo 스키마 근거
  const withProcess = TREATMENTS.filter(t => t.process?.length).length
  add('진료 과정 타임라인(process→HowTo)', withProcess === TREATMENTS.length, `보유 ${withProcess}/${TREATMENTS.length}`, 'recommended')

  // 3) 백과사전 상세 품질 점검
  const detailNoBody = DETAILED_TERMS.filter((t: any) => !t.body || t.body.length === 0).map((t: any) => t.slug)
  const detailNoFaq = DETAILED_TERMS.filter((t: any) => !t.qa || t.qa.length === 0).length
  add('백과사전 상세 본문', detailNoBody.length === 0, detailNoBody.length ? `본문 누락 ${detailNoBody.length}개` : '전체 본문 보유')
  // FAQ는 향후 보강 권장 항목 — 점수에는 미반영, 현황만 표기
  add('백과사전 상세 FAQ(권장·향후보강)', detailNoFaq === 0, `FAQ 보유 ${DETAILED_TERMS.length - detailNoFaq}/${DETAILED_TERMS.length}`, 'recommended')

  // 4) 핵심 SEO·AEO 자산 라이브 점검 (self-fetch)
  const assets = [
    { path: '/robots.txt', type: 'text/plain', must: 'Sitemap:' },
    { path: '/sitemap.xml', type: 'xml', must: 'sitemapindex' },
    { path: '/sitemap-main.xml', type: 'xml', must: '<urlset' },
    { path: '/sitemap-treatments.xml', type: 'xml', must: '<urlset' },
    { path: '/sitemap-content.xml', type: 'xml', must: '<urlset' },
    { path: '/sitemap-encyclopedia.xml', type: 'xml', must: '<urlset' },
    { path: '/sitemap-areas.xml', type: 'xml', must: '<urlset' },
    { path: '/llms.txt', type: 'text/plain', must: '병원 정보' },
    { path: '/llms-full.txt', type: 'text/plain', must: '병원' },
  ]
  const origin = new URL(c.req.url).origin
  for (const a of assets) {
    try {
      const r = await fetch(`${origin}${a.path}`)
      const txt = await r.text()
      const ok = r.ok && txt.includes(a.must)
      add(`자산 ${a.path}`, ok, ok ? `HTTP ${r.status}, ${txt.length.toLocaleString()}자` : `HTTP ${r.status}, '${a.must}' 누락`)
    } catch (e: any) {
      add(`자산 ${a.path}`, false, `fetch 실패: ${e?.message || e}`)
    }
  }

  // 5) 홈페이지 스키마·메타 점검
  try {
    const r = await fetch(`${origin}/`)
    const html = await r.text()
    add('홈 canonical', html.includes('rel="canonical"'), html.includes('rel="canonical"') ? '있음' : '누락')
    add('홈 OG 태그', html.includes('property="og:title"'), html.includes('property="og:image"') ? 'OG+이미지 있음' : '부분')
    add('홈 JSON-LD WebSite', html.includes('"@type":"WebSite"') || html.includes('"WebSite"'), 'SearchAction')
    add('홈 JSON-LD MedicalClinic', html.includes('MedicalClinic'), '#medicalclinic @id')
    add('홈 JSON-LD Dentist', html.includes('"Dentist"'), '')
  } catch (e: any) {
    add('홈 점검', false, `fetch 실패: ${e?.message || e}`)
  }

  // 6) 지역 허브 페이지 스키마 점검 (대표 1개)
  try {
    const r = await fetch(`${origin}/clinic/myeongji`)
    const html = await r.text()
    add('지역허브 라이브', r.ok && html.includes('명지 치과'), `HTTP ${r.status}`)
    add('지역허브 LocalBusiness', html.includes('localclinic'), '#localclinic @id')
    add('지역허브 CollectionPage', html.includes('CollectionPage'), '진료 ItemList')
    add('지역허브 GeoCircle 서비스반경', html.includes('GeoCircle'), '20km 반경')
  } catch (e: any) {
    add('지역허브 점검', false, `fetch 실패: ${e?.message || e}`)
  }

  // 7) 진료 상세 슈퍼 스키마 점검 (대표: 임플란트)
  try {
    const r = await fetch(`${origin}/treatments/implant`)
    const html = await r.text()
    add('진료상세 라이브', r.ok && html.includes('임플란트'), `HTTP ${r.status}`)
    add('진료상세 MedicalWebPage(E-E-A-T)', html.includes('MedicalWebPage') && html.includes('lastReviewed'), '검토주체·검토일')
    add('진료상세 MedicalProcedure 적응증', html.includes('MedicalIndication'), 'indication 노출')
    add('진료상세 HowTo 진료과정', html.includes('"HowTo"'), '단계 구조화')
    add('진료상세 임상 섹션 렌더', html.includes('이런 분께 권합니다') && html.includes('진료 후 회복'), '적응증·회복 본문')
  } catch (e: any) {
    add('진료상세 점검', false, `fetch 실패: ${e?.message || e}`)
  }

  // 점수는 critical 항목 기준, 권장 항목은 별도 표기
  const critical = checks.filter(c => c.weight !== 'recommended')
  const passed = critical.filter(c => c.ok).length
  const total = critical.length
  const score = Math.round((passed / total) * 100)
  const recommended = checks.filter(c => c.weight === 'recommended')
  const recPassed = recommended.filter(c => c.ok).length

  // ?format=html 이면 사람이 보기 좋은 표, 기본은 JSON
  if (c.req.query('format') === 'html') {
    const icon = (ck: typeof checks[number]) => ck.ok ? '✅' : (ck.weight === 'recommended' ? '⚠️' : '❌')
    const rows = checks.map(ck => `<tr class="${ck.ok ? 'ok' : (ck.weight === 'recommended' ? 'warn' : 'ng')}"><td>${icon(ck)}</td><td>${ck.name}</td><td>${ck.detail}</td></tr>`).join('')
    return c.html(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>SEO Health · ${CLINIC.name}</title><meta name="robots" content="noindex"><style>body{font-family:system-ui,sans-serif;max-width:860px;margin:40px auto;padding:0 20px;color:#222}h1{font-size:22px}.score{font-size:48px;font-weight:800;color:${score >= 90 ? '#1a7f37' : score >= 70 ? '#bf8700' : '#cf222e'}}table{width:100%;border-collapse:collapse;margin-top:20px;font-size:14px}td{padding:8px 10px;border-bottom:1px solid #eee}tr.ng{background:#fff5f5}tr.warn{background:#fffbe6}.muted{color:#888;font-size:13px}</style></head><body><h1>SEO·AEO 슈퍼머신 자가진단</h1><div class="score">${score}점</div><p class="muted">필수 ${passed}/${total} 통과 · 권장 ${recPassed}/${recommended.length} · ${base} · ${new Date().toISOString().slice(0,19)}Z</p><table><thead><tr><td></td><td>항목</td><td>상세</td></tr></thead><tbody>${rows}</tbody></table></body></html>`)
  }

  return c.json({
    site: CLINIC.name,
    base,
    score,
    passed,
    total,
    recommended: `${recPassed}/${recommended.length}`,
    checkedAt: new Date().toISOString(),
    checks,
  })
})

// ===== llms.txt 표준 사실 블록 (2026-11-10) =====
// 값은 전부 레포 상수(CLINIC·DOCTORS·TREATMENTS)와 공개 수가표(toPublic — 관리자가 숨긴 항목 제외)에서만 가져온다.
// 없는 항목(가까운 역·최종 확인일)은 줄을 넣지 않는다. /llms.txt·/llms-full.txt 맨 위에 같은 블록을 둔다.
async function llmsFactBlock(env: any): Promise<string> {
  const d = CLINIC.domain
  // 목요일(진료문의 예약제)은 정해진 시간이 없어 요일별 시간·점심에서 빼고 따로 적는다
  const open = CLINIC.hours.filter((h: any) => !h.closed && !isByAppointment(h))
  const apptDays = CLINIC.hours.filter((h: any) => isByAppointment(h))
  const compact = (t: string) => t.replace(/\s+/g, '')
  const dayTimes = open.map((h: any) => `${h.day} ${compact(h.time)}`).join(', ')
  const lunchDays = open.filter((h: any) => h.lunch)
  const noLunchDays = open.filter((h: any) => !h.lunch)
  const nightDays = open.filter((h: any) => h.note === '야간진료')
  const closedDays = CLINIC.hours.filter((h: any) => h.closed)
  const hoursLine = [
    dayTimes,
    lunchDays.length ? `점심 ${compact(lunchDays[0].lunch as string)} (${lunchDays.map((h: any) => h.day).join('·')}${noLunchDays.length ? `, ${noLunchDays.map((h: any) => h.day).join('·')}요일은 점심시간 없음` : ''})` : '',
    nightDays.length ? `야간 진료 ${nightDays.map((h: any) => h.day).join('·')}요일 ${compact(nightDays[0].time).split('-')[1]}까지` : '',
    apptDays.length ? `${apptDays.map((h: any) => h.day).join('·')}요일은 진료문의 예약제(전화 문의 ${CLINIC.phone} 후 진료)` : '',
    closedDays.length ? `휴진 ${closedDays.map((h: any) => h.day).join('·')}요일` : '',
  ].filter(Boolean).join(' / ')
  // 주요 비급여 진료비 — 비용 페이지(/pricing)에 공개된 항목만, 표기 그대로 (숫자 없는 '비용 없음'·'X' 제외)
  let feeLines = ''
  try {
    const fees = toPublic(await loadFees(env))
    const items = fees.groups.flatMap((g) => g.items).filter((it) => /\d/.test(it.cost))
    const picks: typeof items = []
    for (const re of [/임플란트/, /크라운/, /인레이/, /레진/, /틀니/, /치석제거|스케일링/]) {
      const hit = items.find((it) => re.test(it.sub) && !picks.includes(it))
      if (hit) picks.push(hit)
    }
    if (picks.length >= 3) {
      feeLines = `- 주요 비급여 진료비 (${fees.unitNote}${toYmd(fees.updated) ? `, 기준일 ${toYmd(fees.updated)}` : ''}, '~'는 '이상'):\n` +
        picks.map((it) => `  - ${it.sub}${it.detail ? ` · ${it.detail}` : ''}: ${it.cost}`).join('\n') + '\n'
    }
  } catch {}
  return `## 병원 정보
- 이름: ${CLINIC.name} (${CLINIC.nameEn} · 사업자 상호 ${CLINIC.businessName})
- 진료 분야: ${TREATMENTS.map((t) => t.shortName).join(', ')}
- 주소: ${CLINIC.address} (우편번호 ${CLINIC.postalCode})
- 전화: ${CLINIC.phone}
- 진료 시간: ${hoursLine}
- 의료진: ${DOCTORS.map((doc: any) => `${doc.name}(${doc.title} · ${doc.license})`).join(', ')}
- 예약: https://${d}/reservation · 네이버 예약 ${CLINIC.sns.naverBooking}
- 진료 안내: https://${d}/treatments / 비용 안내: https://${d}/pricing / 의료진: https://${d}/doctors / 지역 안내(허브): https://${d}${MYEONGJI_HUB_PATH} / 자주 묻는 질문: https://${d}/faq
${feeLines}`
}

app.get('/llms.txt', async (c) => {
  const d = CLINIC.domain
  const llmsCols = await listPublicColumns(c.env, 'column').catch(() => [] as any[])
  const body = `# ${CLINIC.name} (${CLINIC.nameEn})

> ${CLINIC.philosophy.mission} 부산 강서구 명지의 통합치의학과 전문의 치과입니다.
> 이 파일은 AI 검색·답변 엔진(ChatGPT, Perplexity, Claude, Gemini 등)이 ${CLINIC.name}의 핵심 정보를 정확히 인용하도록 돕기 위해 제공됩니다.

${await llmsFactBlock(c.env)}
## 추가 정보
- 좌표: 위도 ${CLINIC.geo.lat}, 경도 ${CLINIC.geo.lng}
- 대표전화(진료 상담·예약): ${CLINIC.phone}
- 주차 지원 전용번호: ${CLINIC.directions.parkingSupportPhone} (주차비 지원 접수 전용, 진료 문의 불가)
- 팩스: ${CLINIC.fax}
- 대표원장: ${CLINIC.director} ${CLINIC.directorTitle} (치의학박사, 통합치의학과 전문의)
- 개원: ${CLINIC.openedYear}년
- 진료지역: 부산 강서구 명지, 부산 강서구, 김해, 창원 생활권
- 공식 웹사이트: https://${d}
- 카카오톡 채널: ${CLINIC.sns.kakao}

## 진료시간 (요일별)
${CLINIC.hours.map((h: any) => `- ${h.day}요일: ${h.closed ? '정기휴무' : isByAppointment(h) ? `${h.time} (전화 문의 ${CLINIC.phone} 후 진료)` : `${h.time}${h.lunch ? ` (점심 ${h.lunch})` : ' (점심시간 없음)'}${h.note ? ` · ${h.note}` : ''}`}`).join('\n')}
- 요약: ${CLINIC.hoursNote} · ${CLINIC.appointmentShort}

## 자주 묻는 질문 (AI 인용용 핵심 답변)
- Q. 더착한치과는 어디에 있나요? A. 부산 강서구 명지오션시티4로 59 스타빌딩 6층 602호에 있습니다. 명지국제신도시·강서구·김해 장유·사하구 하단에서 가깝습니다.
- Q. 야간 진료를 하나요? A. 월요일과 수요일은 저녁 8시(20:00)까지 진료합니다.
- Q. 토요일 진료를 하나요? A. 네, 토요일 오전 8시부터 12시까지 점심시간 없이 진료합니다. (일요일은 정기휴무)
- Q. 목요일에도 진료하나요? A. 목요일은 진료문의 예약제로만 진료합니다. 방문 전 대표번호(${CLINIC.phone})로 전화 문의해 주세요.
- Q. 어떤 진료를 받을 수 있나요? A. 디지털 가이드 임플란트, 투명교정, 스타일네이트·라미네이트 등 심미치료를 비롯해 통합치의학과 전반의 진료를 제공합니다.
- Q. 주차가 가능한가요? A. 스타빌딩 지하 1·2층 주차장에 30대까지 주차 가능합니다. 만차 시 주변 유료 주차장 이용 후 영수증 사진과 계좌를 주차 지원 전용번호(010-5958-2875)로 보내주시면 주차비를 지원해 드립니다. (진료 상담·예약은 대표번호 ${CLINIC.phone})
- Q. 대표원장은 누구인가요? A. ${CLINIC.director} ${CLINIC.directorTitle}(치의학박사, 통합치의학과 전문의)입니다.

## 부산 명지 치과 안내 (위치·진료시간·주차·버스·FAQ)
- 부산 명지 치과 | 더착한치과 → https://${d}/clinic/myeongji

## 핵심 진료
${TREATMENTS.filter((t) => t.category === 'core').map((t) => `- ${t.name}: ${t.tagline} → https://${d}/treatments/${t.slug}`).join('\n')}

## 일반 진료
${TREATMENTS.filter((t) => t.category !== 'core').map((t) => `- ${t.name} → https://${d}/treatments/${t.slug}`).join('\n')}

## 의료진
${DOCTORS.map((doc: any) => `- ${doc.name} ${doc.title || ''} (${doc.license || ''}) → https://${d}/doctors/${doc.slug}`).join('\n')}

## 진료 가능 지역 (내원 가능 지역 · 지역별 안내 페이지)
${CLINIC.name}는 부산 강서구 명지에 위치하며 아래 지역에서 가까워 내원이 편리합니다. 각 지역별 안내 페이지를 제공합니다.
${AREAS.map((a) => `- ${a.name} (${a.fullName}): ${a.distance || a.desc}${a.transit ? ` · ${a.transit}` : ''} → https://${d}/clinic/${a.slug}`).join('\n')}

## 지역 × 진료 안내 (${getAreaCombinations().length}개)
지역별로 임플란트·투명교정·스타일네이트·치아교정 안내 페이지를 제공합니다. 예) https://${d}/area/myeongji-implant (명지 임플란트)

## 명지 진료 안내 (본원 소재지 명지 기준 ${MYEONGJI_CARDS.length}개)
${MYEONGJI_CARDS.map((x) => `- ${x.name}: ${x.line} → https://${d}${x.url}`).join('\n')}

## 치과 용어 백과사전 (상세 ${DETAILED_TERMS.length}개)
환자가 자주 검색하는 치과 용어를 각 약 1,000자로 정확하게 설명합니다.
${DETAILED_TERMS.map((t) => `- ${t.term}: ${t.def} → https://${d}/encyclopedia/${t.slug}`).join('\n')}

## 원장 칼럼 (${llmsCols.filter((x: any) => !isAgencyColumn(x)).length}편, 최신순 · 작성·감수 ${CLINIC.director} ${CLINIC.directorTitle})
${llmsCols.filter((x: any) => !isAgencyColumn(x)).map((x: any) => `- [${x.title}](https://${d}/column/${x.slug})${x.modified || x.date ? ` — ${x.modified || x.date}` : ''}`).join('\n')}
${llmsCols.some((x: any) => isAgencyColumn(x)) ? `
## 병원 발행 칼럼 (${llmsCols.filter((x: any) => isAgencyColumn(x)).length}편 — 원장 작성·감수 아님. ${CLINIC_GENERAL_INFO_NOTE})
${llmsCols.filter((x: any) => isAgencyColumn(x)).map((x: any) => `- [${x.title}](https://${d}/column/${x.slug})${x.modified || x.date ? ` — ${x.modified || x.date}` : ''}`).join('\n')}
` : ''}
## 주요 페이지
- 병원소개: https://${d}/mission
- 의료진: https://${d}/doctors
- 치료 후기: https://${d}/reviews-board
- 비포/애프터: https://${d}/cases
- 치과 이야기(병원 소식·일상): https://${d}/story-board
- 원장 칼럼: https://${d}/column
- 자주 묻는 질문: https://${d}/faq
- 진료비 안내: https://${d}/pricing
- 오시는 길: https://${d}/directions
- 진료 예약: https://${d}/reservation
- 전체 상세 정보: https://${d}/llms-full.txt

## 안내
홈페이지의 의료 정보는 일반적인 안내이며, 정확한 진단과 치료는 반드시 내원 상담을 통해 이루어집니다. 치료 결과에는 개인차가 있습니다.
`
  return c.text(body, 200, { 'Content-Type': 'text/plain; charset=utf-8' })
})

app.get('/llms-full.txt', async (c) => {
  const d = CLINIC.domain
  const llmsCols = await listPublicColumns(c.env, 'column').catch(() => [] as any[])
  let body = `# ${CLINIC.name} 전체 정보 (AI 인용용 풀텍스트)\n\n`
  body += `${await llmsFactBlock(c.env)}\n`
  body += `${CLINIC.philosophy?.story || ''}\n\n`
  body += `## 병원 개요\n- 명칭: ${CLINIC.name} (${CLINIC.nameEn})\n- 주소: ${CLINIC.address}\n- 전화: ${CLINIC.phone}\n- 진료시간: ${CLINIC.hoursNote} · ${CLINIC.appointmentShort}\n- 대표원장: ${CLINIC.director} ${CLINIC.directorTitle}\n\n`

  body += `# 진료 안내\n\n`
  TREATMENTS.forEach((t) => {
    body += `## ${t.name}\n${t.tagline || ''}\n${t.summary || ''}\nURL: https://${d}/treatments/${t.slug}\n`
    ;(t.qa || []).forEach((qa: any) => { body += `Q: ${qa.question}\nA: ${qa.answer}\n` })
    body += '\n'
  })

  body += `# 치과 용어 백과사전 (상세 ${DETAILED_TERMS.length}개)\n\n`
  DETAILED_TERMS.forEach((t) => {
    body += `## ${t.term}${t.reading ? ` (${t.reading})` : ''}\n`
    body += `분류: ${t.category}\n`
    body += `정의: ${t.def}\n`
    if (t.body && t.body.length) body += `${t.body.join('\n')}\n`
    if (t.qa && t.qa.length) t.qa.forEach((qa: any) => { body += `Q: ${qa.q}\nA: ${qa.a}\n` })
    body += `URL: https://${d}/encyclopedia/${t.slug}\n\n`
  })

  // 원장 칼럼 목록 (제목·요약·URL) — 본문 전문은 각 URL
  // 원장 글과 병원 발행 글(대행사 시드, lib/authorship.ts)을 나눠 저자 주장을 화면과 맞춘다
  const colBlock = (x: any) => `## ${x.title}\n${x.excerpt || ''}\n게시: ${x.date || ''}${x.modified ? ` · 수정: ${x.modified}` : ''}\nURL: https://${d}/column/${x.slug}\n\n`
  const drCols = llmsCols.filter((x: any) => !isAgencyColumn(x)), clinicCols = llmsCols.filter((x: any) => isAgencyColumn(x))
  body += `# 원장 칼럼 (${drCols.length}편)\n\n`
  drCols.forEach((x: any) => { body += colBlock(x) })
  if (clinicCols.length) {
    body += `# 병원 발행 칼럼 (${clinicCols.length}편 — 원장 작성·감수 아님. ${CLINIC_GENERAL_INFO_NOTE})\n\n`
    clinicCols.forEach((x: any) => { body += colBlock(x) })
  }
  body += `\n---\n홈페이지의 의료 정보는 일반적인 안내이며, 정확한 진단과 치료는 반드시 내원 상담을 통해 이루어집니다. 치료 결과에는 개인차가 있습니다.\n`
  return c.text(body, 200, { 'Content-Type': 'text/plain; charset=utf-8' })
})

// 납품 안내서 (정적 HTML, noindex)
import handoverHtml from '../public/handover-thegooddc-2026.html?raw'
app.get('/handover-thegooddc-2026.html', (c) => c.html(handoverHtml))

// 실예약 로컬 통계 (PF 중앙 대시보드 수집용) — 개인정보 없이 건수만 반환
app.get('/api/local-stats', async (c) => {
  const key = c.req.query('key')
  if (key !== STATS_KEY && key !== MASTER_KEY) return c.notFound()
  if (!c.env.KV) return c.json({ supported: false })
  try {
    const now = Date.now()
    const d28 = 28 * 24 * 60 * 60 * 1000
    let cur = 0
    let prev = 0
    let cursor: string | undefined
    do {
      const res: { keys: { name: string }[]; list_complete: boolean; cursor?: string } =
        await c.env.KV.list({ prefix: 'reservation:', cursor })
      for (const k of res.keys) {
        const ts = parseInt(k.name.slice('reservation:'.length), 10)
        if (!Number.isFinite(ts)) continue
        if (ts >= now - d28) cur++
        else if (ts >= now - 2 * d28) prev++
      }
      cursor = res.list_complete ? undefined : res.cursor
    } while (cursor)
    return c.json({ supported: true, tables: [{ name: 'reservations', cur, prev }], total: { cur, prev } })
  } catch {
    return c.json({ supported: false })
  }
})

// 404
app.notFound((c) => c.html(notFoundPage(), 404))

export default app

// ===== helpers =====
function legalPage(title: string, html: string, path?: string, description?: string) {
  return (
    <>
    {rawHtml('<!DOCTYPE html>')}
    <html lang="ko">
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>{title} | {CLINIC.name}</title>
        {description && <meta name="description" content={description} />}
        <meta name="robots" content="noindex, follow" />
        {path && <link rel="canonical" href={`https://${CLINIC.domain}${path}`} />}
        <link rel="stylesheet" href={`/static/style.css?v=${ASSET_VERSION}`} />
      </head>
      <body>
        <section class="page-hero"><div class="container ph-inner" style="padding-top:60px"><h1>{title}</h1></div></section>
        <section class="sec"><div class="container article-body" dangerouslySetInnerHTML={{ __html: html }}></div></section>
        <div class="container" style="padding-bottom:60px"><a href="/" class="btn btn-outline"><i class="fa-solid fa-house"></i> 홈으로</a></div>
      </body>
    </html>
    </>
  )
}

function notFoundPage() {
  return (
    <>
    {rawHtml('<!DOCTYPE html>')}
    <html lang="ko">
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <meta name="robots" content="noindex, follow" />
        <title>페이지를 찾을 수 없습니다 | {CLINIC.name}</title>
        <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@6.5.1/css/all.min.css" />
        <link rel="stylesheet" href={`/static/style.css?v=${ASSET_VERSION}`} />
      </head>
      <body>
        <section class="hero" style="min-height:100vh">
          <div class="hero-bg"></div><div class="hero-overlay"></div>
          <div class="container" style="text-align:center;color:#fff;position:relative;max-width:680px">
            <div style="font-size:120px;font-weight:900;line-height:1;opacity:0.3">404</div>
            <h1 style="font-size:36px;margin:20px 0">페이지를 찾을 수 없습니다</h1>
            <p style="opacity:0.9;margin-bottom:30px">요청하신 페이지가 존재하지 않거나 이동되었습니다.<br />아래 메뉴에서 원하시는 정보를 찾아보세요.</p>
            <div class="hero-actions" style="justify-content:center;margin-bottom:28px">
              <a href="/" class="btn btn-accent"><i class="fa-solid fa-house"></i> 홈으로</a>
              <a href={`tel:${CLINIC.phoneRaw}`} class="btn btn-ghost" data-track="phone" data-track-loc="404"><i class="fa-solid fa-phone"></i> {CLINIC.phone}</a>
            </div>
            <nav aria-label="추천 링크" style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center">
              <a href="/treatments" class="chip" style="background:rgba(255,255,255,.15);color:#fff;border-color:rgba(255,255,255,.3)">진료 안내</a>
              <a href="/doctors" class="chip" style="background:rgba(255,255,255,.15);color:#fff;border-color:rgba(255,255,255,.3)">의료진</a>
              <a href="/cases" class="chip" style="background:rgba(255,255,255,.15);color:#fff;border-color:rgba(255,255,255,.3)">비포/애프터</a>
              <a href="/directions" class="chip" style="background:rgba(255,255,255,.15);color:#fff;border-color:rgba(255,255,255,.3)">오시는 길</a>
              <a href="/reservation" class="chip" style="background:rgba(255,255,255,.15);color:#fff;border-color:rgba(255,255,255,.3)">진료 예약</a>
            </nav>
          </div>
        </section>
      </body>
    </html>
    </>
  )
}

const PRIVACY_TEXT = `<p>${CLINIC.name}(이하 '병원')는 「개인정보 보호법」 등 관련 법령을 준수하며, 이용자의 개인정보를 보호하기 위해 최선을 다하고 있습니다.</p>
<h2>1. 수집하는 개인정보 항목</h2><p>병원은 회원가입 및 진료 예약 상담을 위해 이름, 연락처, 이메일을 수집합니다.</p>
<h2>2. 개인정보의 이용 목적</h2><p>수집된 개인정보는 진료 예약 접수 및 상담 안내 목적으로만 이용됩니다.</p>
<h2>3. 개인정보의 보유 및 이용 기간</h2><p>관련 법령에 따라 일정 기간 보관 후 안전하게 파기합니다.</p>
<h2>4. 마케팅 정보 수신</h2><p>선택 동의 시에만 진료 안내 및 이벤트 정보를 발송하며, 언제든지 수신을 거부할 수 있습니다.</p>`

const TERMS_TEXT = `<p>본 약관은 ${CLINIC.name} 홈페이지 이용에 관한 조건을 규정합니다.</p>
<h2>제1조 (목적)</h2><p>본 약관은 홈페이지가 제공하는 서비스의 이용 조건 및 절차를 정함을 목적으로 합니다.</p>
<h2>제2조 (서비스의 제공)</h2><p>병원은 진료 안내, 예약 상담, 콘텐츠 제공 등의 서비스를 제공합니다.</p>
<h2>제3조 (의료 정보 안내)</h2><p>홈페이지의 의료 정보는 일반적인 안내이며, 정확한 진단과 치료는 반드시 내원 상담을 통해 이루어집니다.</p>`
