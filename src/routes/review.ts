// ============================================================
// 리뷰 안내 /review (2026-12-14, 황우석 원장 요청) — 진료받은 분이 QR 로 여는 한 장짜리 안내
// - 병원이 후기 문장을 만들어 주지 않는다. 떠올릴 질문만 보여 주고 글은 환자가 직접 쓴다
//   (구글은 특정 내용을 넣어 달라는 부탁을, 구글·네이버 모두 조작된 후기를 금지).
// - 별점을 묻거나 만족한 분만 리뷰로 보내는 갈림길을 넣지 않는다. 두 곳의 크기·순서 외 차이도 두지 않는다.
// - 적은 글은 그 휴대폰 화면에만 있다. 서버로 보내거나 저장하지 않고 측정·녹화 코드도 넣지 않는다.
// - 검색에 나올 이유가 없는 쪽이라 noindex.
// ============================================================
import { CLINIC } from '../data/clinic'
import { ASSET_VERSION } from '../lib/asset-version'

/** 구글 지도 「더착한치과」(thegooddc.kr·051-203-2875 로 등록된 곳)의 리뷰 쓰기 창 */
const GOOGLE_REVIEW = 'https://search.google.com/local/writereview?placeid=ChIJL-qWXofbaDURKewLs1WxcCc'
/** 네이버 플레이스 36398883 더착한치과의원의 방문자 리뷰 화면(「리뷰 쓰기」가 있는 곳) */
const NAVER_REVIEW = 'https://m.place.naver.com/hospital/36398883/review/visitor'

type Copy = {
  label: string; html: string; title: string; h1: [string, string]; lead: string[]
  ask: string; qs: [string, string, string, string]
  memo: string; memoHint: string; memoSafe: string; count: string
  go: string; google: string; googleNote: string; naver: string; naverNote: string
  copied: string; copyFail: string; care: string[]; home: string
}

