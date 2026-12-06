import type { FC, PropsWithChildren } from 'hono/jsx'
import { raw } from 'hono/html'
import { CLINIC } from '../data/clinic'
import { CORE_TREATMENTS, GENERAL_TREATMENTS } from '../data/treatments'
import { AREAS } from '../data/areas'
import { canonical, medicalClinicSchema, webSiteSchema } from '../lib/seo'
import { ASSET_VERSION } from '../lib/asset-version'
import { getActiveSettings } from '../lib/runtime-settings'
import { HUB_PATH, HUB_ANCHOR } from '../lib/hub-link'
import { ImmersiveHead, ImmersiveScripts } from '../lib/immersive'

interface LayoutProps {
  title: string
  description: string
  path: string
  keywords?: string[]
  ogImage?: string
  ogImageAlt?: string // og:image:alt (없으면 title)
  schemas?: object[]
  ogType?: string
  noindex?: boolean // true면 robots noindex,follow (thin 페이지 등 — 링크는 따라가되 색인 제외)
  article?: { published?: string; modified?: string; section?: string; author?: string } // og:type=article 메타
  immersive?: boolean // 메인 홈 스크롤 몰입 연출 (GSAP·Lenis) — 홈에서만 true
  bare?: boolean // 새 홈(2026-11-23): 공통 스타일·머리·바닥 없이 head 메타·스키마·측정만 쓰고 본문은 children 이 전부 그린다
  headExtra?: any // bare 모드에서 스타일시트 자리에 넣을 요소
}

const FA = 'https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@6.5.1/css/all.min.css'
const PRETENDARD_SUBSET = 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css'
const PRETENDARD = 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable.min.css'

// ============================================================
// Analytics — GA4 + GTM + 검색엔진 소유확인 (ID 있을 때만 렌더)
// • Google Consent Mode v2: 기본 denied → 의료 개인정보·법규 안전 (페이지 조회/익명 통계는 측정 가능)
// • dataLayer/gtag 부트스트랩 → app.js의 전환 이벤트(전화·예약·카카오·길찾기)가 자동 수집됨
// • 빈 ID면 아무 스크립트도 출력 안 함 → 성능·프라이버시 무영향
// ============================================================
const Analytics: FC = () => {
  const { ga4, gtm, naverVerify, googleVerify, bingVerify } = getActiveSettings()
  const useGtm = !!gtm
  const useGa4 = !!ga4

  // Consent Mode v2 + dataLayer 부트스트랩 (GA4/GTM 공통 선행)
  const bootstrap = useGa4 || useGtm
    ? `window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);} 
gtag('consent','default',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'granted',wait_for_update:500});
gtag('js',new Date());`
    : ''

  return (
    <>
      {/* 검색엔진 사이트 소유확인 (있을 때만) */}
      {naverVerify && <meta name="naver-site-verification" content={naverVerify} />}
      {googleVerify && <meta name="google-site-verification" content={googleVerify} />}
      {bingVerify && <meta name="msvalidate.01" content={bingVerify} />}

      {/* Consent Mode v2 + dataLayer 선행 부트스트랩 */}
      {bootstrap && <script dangerouslySetInnerHTML={{ __html: bootstrap }} />}

      {/* GA4 (gtag.js) */}
      {useGa4 && (
        <>
          <script async src={`https://www.googletagmanager.com/gtag/js?id=${ga4}`}></script>
          <script
            dangerouslySetInnerHTML={{
              __html: `gtag('config','${ga4}',{anonymize_ip:true,send_page_view:true});`,
            }}
          />
        </>
      )}

      {/* PF 1st-party 비콘 */}
      <script defer src="https://pf-dashboard-2nt.pages.dev/beacon.js"></script>

      {/* GTM 컨테이너 (GA4와 병행 가능하나 보통 택1 권장) */}
      {useGtm && (
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','${gtm}');`,
          }}
        />
      )}
    </>
  )
}

// GTM noscript (body 최상단용 — JS 비활성 환경 fallback)
const GtmNoscript: FC = () => {
  const { gtm } = getActiveSettings()
  if (!gtm) return null
  return (
    <noscript
      dangerouslySetInnerHTML={{
        __html: `<iframe src="https://www.googletagmanager.com/ns.html?id=${gtm}" height="0" width="0" style="display:none;visibility:hidden"></iframe>`,
      }}
    />
  )
}

