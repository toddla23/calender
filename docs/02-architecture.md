# 02. 아키텍처

## 전체 구조

```
윈도우 앱 / 휴대폰 ──HTTPS·WebSocket──▶ Tailscale Funnel ──▶ 서버(127.0.0.1:3000) ──▶ MariaDB(127.0.0.1:3306)
```

### 편집 한 번의 흐름

1. 칸을 고치면 클라이언트가 `{opId, date, baseVersion, 새 내용}`을 디스크 큐(IndexedDB / 파일)에 먼저 저장한다
2. `POST /api/sync/push`로 보낸다
3. 서버가 그 사용자의 `users` 행을 잠그고 반영(또는 충돌 병합)한 뒤 그 사용자의 `seq`를 발급하고, 이력을 남긴다
4. 서버가 WebSocket으로 같은 사용자의 다른 기기에 `{type:'note', seq, note}`를 보낸다
5. 응답을 받은 클라이언트는 큐에서 그 op를 지운다

자세한 규칙은 03-protocol.

## 레포 구조

```
server/            Fastify + mysql2 (TypeScript). esbuild 로 단일 파일 번들 → Docker
  migrations/      postgrator SQL 마이그레이션 (시작 시 자동 적용)
  src/sync.ts      op 적용·충돌 병합·이력·since 조회·저장 용량
  src/users.ts     사용자 만들기·기존 달력 넘겨받기·계정 삭제
  src/auth.ts      Google OAuth(PKCE), 기기 토큰, 로그인 시도 제한, op 속도 제한, X-Forwarded-For
  src/pages.ts     공개 페이지: 소개(/about)·이용약관(/terms)·공통 레이아웃
  src/admin.ts     관리자 통계 (/api/admin/stats)
  src/privacy.ts   개인정보처리방침 (/privacy)
  src/backup.ts    매일 mariadb-dump 백업
web/               바닐라 TypeScript + Vite. PWA 와 Tauri 가 같은 코드를 씀
  admin.html, src/admin.ts  관리자 화면 (/admin, 달력과 별도 번들, 오프라인 캐시에 넣지 않음)
  src/sync/engine.ts  오프라인 큐 + 캐시 + WebSocket 재연결 (DOM 없음, Node 테스트 가능)
desktop/src-tauri/ Tauri v2 (Rust): 바탕화면 부착(Win32), 트레이, 자동 실행, 파일 저장소, DPAPI
android/           TWA 앱 (패키지 io.github.toddla23.batangcalendar)
  app/src/main/java/…/widget/  홈 화면 위젯 2종 (Java RemoteViews, D-023): 월 달력·다가오는 메모, 연결(PKCE)·갱신·캐시
data/holidays-kr.json  2025~2030 공휴일
```

## 기술 스택

| 부분 | 선택 | 이유 |
|---|---|---|
| 서버 | Node.js + Fastify | 메모리가 적게 들고, ARM64에서 네이티브 모듈 없이 돈다. esbuild로 의존성까지 한 파일로 묶어 `node_modules` 없이 배포한다 (D-005) |
| DB | MariaDB (파이에 설치된 것) | utf8mb4 |
| 프론트엔드 | 바닐라 TS + Vite | 달을 바꿀 때만 42칸을 만들고, 이후에는 바뀐 칸만 다시 그린다 (D-006) |
| 데스크톱 | Tauri v2 | 시스템 WebView2를 써서 설치 파일이 작다 (D-007) |
| Android | TWA | 웹앱과 같은 화면, 서버를 업데이트하면 앱도 바뀐다 (D-008) |

## DB 스키마 (utf8mb4)

| 표 | 용도 |
|---|---|
| `users` | 사용자(이메일), 마지막 변경 번호 `last_seq`, 저장 용량 `note_bytes`·`history_bytes`. 모든 쓰기 트랜잭션이 자기 행을 잠가 사용자별로 직렬화 → `seq` 순서와 커밋 순서가 같아서 `since` 조회에서 빠지는 변경이 없음 (D-016) |
| `notes` | `(user_id, date)`별 현재 내용·색·`version`·충돌 표시 |
| `changes` | `(user_id, seq)`. 날짜별 마지막 변경 번호만 남김. `since=` 조회와 실시간 이벤트 순서의 기준 |
| `note_history` | 사용자·날짜 칸별 이력 (최근 `HISTORY_KEEP`개, 기본 100, D-010. 관리자가 아니면 용량 한도도, D-018) |
| `applied_ops` | 처리한 `opId`·사용자·응답. 재전송된 op 는 저장된 응답을 그대로 돌려줌. 남의 opId 는 거부 (90일 후 정리) |
| `custom_holidays` | 직접 추가한 임시공휴일 (모든 사용자 공통, D-019) |
| `api_holidays` | 특일 정보 API에서 받은 공휴일. 기본키 `(date, name)` (같은 날 공휴일 두 개, D-027) |
| `devices` | 기기별 토큰의 SHA-256 해시, 사용자, 마지막 사용 시각(90일 미사용 시 만료), 폐기 시각 |