const T: Record<string, Copy> = {
  ko: {
    label: '한국어', html: 'ko', title: '진료 후기 남기기',
    h1: ['오늘 진료,', '어떠셨나요?'],
    lead: ['좋았던 점도 아쉬웠던 점도', '편하게 적어 주세요.'],
    ask: '쓰기 전에 떠올려 보세요',
    qs: ['어떤 치료를 받으셨나요?', '오시기 전에 걱정한 점이 있었나요?', '설명과 치료 과정은 어땠나요?', '기억에 남거나 아쉬웠던 점은요?'],
    memo: '여기에 먼저 적어 보셔도 됩니다', memoHint: '겪으신 그대로, 짧게 쓰셔도 괜찮습니다.',
    memoSafe: '이 글은 지금 화면에만 있습니다.\n병원으로 전송되지 않습니다.', count: '자',
    go: '남길 곳을 골라 주세요',
    google: '구글에 남기기', googleNote: '구글 로그인이 필요합니다',
    naver: '네이버에 남기기', naverNote: '네이버 로그인과 방문 인증이 필요합니다',
    copied: '글을 복사했습니다. 열린 화면에 붙여 넣어 주세요.', copyFail: '글을 길게 눌러 복사한 뒤 붙여 넣어 주세요.',
    care: ['후기 작성은 선택입니다.', '이름이나 연락처 같은 개인정보는 적지 마세요.'], home: '홈페이지',
  },
  en: {
    label: 'EN', html: 'en', title: 'Leave a review',
    h1: ['How was', 'your visit?'],
    lead: ['Tell us what went well', 'and what could be better.'],
    ask: 'Before you write, think about',
    qs: ['What treatment did you have?', 'Was anything worrying you beforehand?', 'How were the explanation and the treatment?', 'What stood out, good or bad?'],
    memo: 'You can draft it here first', memoHint: 'In your own words. Short is fine.',
    memoSafe: 'This text stays on your screen.\nIt is not sent to the clinic.', count: 'characters',
    go: 'Choose where to post',
    google: 'Post on Google', googleNote: 'Google sign-in required',
    naver: 'Post on Naver', naverNote: 'Naver sign-in and proof of visit required',
    copied: 'Copied. Paste it on the page that opens.', copyFail: 'Press and hold your text to copy it, then paste.',
    care: ['Leaving a review is optional.', 'Please leave out names, phone numbers and other personal details.'], home: 'Website',
  },
  zh: {
    label: '中文', html: 'zh-Hans', title: '留下就诊评价',
    h1: ['今天的诊疗', '感觉如何？'],
    lead: ['满意的地方、不足的地方，', '都请随意写下来。'],
    ask: '动笔之前，可以先回想一下',
    qs: ['您接受了什么治疗？', '来之前有什么担心吗？', '说明和治疗过程怎么样？', '有什么印象深刻或觉得不足的地方？'],
    memo: '可以先在这里写下来', memoHint: '按您的实际经历写即可，简短也没关系。',
    memoSafe: '这段文字只保留在当前页面，\n不会发送给医院。', count: '字',
    go: '请选择发布的平台',
    google: '在 Google 发布', googleNote: '需要登录 Google',
    naver: '在 Naver 发布', naverNote: '需要登录 Naver 并验证就诊',
    copied: '已复制。请在打开的页面中粘贴。', copyFail: '请长按文字复制后再粘贴。',
    care: ['是否留下评价由您自愿决定。', '请不要写姓名、电话等个人信息。'], home: '官网',
  },
  ja: {
    label: '日本語', html: 'ja', title: '受診の感想を残す',
    h1: ['今日の診療は', 'いかがでしたか？'],
    lead: ['よかった点も、気になった点も、', 'そのままお書きください。'],
    ask: '書く前に、思い出してみてください',
    qs: ['どんな治療を受けましたか？', '来る前に心配だったことはありますか？', '説明や治療の流れはいかがでしたか？', '印象に残った点、気になった点は？'],
    memo: 'まずここに書いてみてもかまいません', memoHint: '感じたままで、短くても大丈夫です。',
    memoSafe: 'この文章は今の画面にだけ残ります。\n病院には送信されません。', count: '文字',
    go: '投稿先をお選びください',
    google: 'Google に投稿する', googleNote: 'Google へのログインが必要です',
    naver: 'Naver に投稿する', naverNote: 'Naver へのログインと来院の確認が必要です',
    copied: 'コピーしました。開いた画面に貼り付けてください。', copyFail: '文章を長押ししてコピーし、貼り付けてください。',
    care: ['感想の投稿は任意です。', 'お名前や電話番号などの個人情報は書かないでください。'], home: 'ホームページ',
  },
}

const e = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const arrow = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>'