export const Layout: FC<PropsWithChildren<LayoutProps>> = (props) => {
  const { title, description, path, keywords, ogImage, ogImageAlt, schemas = [], ogType = 'website', noindex = false, article, immersive = false, bare = false, headExtra, children } = props
  const url = canonical(path)
  const isAdminPath = (path || '').startsWith('/admin')
  const img = ogImage
    ? (/^https?:\/\//.test(ogImage) ? ogImage : canonical(ogImage))
    : canonical('/images/og-default.jpg')
  // 전역 기반 스키마: WebSite(SearchAction) + MedicalClinic(NAP·@id 정의)
  // 병원 엔티티는 #medicalclinic 하나 (별도 #dentist·#organization 노드 제거, 2026-09-29)
  const allSchemas = [webSiteSchema(), medicalClinicSchema(), ...schemas]

  // 표준 모드(<!DOCTYPE html>) — 2026-10-31부터. 이전엔 호환(quirks) 모드로 렌더됐다
  return (
    <>
    {raw('<!DOCTYPE html>')}
    <html lang="ko">
      <head>
        <meta charset="UTF-8" />
        {/* 분석·추적 — 가능한 한 head 상단에서 부팅 (검색엔진 인증 메타 포함) */}
        <Analytics />
        <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0" />
        <title>{title}</title>
        <meta name="description" content={description} />
        {keywords && keywords.length > 0 && <meta name="keywords" content={keywords.join(', ')} />}
        <link rel="canonical" href={url} />
        <link rel="alternate" type="application/rss+xml" title="더착한치과 칼럼 RSS" href={`https://${CLINIC.domain}/rss.xml`} />
        {noindex
          ? <meta name="robots" content="noindex, follow" />
          : <meta name="robots" content="index, follow, max-image-preview:large" />}
        <meta name="author" content={CLINIC.name} />

        {/* Open Graph */}
        <meta property="og:type" content={ogType} />
        <meta property="og:site_name" content={CLINIC.name} />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={description} />
        <meta property="og:url" content={url} />
        <meta property="og:image" content={img} />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta property="og:image:alt" content={ogImageAlt || title} />
        <meta property="og:locale" content="ko_KR" />
        {article?.published && <meta property="article:published_time" content={article.published} />}
        {article?.modified && <meta property="article:modified_time" content={article.modified} />}
        {article?.author && <meta property="article:author" content={article.author} />}
        {article?.section && <meta property="article:section" content={article.section} />}

        {/* Twitter */}
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={title} />
        <meta name="twitter:description" content={description} />
        <meta name="twitter:image" content={img} />

        {/* Favicon / Touch icons */}
        <link rel="icon" href="/favicon.ico?v=fav20261014" sizes="any" />
        <link rel="icon" type="image/png" sizes="48x48" href="/favicon-48.png?v=fav20261014" />
        <link rel="icon" type="image/png" sizes="96x96" href="/favicon-96.png?v=fav20261014" />
        <link rel="icon" type="image/png" sizes="192x192" href="/favicon-192.png?v=fav20261014" />
        <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png?v=fav20261014" />
        <meta name="theme-color" content="#1E6FB8" />
        {/* PWA: 홈 화면 설치 */}
        <link rel="manifest" href="/manifest.webmanifest" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <meta name="apple-mobile-web-app-title" content="더착한치과" />

        {/* Fonts & Icons */}
        <link rel="preconnect" href="https://cdn.jsdelivr.net" crossorigin="anonymous" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="anonymous" />
        {bare ? (
          <>
            <link rel="stylesheet" href={PRETENDARD_SUBSET} />
            {headExtra}
          </>
        ) : (
          <>
            <link rel="stylesheet" href={PRETENDARD} />
            {/* Editorial serif pairing — Newsreader (Latin) + Nanum Myeongjo (Korean) — 비차단 로드 */}
            <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;0,6..72,600;1,6..72,400;1,6..72,500&family=Nanum+Myeongjo:wght@400;700;800&display=swap" media="print" onload="this.media='all'" />
            <noscript><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;0,6..72,600;1,6..72,400;1,6..72,500&family=Nanum+Myeongjo:wght@400;700;800&display=swap" /></noscript>
            {/* Font Awesome 아이콘 — 비차단 로드 */}
            <link rel="stylesheet" href={FA} media="print" onload="this.media='all'" />
            <noscript><link rel="stylesheet" href={FA} /></noscript>
            <link rel="stylesheet" href={`/static/style.css?v=${ASSET_VERSION}`} />
          </>
        )}
        {immersive && !bare && <ImmersiveHead />}
        {/* Microsoft Clarity — 스타일시트 다음에 둔다(인라인 스크립트가 CSS 로드를 기다림).
            표준 모드에서 Clarity 가 CSS 적용 전 레이아웃을 읽으면 첫 화면 CLS ~0.29 가 잡혔다 (2026-10-31) */}
        {/* 관리자 화면(/admin 으로 시작, 로그인 화면 포함)에는 Clarity 를 넣지 않는다 — 상담·예약 화면 녹화 방지(2026-12-06).
            서버에서 빼고, 브라우저에서도 경로를 한 번 더 확인한다. */}
        {!isAdminPath && <script dangerouslySetInnerHTML={{ __html: 'location.pathname.indexOf("/admin")!==0&&(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script","yc84cnr6dd");' }} />}

        {/* JSON-LD */}
        {allSchemas.map((s) => (
          <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(s).replace(/</g, '\\u003c') }} />
        ))}
      </head>
      <body>
        <GtmNoscript />
        {bare ? children : (
          <>
        <a href="#main" class="skip-link">본문 바로가기</a>
        {/* 2026: scroll-driven reading progress (pure CSS animation-timeline: scroll) */}
        <div class="scroll-progress" aria-hidden="true"></div>
        <Header />
        <MobileDrawer />
        <main id="main" tabindex={-1}>{children}</main>
        <Footer path={path} />
        <FloatingCTA />
        <script src={`/static/app.js?v=${ASSET_VERSION}`} defer></script>
        {immersive && <ImmersiveScripts />}
          </>
        )}
      </body>
    </html>
    </>
  )
}