- 002 마이그레이션 전 데이터는 `users.id=1`(이메일 빈 값)로 옮겨지고, 서버가 시작할 때 `ADMIN_EMAILS` 첫 번째 이메일에 넘겨준다. 기존 기기 토큰은 이메일로 사용자에 연결된다(D-015).

## 클라이언트 저장

- **웹·PWA·Android**: 캐시와 큐를 IndexedDB에 둔다.
- 캐시에는 주인 계정(`owner`)이 같이 저장된다. 로그인한 계정이 다르면 캐시와 큐를 비운다(D-015, 03-protocol 3절).
- **윈도우 앱**: 캐시·큐·설정을 `%LOCALAPPDATA%\dev.selfhosted.batangcalendar\`에 JSON 파일로 둔다. 쓰기는 임시 파일 + 이름 바꾸기라서 도중에 꺼져도 깨지지 않는다. 로그인 토큰은 Windows DPAPI로 암호화해 `token.bin`에 둔다.

- **Android 위젯**: 앱 전용 저장소에 위젯 토큰(Android Keystore AES-GCM으로 암호화, D-025)과 받은 범위의 메모 앞부분 캐시 `widget-cache.json`을 둔다. TWA(Chrome)의 IndexedDB·쿠키와는 따로다.

## Android 홈 화면 위젯 (F19)

웹 코드가 아닌 네이티브 `RemoteViews`로 그린다(D-023). 위젯은 보기 전용이고, 탭하면 앱이 `/?date=YYYY-MM-DD`로 열려 그 날짜 편집 시트가 뜬다.

| 위젯 | 크기 | 보여 주는 것 | 받는 범위 |
|---|---|---|---|
| 월 달력 (`MonthWidgetProvider`) | 4×4 | 42칸, 칸 색, 공휴일, 오늘 테두리, 메모 앞부분. `‹ ›` 달 이동, 제목 탭은 이번 달 | 그 달 42칸 |
| 다가오는 메모 (`ListWidgetProvider`) | 4×2 | 오늘부터 60일 안에 메모·색이 있는 날 목록 | 오늘~59일 뒤 |

- 갱신(D-024): 위젯 설정 `updatePeriodMillis=3600000`(시스템이 깨움, 마지막으로 받은 지 30분 안 됐으면 건너뜀), `⟳`·`‹ ›`·칸 탭(5초 안 연속 탭은 무시), 앱을 닫고 돌아올 때(`LauncherActivity.onRestart`). 받은 뒤 모든 위젯을 다시 그린다.
- 연결(D-025): 위젯 **연결** → `WidgetLinkActivity`가 verifier를 저장하고 앱을 `/?widget-link=<challenge>`로 연다 → 웹이 확인을 받아 코드를 만들고 `intent://widget-link?code=…;package=…`로 넘긴다 → `WidgetLinkActivity`가 교환해 토큰을 저장한다. 위젯 두 종류가 토큰 하나를 같이 쓴다.
- 401(폐기·만료·계정 삭제)을 받으면 토큰과 캐시를 지우고 "연결" 안내를 보인다. 위젯을 모두 지우면 서버에 로그아웃해 토큰을 폐기한다.
- 라이브러리를 더하지 않았다(`HttpURLConnection`, `org.json`). 릴리스 APK 985KB → 1,011KB.

## 윈도우 앱 표시 방식

| 방식 | 동작 |
|---|---|
| 바탕화면에 붙이기 (기본) | 바탕화면 아이콘 레이어(`Progman`/`WorkerW` 안의 `SHELLDLL_DefView` 호스트)의 자식 창으로 붙는다. Win+D를 눌러도 보인다. 편집하는 동안만 잠시 떼어 내서 키보드 입력을 받고, 끝나면 다시 붙는다. 붙이지 못하면 자동으로 "항상 아래"로 바뀐다 |
| 항상 다른 창 아래 | 일반 창이지만 항상 맨 아래에 있다 |
| 일반 창 | 보통 창처럼 동작한다 |

창은 테두리가 없고 작업표시줄에 나타나지 않는다. 불투명도가 60% 미만이면 글자에 그림자를 넣어 바탕화면 위에서도 읽히게 한다.