const CSS = `
*,*::before,*::after{box-sizing:border-box}
:root{--ink:#0A2733;--ink2:#3F5A65;--line:#CFE2EB;--cy:#43C8F4;--tl:#0A6E93;--paper:#F2F9FC}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--cy);color:var(--ink);font-family:"Pretendard Variable",Pretendard,-apple-system,BlinkMacSystemFont,"Hiragino Sans","PingFang SC","Noto Sans CJK KR",system-ui,sans-serif;font-size:17px;line-height:1.6;word-break:keep-all;overflow-wrap:break-word;-webkit-font-smoothing:antialiased}
:lang(zh-Hans),:lang(ja){word-break:normal}
html[lang=zh-Hans] body{font-family:"PingFang SC","Microsoft YaHei","Noto Sans SC","Noto Sans CJK SC",system-ui,sans-serif}
html[lang=ja] body{font-family:"Hiragino Sans","Hiragino Kaku Gothic ProN","Yu Gothic",Meiryo,"Noto Sans JP","Noto Sans CJK JP",system-ui,sans-serif}
h1,h2,p,ol{margin:0;padding:0}ol{list-style:none}a{color:inherit}
:focus-visible{outline:3px solid var(--ink);outline-offset:3px}
.pg{min-height:100vh;min-height:100dvh;display:grid;grid-template-rows:auto 1fr}
.top{padding:18px 20px 30px;max-width:1220px;width:100%;margin:0 auto}
.bar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.logo{display:inline-flex;background:#fff;border-radius:12px;padding:8px 12px}
.logo img{display:block;height:25px;width:auto}
.lang{display:flex;gap:2px;background:rgba(255,255,255,.34);border-radius:999px;padding:3px}
.lang a{display:flex;align-items:center;min-height:40px;padding:0 10px;border-radius:999px;font-size:14px;font-weight:600;text-decoration:none;white-space:nowrap}
.lang a[aria-current]{background:var(--ink);color:#fff}
h1{margin-top:34px;font-size:clamp(2.55rem,11.6vw,5.6rem);line-height:1.1;letter-spacing:-.05em;font-weight:800}
:lang(en) h1{letter-spacing:-.045em}
:lang(zh-Hans) h1,:lang(ja) h1{font-size:clamp(2rem,9vw,4.4rem);letter-spacing:-.02em;line-height:1.2}
h1 span,.lead span{display:block}
.lead{margin-top:14px;font-size:clamp(1.06rem,4.5vw,1.3rem);font-weight:600;line-height:1.5}
.sheet{background:#fff;border-radius:28px 28px 0 0;padding:30px 20px calc(34px + env(safe-area-inset-bottom))}
.in{max-width:1140px;margin:0 auto;display:grid;gap:30px}
h2,.memo label{display:block;font-size:1.12rem;font-weight:700;letter-spacing:-.02em;line-height:1.4}
.qs{margin-top:10px}
.qs li{padding:13px 0;border-bottom:1px solid var(--line);font-size:1.06rem;font-weight:500;line-height:1.45}
.qs li:last-child{border-bottom:0}
.memo textarea{display:block;width:100%;margin-top:12px;min-height:148px;resize:vertical;border:2px solid var(--line);border-radius:16px;padding:14px 16px;background:var(--paper);color:var(--ink);font:inherit;font-size:17px;line-height:1.65}
.memo textarea:focus{outline:0;border-color:var(--tl);background:#fff}
.memo textarea::placeholder{color:#5B7480;opacity:1}
.row{display:flex;justify-content:space-between;gap:14px;margin-top:8px;font-size:14px;color:var(--ink2);line-height:1.5}
#safe,.lead,.care span{text-wrap:balance}
.row b{font-weight:600;white-space:nowrap;font-variant-numeric:tabular-nums}
.go{display:grid;gap:10px;margin-top:12px}
.go a{display:grid;grid-template-columns:1fr auto;align-items:center;gap:2px 14px;min-height:78px;padding:14px 20px;border-radius:18px;background:var(--ink);color:#fff;text-decoration:none;transition:background .2s}
.go a:hover{background:var(--tl)}
.go strong{font-size:1.18rem;font-weight:700;letter-spacing:-.02em;line-height:1.35}
.go small{grid-column:1;font-size:14px;color:#CDEAF5;line-height:1.4}
.go svg{grid-row:1/3;grid-column:2;width:26px;height:26px}
.care{font-size:14px;color:var(--ink2);line-height:1.6}.care span{display:block}
.foot{display:flex;flex-wrap:wrap;align-items:center;gap:4px 16px;padding-top:18px;border-top:1px solid var(--line);font-size:14px;color:var(--ink2)}
.foot a{display:inline-flex;align-items:center;min-height:32px;font-weight:600;color:var(--tl)}
.toast{position:fixed;left:50%;bottom:calc(20px + env(safe-area-inset-bottom));z-index:9;width:min(92vw,430px);transform:translate(-50%,24px);opacity:0;visibility:hidden;background:var(--ink);color:#fff;border:2px solid var(--cy);border-radius:16px;padding:14px 18px;font-weight:600;line-height:1.45;transition:transform .25s,opacity .25s,visibility .25s}
.toast.on{transform:translate(-50%,0);opacity:1;visibility:visible}
@media(min-width:900px){
 .top{padding:26px 40px 54px}.logo img{height:32px}h1{margin-top:56px}
 .hd{display:flex;align-items:flex-end;justify-content:space-between;gap:40px}.lead{margin:0 0 12px;text-align:left}
 .sheet{border-radius:40px 40px 0 0;padding:56px 40px 48px}
 .in{grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:40px 72px}
 .memo textarea{min-height:196px}.go{grid-template-columns:1fr 1fr;gap:14px}.go a{min-height:96px;align-content:center}
 .wide{grid-column:1/-1}
}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
`