const Header: FC = () => (
  <header class="site-header">
    <div class="bar">
      <a href="/" class="brand" aria-label={`${CLINIC.name} 홈`}>
        <img class="logo-img logo-full-img" src={`/static/logo-full.png?v=${ASSET_VERSION}`} srcset={`/static/logo-full.png?v=${ASSET_VERSION} 1x, /static/logo-full@2x.png?v=${ASSET_VERSION} 2x`} width="129" height="40" alt={CLINIC.name} fetchpriority="high" decoding="async" />
      </a>
      <nav aria-label="주 메뉴">
        <ul class="nav-top">
          <li><a href="/mission">병원소개</a></li>
          <li><a href="/doctors">의료진</a></li>
          <li>
            <a href="/treatments">진료안내 <i class="fa-solid fa-chevron-down"></i></a>
            <div class="mega mega-wide">
              {[...CORE_TREATMENTS, ...GENERAL_TREATMENTS].map((t) => (
                <a href={`/treatments/${t.slug}`}>
                  <i class={`fa-solid fa-${t.icon}`}></i>
                  <span>{t.shortName}</span>
                </a>
              ))}
            </div>
          </li>
          <li>
            <a href="/cases">콘텐츠 <i class="fa-solid fa-chevron-down"></i></a>
            <div class="mega">
              <a href="/reviews-board"><i class="fa-solid fa-comment-dots"></i><span>치료 후기</span></a>
              <a href="/cases"><i class="fa-solid fa-images"></i><span>비포 / 애프터</span></a>
              <a href="/story-board"><i class="fa-solid fa-heart"></i><span>치과 이야기</span></a>
              <a href="/column"><i class="fa-solid fa-pen-nib"></i><span>원장 칼럼</span></a>
              <a href="/encyclopedia"><i class="fa-solid fa-book"></i><span>치과 백과사전</span></a>
            </div>
          </li>
          <li>
            <a href="/directions">안내 <i class="fa-solid fa-chevron-down"></i></a>
            <div class="mega">
              <a href="/directions"><i class="fa-solid fa-location-dot"></i><span>오시는 길 · 진료시간</span></a>
              <a href="/pricing"><i class="fa-solid fa-won-sign"></i><span>비용 안내</span></a>
              <a href="/faq"><i class="fa-solid fa-circle-question"></i><span>자주 묻는 질문</span></a>
              <a href="/notice"><i class="fa-solid fa-bullhorn"></i><span>공지사항</span></a>
            </div>
          </li>
        </ul>
      </nav>
      <div class="header-cta">
        <span class="clinic-status" id="clinic-status" data-clinic-status hidden>
          <span class="cs-dot"></span>
          <span class="cs-text"></span>
        </span>
        <a href={`tel:${CLINIC.phoneRaw}`} class="header-phone" data-track="phone" data-track-loc="header">
          <span class="lbl">상담·예약</span>
          <span class="num">{CLINIC.phone}</span>
        </a>
        <a href="/auth/login" class="header-login" data-track="login" data-track-loc="header"><i class="fa-regular fa-circle-user"></i> <span>로그인·가입</span></a>
        <a href="/reservation" class="btn btn-gold btn-nav" data-track="reservation" data-track-loc="header"><i class="fa-solid fa-calendar-check"></i> 예약</a>
        <button class="nav-toggle" aria-label="메뉴 열기"><i class="fa-solid fa-bars"></i></button>
      </div>
    </div>
  </header>
)

