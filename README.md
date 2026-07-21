# TestPilot-AI 🚀

TestPilot-AI는 Google Gemini, OpenAI, Anthropic 및 로컬 Ollama 모델을 활용하여 소프트웨어 품질 보증(QA) 라이프사이클 전체를 자동화하는 혁신적인 **자율 주행 AI QA 에이전트 시스템**입니다. 

기획서 업로드, 명세의 분석 및 다듬기, 타 지식베이스와의 교차 정책 Contradiction 검증, 플랫폼별 테스트케이스/시나리오 설계, 자율 웹 브라우저 오토파일럿 주행(Self-Healing 적용), 그리고 최종 실행 스크립트(`.spec.js`) 및 원인분석 보고서(RCA) 인라인 생성을 단일 콘솔 상에서 통합 수행합니다.

---

## 🌟 핵심 기능 및 개편 아키텍처 (Core Architecture)

1. **단일 열 통합 관제 콘솔 (Single-Column Console)**:
   * 복잡하던 2컬럼 레이아웃을 걷어내고, 미니멀한 다크 모드 기반의 **Single-Column 레이아웃(최대 폭 950px)**으로 대시보드를 통합했습니다.
   * 무겁고 불필요하던 업로드 영역을 헤더 우측의 콤팩트한 **📁 `[➕ 기획서 업로드 (Upload PDF)]`** 단추로 통폐합하여 시각적 소음을 완전히 제거했습니다.

2. **기획 확정(Finalize) & 테스트 주행(QA Run)의 완전 분리 (Decoupling)**:
   * 기획서를 완료 처리(`Finalize`)할 때 불필요하게 타겟 URL을 묻던 prompt 단계를 완전히 삭제하여, **0.1초 만에** 기획서 상태가 완료(`Completed`)로 승격되며 테스트케이스 시나리오가 백그라운드에서 즉시 설계됩니다.
   * 테스트 실행 주소와 구동 기기는 실제 하단 아코디언을 펼쳐 각 테스트케이스별로 제어하는 구조로 업무 흐름을 직관적으로 개선했습니다.

3. **크로스 플랫폼 테스트 패널 (Cross-Platform Execution Box)**:
   * 개별 테스트 시나리오 아코디언 내부에 **`실행 플랫폼 선택 (Target Platform)`** 드롭다운(`Web Browser`, `Android App`, `iOS App`)을 심어 크로스 플랫폼 기초 프레임을 마련했습니다.
   * 선택한 플랫폼에 맞춰 테스트 실행에 필요한 동적 인자(웹 URL, 앱 패키지명 등)를 유연하게 입력받아 개별적으로 **`[🤖 자율 QA 시작]`**을 기동합니다.

4. **버전 히스토리 타임머신 파이프라인 (Version Time Machine)**:
   * 기획 완료 상태(`Completed v1`)에서 피드백 챗봇을 통해 기획서를 수정하는 즉시 기존 물리 자산(마크다운, PDF, 테스트케이스, Playwright 스크립트 코드)을 `archive/v1/` 경로에 안전하게 동결(Frozen) 백업합니다.
   * 수정 도중 취소할 시 작업물을 파기하고 직전 버전으로 복구하는 **수정 취소(Rollback)** 및 완료된 과거 버전 간을 넘나드는 **버전 스위칭(History Travel)**을 물리 파일 시스템 레벨에서 완벽하게 보장합니다.

5. **실시간 AI 분석 진척률 스트리밍 관제 (WebSocket Live-Caster)**:
   * 로컬 Ollama 모델 등 기획서 분석 추론 시간이 길어질 때, 백엔드가 수신하는 실시간 NDJSON 토큰 스트림과 경과 시간을 웹소켓으로 실시간 전달합니다.
   * 화면 상에서 `⏳ AI 분석 중... 경과: 90초 | 생성 토큰: 450개` 와 같이 실시간 수치를 생동감 있게 시청할 수 있습니다.

6. **실시간 강제 중단 지원 (Abort Signal Combinator)**:
   * 사용자가 분석 중이던 카드를 삭제(`Delete`)하는 즉시, 백엔드 큐 매니저가 Ollama 서버로 보낸 HTTP fetch 요청에 즉각 중단(`Abort`)을 전달하여 **0.001초 만에 CPU/GPU 자원 연산을 안전하게 셧다운**시킵니다.

7. **30분 무제한 추론 타임아웃 보장 (undici Dispatcher Patch)**:
   * Node.js v18+ 내장 fetch 엔진의 5분 타임아웃 제한을 글로벌하게 우회 튜닝하여, 로컬 CPU/GPU의 Ollama 추론 세션이 최대 **30분(1800000ms)** 동안 끊어지지 않고 초대용량 기획 사양서를 안전하게 끝까지 작성하도록 보장했습니다.

---

## 📁 디렉토리 구조 및 핵심 자산 (Folder Map)