웹 코드가 부르는 Tauri 명령(`desktop/src-tauri/src/`):

| 명령 | 하는 일 |
|---|---|
| `google_login` | 시스템 브라우저 + 루프백으로 로그인 (03-protocol 1.2) |
| `set_locked` | 위치·크기 잠금 |
| `autostart_get` · `autostart_set` | 윈도우 시작 시 자동 실행 |
| `app_ready` | 화면 준비가 끝나면 창을 보인다 |
| `host_name` | 기기 이름 (기기 목록 표시용) |

웹 쪽에서 플랫폼 차이는 `web/src/platform.ts`(브라우저)와 `web/src/platform-tauri.ts`(윈도우 앱)로 나뉜다.

달력 보기(F21, D-028): 윈도우 앱 설정 `todayRow`(`null` = 달 기준, 0~5 = 오늘이 든 주를 그 줄에)를 `Platform.todayRow()`로 넘기고, 바꾸면 `deskcal:today-row` 이벤트로 `CalendarView.setTodayRow()`를 부른다. 오늘 기준 42칸은 `rollingCells()`(`web/src/dates.ts`)가 만들고, 자정 타이머가 주가 바뀐 것을 보면 그리드를 다시 만든다.

## 보안

- 모든 API·WebSocket 은 인증 필수 (정적 파일, `/healthz`, `/about`·`/privacy`·`/terms` 만 공개)
- 모든 데이터 조회·수정은 토큰의 사용자 것으로만 한다. 기기 목록·폐기, 이력, 내보내기, WebSocket 이벤트, 위젯 범위 조회 모두 (D-015)
- Android 위젯 연결 코드는 위젯이 만든 PKCE challenge에 묶여 있고 2분 유효, 한 번만 쓴다. 데스크톱 코드와 섞어 쓸 수 없다 (D-025)
- Google 로그인 + `ALLOWED_EMAILS` 허용 목록(`*`면 누구나 가입, D-017). 비어 있으면 서버가 시작되지 않는다. 목록에서 빠진 이메일은 이미 받은 토큰도 401. OAuth 는 state + 브라우저 바인딩 쿠키 + PKCE
- 누구나 가입일 때: `ADMIN_EMAILS`·`CONTACT_EMAIL` 필수, 가입 인원 `MAX_USERS`, 관리자가 아닌 사용자는 저장 용량 `USER_QUOTA_MB`(D-018)와 op 속도 `OPS_PER_MINUTE` 제한
- 계정 삭제(`DELETE /api/account`)는 본인 이메일 확인 후 그 사용자의 모든 행을 지운다 (D-020)
- 기기 토큰: 256비트 랜덤, DB 에는 SHA-256 만 저장, 90일 미사용 시 만료, 설정에서 폐기
- 웹 세션 쿠키 `HttpOnly; Secure; SameSite=Strict`. 쿠키 인증 + 상태 변경 요청은 Origin 도 검사
- 로그인 실패 IP 별 5회 → 15분 잠금. IP 는 소켓이 127.0.0.1 일 때만 `X-Forwarded-For` 의 맨 오른쪽 값(Funnel 이 붙인 값)을 씀
- 서버는 `network_mode: host`로 `127.0.0.1:3000`에만 연다. `HOST=0.0.0.0`이나 금지 포트(8080, 3306, 5432, 22, 111, 631)를 넣으면 시작을 거부한다 (D-004)
- CSP, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, HSTS. CORS 는 Funnel 도메인과 Tauri(`http://tauri.localhost`)만
- 요청 크기: 메모 한 칸 64KB, push 4MB, 가져오기 10MB, 그 외 256KB (03-protocol 0.1)
- 설정 검증: `PUBLIC_URL` 형식, `HOST`, `PORT`, DB·Google 필수값, `ALLOWED_EMAILS` 중 하나라도 틀리면 오류를 모아 보여 주고 시작하지 않는다(`server/src/config.ts`)
- 로그에는 Authorization·쿠키·쿼리스트링(OAuth code, WS 티켓)을 남기지 않음. 로그인 실패는 IP·사유와 함께 경고 로그

## 공휴일 데이터

공휴일은 세 군데서 모은다(`server/src/holidays.ts`, D-027).