const MobileDrawer: FC = () => (
  <>
    <div class="drawer-backdrop" aria-hidden="true"></div>
    <aside class="drawer" aria-hidden="true">
      <div class="drawer-head">
        <a href="/" class="brand"><img class="logo-img logo-full-img" src={`/static/logo-full.png?v=${ASSET_VERSION}`} srcset={`/static/logo-full.png?v=${ASSET_VERSION} 1x, /static/logo-full@2x.png?v=${ASSET_VERSION} 2x`} width="129" height="40" alt={CLINIC.name} /></a>
        <button class="drawer-close" aria-label="메뉴 닫기"><i class="fa-solid fa-xmark"></i></button>
      </div>
      <nav>
        <a href="/mission">병원소개</a>
        <a href="/doctors">의료진</a>
        <a href="/treatments">진료안내</a>
        <div class="dsub">
          {[...CORE_TREATMENTS, ...GENERAL_TREATMENTS].map((t) => <a href={`/treatments/${t.slug}`}>{t.shortName}</a>)}
        </div>
        <a href="/reviews-board">치료 후기</a>
        <a href="/cases">비포 / 애프터</a>
        <a href="/story-board">치과 이야기</a>
        <a href="/column">원장 칼럼</a>
        <a href="/encyclopedia">치과 백과사전</a>
        <a href="/directions">오시는 길 · 진료시간</a>
        <a href="/pricing">비용 안내</a>
        <a href="/faq">자주 묻는 질문</a>
      </nav>
      <div class="drawer-foot">
        <a href="/reservation" class="btn btn-gold" data-track="reservation" data-track-loc="drawer"><i class="fa-solid fa-calendar-check"></i> 진료 예약</a>
        <a href={`tel:${CLINIC.phoneRaw}`} class="btn btn-ghost" data-track="phone" data-track-loc="drawer"><i class="fa-solid fa-phone"></i> {CLINIC.phone}</a>
        <div class="drawer-auth">
          <a href="/auth/login" data-track="login" data-track-loc="drawer"><i class="fa-regular fa-circle-user"></i> 로그인</a>
          <span class="sep">·</span>
          <a href="/auth/register" data-track="register" data-track-loc="drawer">회원가입</a>
        </div>
      </div>
    </aside>
  </>
)