const JS = `(function(){var t=document.getElementById('memo'),n=document.getElementById('cnt'),m=document.getElementById('toast'),h;
function say(s){m.textContent=s;m.classList.add('on');clearTimeout(h);h=setTimeout(function(){m.classList.remove('on')},4200)}
function old(){t.focus();t.select();try{return document.execCommand('copy')}catch(e){return false}}
t.addEventListener('input',function(){n.textContent=t.value.trim().length});
document.querySelectorAll('[data-go]').forEach(function(a){a.addEventListener('click',function(){var v=t.value.trim();if(!v)return;
var ok=function(){say(m.dataset.ok)},no=function(){say(m.dataset.no)};
if(navigator.clipboard&&window.isSecureContext)navigator.clipboard.writeText(v).then(ok,function(){old()?ok():no()});else old()?ok():no()})})})();`

export function reviewPage(langParam?: string): string {
  const lang = langParam && Object.prototype.hasOwnProperty.call(T, langParam) ? langParam : 'ko'
  const t = T[lang]
  const name = lang === 'ko' ? CLINIC.name : CLINIC.nameEn
  const langs = Object.entries(T).map(([k, v]) => `<a href="${k === 'ko' ? '/review' : `/review?lang=${k}`}" lang="${v.html}"${k === 'en' ? ' aria-label="English"' : ''}${k === lang ? ' aria-current="page"' : ''}>${v.label}</a>`).join('')
  const go = (key: 'google' | 'naver', href: string) => `<a data-go="${key}" href="${e(href)}" target="_blank" rel="noopener noreferrer"><strong>${e(t[key])}</strong><small>${e(key === 'google' ? t.googleNote : t.naverNote)}</small>${arrow}</a>`
  return `<!DOCTYPE html>
<html lang="${t.html}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${e(t.title)} | ${e(name)}</title><meta name="robots" content="noindex, nofollow"><meta name="theme-color" content="#43C8F4">
<link rel="icon" href="/favicon.ico?v=fav20261014" sizes="any"><link rel="apple-touch-icon" href="/apple-touch-icon.png?v=fav20261014">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css">
<style>${CSS}</style></head>
<body><div class="pg">
<header class="top"><div class="bar"><a class="logo" href="/" aria-label="${e(name)} ${e(t.home)}"><img src="/static/logo-full@2x.png?v=${ASSET_VERSION}" alt="${e(name)}" height="26"></a><nav class="lang" aria-label="Language">${langs}</nav></div>
<div class="hd"><h1>${t.h1.map((s) => `<span>${e(s)}</span>`).join(' ')}</h1><p class="lead">${t.lead.map((s) => `<span>${e(s)}</span>`).join(' ')}</p></div></header>
<main class="sheet"><div class="in">
<section><h2>${e(t.ask)}</h2><ol class="qs">${t.qs.map((q) => `<li>${e(q)}</li>`).join('')}</ol></section>
<section class="memo"><label for="memo">${e(t.memo)}</label><textarea id="memo" maxlength="3000" autocomplete="off" placeholder="${e(t.memoHint)}" aria-describedby="safe"></textarea><div class="row"><span id="safe">${e(t.memoSafe).split('\n').join('<br>')}</span><b><span id="cnt">0</span> ${e(t.count)}</b></div></section>
<section class="wide"><h2>${e(t.go)}</h2><div class="go">${go('google', GOOGLE_REVIEW)}${go('naver', NAVER_REVIEW)}</div></section>
<p class="care wide">${t.care.map((s) => `<span>${e(s)}</span>`).join(' ')}</p>
<footer class="foot wide"><span>${e(name)}</span><a href="tel:${CLINIC.phoneRaw}">${CLINIC.phone}</a><a href="/">${e(t.home)}</a></footer>
</div></main></div>
<div class="toast" id="toast" role="status" aria-live="polite" data-ok="${e(t.copied)}" data-no="${e(t.copyFail)}"></div>
<script>${JS}</script></body></html>`
}