1. **특일 정보 API** (공공데이터포털, 한국천문연구원 `getRestDeInfo`). `HOLIDAY_API_KEY`가 있으면 서버가 시작 10초 뒤와 그 뒤 하루 한 번, 한국 시각 기준 올해·내년을 받아 `api_holidays`에 저장한다. 한 해에 공휴일이 하나라도 저장되어 있으면 그 해는 API 값만 쓴다.
   - 내용이 바뀐 해만 통째로 바꾸고, 그때 WebSocket `holidays` 이벤트를 보낸다.
   - 실패하거나 빈 응답이거나 10개보다 적게 오면 기존 값을 그대로 둔다(경고 로그).
   - 이름은 내장 JSON에 맞춘다. "1월1일"은 "신정"으로, "대체공휴일(삼일절)"은 "대체공휴일"로 바꾼다. 설날·추석 사흘은 API 그대로 모두 "설날"·"추석"이다.
   - API에는 인증키와 연도만 보낸다. 인증키는 로그에 남기지 않는다.
2. **내장 JSON** `data/holidays-kr.json`. 2025~2030년이 들어 있다(법 규정으로 계산, 2027년까지는 월력요항과 대조). API에 아직 없는 연도나 키가 없을 때 쓴다.
3. **관리자 임시공휴일** `custom_holidays`. 앱 설정에서 추가한다(모든 사용자 공통, `ADMIN_EMAILS`만 편집, 비우면 허용 목록 전체, D-019). API에 아직 들어오지 않은 임시공휴일을 바로 넣을 때 쓴다. 1·2와 같은 날이면 둘 다 보인다.

## 측정값

### 윈도우 앱

2026-11-14, Windows 11 (빌드 26300), 12코어 PC, 릴리스 빌드에서 측정.

| 항목 | 목표 | 측정값 |
|---|---|---|
| 설치 파일 (NSIS) | 15MB 이하 | **1.19MB** (`BatangCalendar_0.1.0_x64-setup.exe`). 실행 파일 단독은 3.4MB |
| 유휴 CPU | 거의 0% | **0.00%** (60초 동안 앱+WebView2 프로세스 전체 CPU 시간 16ms) |
| 메모리 (WebView2 포함) | 100MB 이하 | **67MB** (작업 관리자 "메모리" = 개인 작업 집합 합계, 프로세스 7개). 커밋 크기(Private Bytes) 합계는 104MB |

- 메모리 내역: WebView2 브라우저 27MB, 렌더러 16MB, GPU 7.5MB, 네트워크 6MB, 앱 본체 6MB, 저장소 2.6MB, crashpad 1.8MB.
- 처음에는 107MB였다. GPU 가속을 끄면서(`--disable-gpu`) GPU 프로세스가 51MB에서 7.5MB로 줄었다 (D-013).
- 바탕화면 부착: 앱 창의 부모가 `Progman`(아이콘 레이어 호스트)이었고, Win+D를 누른 뒤에도 화면 중앙의 최상위 창이 달력 창이었다.

### 서버

2026-11-25, 라즈베리파이 5 (4GB, arm64, 16KB 페이지 커널), Docker 29.9.1, 이미지 `3661d9c`, 46시간 가동 중(WebSocket 2개 연결)에 측정. 괄호 안은 처음 x86 Docker Desktop에서 잰 값.

| 항목 | 목표 | 측정값 |
|---|---|---|
| Docker 이미지 | 150MB 이하 | **130MB** (압축 34MB, arm64). (x86: 134MB, 압축 33MB) alpine + nodejs + mariadb-dump, 서버는 단일 파일 번들 |
| 서버 메모리 | 150MB 이하 | **RSS 92MB**, 그중 익명 메모리 42MB + 파일 매핑 51MB(node 실행 파일 등, 필요하면 버릴 수 있는 페이지). 가동 후 최대 104MB. (x86 `docker stats`: 31MB) |
| 서버 유휴 CPU | 거의 0% | **0.12%** (60초 동안 CPU 시간 70ms, 코어 하나 기준) |

- 파이 커널은 `cgroup_disable=memory`라서 `docker stats`가 메모리를 `0B`로 보여 준다. 값은 `/proc/<pid>/status`·`smaps_rollup`에서 읽었다. x86의 `docker stats` 값(파일 캐시 일부 제외)과는 재는 방식이 달라 바로 비교하지 않는다.
- 다시 재기: `P=$(docker top deskcal -o pid | tail -n +2 | head -1); grep -E 'VmRSS|RssAnon|RssFile|VmHWM' /proc/$P/status`
| 웹 번들 | 100KB 이하 | JS 31KB + CSS 11KB (gzip 약 14KB, 2026-11-25). 데스크톱 전용 코드 7KB 는 별도 청크 |
| 실시간 반영 | 1초 이내 | 브라우저 두 개 사이 18~170ms, 테스트 클라이언트 사이 수십 ms |