const Footer: FC<{ path?: string }> = ({ path }) => (
  <footer class="site-footer">
    <div class="container">
      <div class="footer-top">
        <div class="footer-brand">
          <a href="/" class="brand"><img class="logo-img" src={`/static/logo-full.png?v=${ASSET_VERSION}`} srcset={`/static/logo-full.png?v=${ASSET_VERSION} 1x, /static/logo-full@2x.png?v=${ASSET_VERSION} 2x`} height="42" alt={CLINIC.name} /></a>
          <p>{CLINIC.brandSlogan}</p>
          <p style="opacity:.7;font-size:13px">{CLINIC.address}</p>
          <div class="footer-social">
            <a href={`tel:${CLINIC.phoneRaw}`} aria-label="전화" data-track="phone" data-track-loc="footer"><i class="fa-solid fa-phone"></i></a>
            <a href="/directions" aria-label="오시는 길" data-track="directions" data-track-loc="footer"><i class="fa-solid fa-location-dot"></i></a>
            <a href="/reservation" aria-label="예약" data-track="reservation" data-track-loc="footer"><i class="fa-regular fa-calendar-check"></i></a>
            {CLINIC.sns.instagram && <a href={CLINIC.sns.instagram} target="_blank" rel="noopener" aria-label="인스타그램"><i class="fa-brands fa-instagram"></i></a>}
            {CLINIC.sns.youtube && <a href={CLINIC.sns.youtube} target="_blank" rel="noopener" aria-label="유튜브"><i class="fa-brands fa-youtube"></i></a>}
            {CLINIC.sns.blog && <a href={CLINIC.sns.blog} target="_blank" rel="noopener" aria-label="블로그"><i class="fa-solid fa-blog"></i></a>}
            {CLINIC.sns.kakao && <a href={CLINIC.sns.kakao} target="_blank" rel="noopener" aria-label="카카오톡 채널" data-track="kakao" data-track-loc="footer"><i class="fa-solid fa-comment"></i></a>}
          </div>
        </div>
        <div class="footer-col">
          <p class="footer-h">진료안내</p>
          {CORE_TREATMENTS.map((t) => <a href={`/treatments/${t.slug}`}>{t.shortName}</a>)}
          <a href="/treatments">전체 진료보기</a>
        </div>
        <div class="footer-col">
          <p class="footer-h">병원안내</p>
          <a href="/mission">병원소개</a>
          <a href="/doctors">의료진</a>
          <a href="/reviews-board">치료 후기</a>
          <a href="/cases">비포/애프터</a>
          <a href="/story-board">치과 이야기</a>
          <a href="/directions">오시는 길</a>
        </div>
        <div class="footer-col">
          <p class="footer-h">고객지원</p>
          <a href="/reservation">진료예약</a>
          <a href="/faq">자주 묻는 질문</a>
          <a href="/pricing">비용 안내</a>
          <a href="/notice">공지사항</a>
          <a href="/encyclopedia">치과 백과사전</a>
        </div>
        <div class="footer-col">
          <p class="footer-h">지역 안내</p>
          {/* 명지 = "부산 명지 치과" 허브 → 대표 키워드 앵커 (허브 자신에서는 자기 링크 대신 텍스트) */}
          {AREAS.slice(0, 8).map((a) => a.slug === 'myeongji'
            ? (path === HUB_PATH ? <span>{HUB_ANCHOR}</span> : <a href={HUB_PATH}>{HUB_ANCHOR}</a>)
            : <a href={`/clinic/${a.slug}`}>{a.name} 치과</a>)}
        </div>
      </div>
      <div class="footer-bottom">
        <div>
          상호: {CLINIC.businessName} &nbsp;|&nbsp; 대표자: {CLINIC.director}
          {CLINIC.businessRegNo && <> &nbsp;|&nbsp; 사업자등록번호: {CLINIC.businessRegNo}</>}
          &nbsp;|&nbsp; 대표전화: {CLINIC.phone}
          {CLINIC.fax && <> &nbsp;|&nbsp; 팩스: {CLINIC.fax}</>}
          &nbsp;|&nbsp; 개원: {CLINIC.openedYear}년
          <br />주소: {CLINIC.address} &nbsp;|&nbsp; 개인정보보호책임자: {CLINIC.privacyOfficer}
        </div>
        <div class="links">
          <a href="/privacy">개인정보처리방침</a>
          <a href="/terms">이용약관</a>
          <a href="/sitemap.xml">사이트맵</a>
        </div>
      </div>
      <p class="footer-disclaimer">
        ※ 본 홈페이지의 의료 정보는 일반적인 안내이며, 진료 효과 및 부작용은 환자 개인의 상태에 따라 다를 수 있습니다.
        정확한 진단과 치료 계획은 반드시 내원하여 의료진과 상담하시기 바랍니다. 비급여 진료비용은 병원 내 게시 및 상담 시 안내해 드립니다.
        본 사이트는 의료법 및 의료광고 사전심의 관련 규정을 준수합니다. © {new Date().getFullYear()} {CLINIC.name}. All rights reserved.
      </p>
    </div>
  </footer>
)

const FloatingCTA: FC = () => (
  <div class="floating-cta" role="navigation" aria-label="빠른 상담">
    {CLINIC.sns.kakao && <a href={CLINIC.sns.kakao} target="_blank" rel="noopener" class="kakao" aria-label="카카오톡 상담" data-track="kakao" data-track-loc="float"><i class="fa-solid fa-comment"></i></a>}
    <a href={`tel:${CLINIC.phoneRaw}`} class="call" aria-label="전화 상담" data-track="phone" data-track-loc="float"><i class="fa-solid fa-phone"></i><span>전화상담</span></a>
    <a href="/reservation" class="book" aria-label="진료 예약" data-track="reservation" data-track-loc="float"><i class="fa-regular fa-calendar-check"></i><span>예약하기</span></a>
  </div>
)