```text
testpilot-ai/
├── data/                           # 데이터 및 아티팩트 보관소
│   └── knowledge_base/
│       ├── specs_metadata.json     # 기획서 버전, 상태, 테스트케이스 메타데이터
│       ├── originals/              # 사용자가 업로드한 원본 PDF 파일
│       ├── ai_generated/           # AI가 컴파일한 명세서 (.md 및 .pdf)
│       ├── spec_reviews/           # 타 정책과의 2차 교차리뷰 보고서 (.md)
│       └── archive/                # 버전별 물리 자산 백업 (v1, v2, v3 ...)
├── exported_scripts/               # 성공한 Autopilot 주행 결과로 도출된 Playwright 코드 (.spec.js)
├── debug_reports/                  # 실패한 Autopilot QA에 대한 원인분석 보고서 (RCA.md)
├── src/
│   ├── analyzer/                   # 2단계: 지식베이스 정책 교차 검증 엔진
│   ├── generator/                  # 3단계: 테스트케이스 설계 시나리오 도출기
│   ├── agent/                      # 4단계: DOM 파서 & Playwright 자율 주행 오토파일럿
│   ├── utils/
│   │   ├── llm.js                  # 멀티 LLM 어댑터 (Ollama Vision/Gemini/OpenAI/Anthropic)
│   │   ├── rag.js                  # RAG 벡터 청크 & Cosine 유사도 리트리버
│   │   └── queue.js                # 순차 분석 큐 및 Abort 컨트롤러 관리자
│   ├── dashboard/                  # Vanilla CSS/JS 기반 초소형 반응형 콘솔 웹앱
│   └── index.js                    # Express 게이트웨이 및 웹소켓 통신 서버
├── package.json
└── README.md
```

---

## ⚙️ 퀵 스타트 가이드 (Quick Start)

### 1. 환경 설정 (.env)
프로젝트 루트 디렉토리에 `.env` 파일을 생성하고 AI 엔진 및 포트 정보를 설정합니다.
```env
# 클라우드 LLM 사용 시 (Gemini 기본값)
GEMINI_API_KEY=your_actual_gemini_api_key
# OpenAI, Anthropic 등의 키도 등록 가능
PORT=3000

# 로컬 Ollama 모델 사용 시 (설정 창에서 provider를 ollama로 지정)
# OLLAMA_BASE_URL=http://localhost:11434 (기본값 자동 할당)
```

### 2. 의존성 패키지 및 브라우저 드라이버 설치
C++ 빌드 도구 체인이 없는 Mac/Windows 환경에서도 즉시 구동될 수 있도록 Rust 사전 빌드 바이너리 `pdf-to-png-converter` 기반으로 설계되었습니다.
```bash
npm install
npx playwright install chromium
```

### 3. 서버 구동 및 웹 대시보드 진입
```bash
npm start
```
서버가 실행되면, 웹 브라우저를 열고 **`http://localhost:3000`** 주소로 접속해 관제 대시보드 콘솔을 바로 조작할 수 있습니다.

---

## 📝 표준 사용 시나리오 흐름 (Workflow)

1. **기획서 업로드**: 대시보드 우측 상단의 `[➕ 기획서 업로드]` 버튼을 클릭해 신규 기능 요건 PDF 파일을 업로드합니다.
2. **백그라운드 AI 분석**: 대기열 큐 매니저가 실시간 진행 상황을 방송하며, PDF를 사람이 읽기 좋은 미려한 Markdown 요점 사양서로 동적 작성 및 PDF로 자동 컴파일합니다. (최초 업로드가 아닐 경우 타 지식베이스 문서와의 크로스 정책 교차 검증을 자동 병렬 수행합니다).
3. **초안 다듬기 (`Draft`)**: 분석이 완료되면 `'draft'` 상태로 안착합니다. 사용자는 카드의 `Rename` 단추로 이름을 고치거나, `챗봇 상세 검토` 창을 열어 사양서 요건을 수정 프롬프트로 다듬을 수 있습니다.
4. **기획 확정 (`Finalize`)**: 만족스러운 초안이 만들어졌을 때 `[완료 처리]`를 클릭하면, prompt 대기 없이 0.1초 만에 `Completed` 상태로 승격되고 테스트케이스 시나리오 리스트가 즉시 아코디언 형태로 그려집니다.
5. **플랫폼별 QA 실행**: 테스트케이스 아코디언을 펼쳐 원하는 **플랫폼**과 **인자 URL**을 입력한 뒤 `[🤖 자율 QA 시작]`을 누릅니다. 실시간 에이전트 주행 로그와 함께 성공 시 생성된 Playwright 정적 스크립트가, 실패 시에는 빨간색의 RCA(원인분석) 리포트가 인라인 형태로 즉석에서 출력됩니다.
6. **기획 개정 및 타임머신**: 이미 완료된 기획에 대해 챗 피드백으로 수정을 가하면 버전이 `v2 draft`로 변환되며 `v1` 자산은 아카이브에 영구 잠금 백업됩니다. 언제든지 히스토리 모달을 통해 `v1`과 `v2` 완료본 사이를 넘나들 수 있습니다.

