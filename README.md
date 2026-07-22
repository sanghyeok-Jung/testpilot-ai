# TestPilot-AI 🚀

**TestPilot-AI**는 Google Gemini, OpenAI, Anthropic 및 로컬 Ollama LLM을 활용하여 소프트웨어 품질 보증(QA) 라이프사이클 전체를 자동화하는 **자율 주행 AI QA 에이전트 시스템**입니다.

기획서 PDF 업로드부터 사양서 자동 분석, 정책 모순 검증, 테스트케이스 시나리오 설계, 웹 브라우저 오토파일럿 자율 주행(Self-Healing 적용), 그리고 실행 가능한 테스트 스크립트(`.spec.js`) 및 원인분석 보고서(RCA) 생성을 단일 웹 관제 대시보드에서 통합 제공합니다.

---

## 💡 주요 기능 (Key Features)

- **📄 기획서 자동 분석 및 사양서 컴파일**: PDF 기획서를 업로드하면 AI가 핵심 요건을 정제하여 표준 Markdown 사양서 및 PDF 문서로 자동 컴파일합니다. (비전 모델은 PDF 이미지 파싱, 텍스트 모델은 고속 `pdf-parse` 파싱 지원)
- **🔍 교차 정책 모순 검증 (Cross-Policy RAG)**: 기존 지식베이스 문서들과의 벡터 연관성을 검색하여 정책 간 상충되거나 모순되는 지점을 사전에 감지합니다.
- **⚡ 로컬 LLM 동적 자동 탐색 & 저사양 최적화**: 클라우드 API 없이 100% 로컬 Ollama 환경 구동 지원. `pull` 완료된 로컬 모델 목록(`/api/tags`)을 동적으로 탐색하여 가장 가벼운 소형 모델(e.g., `qwen2.5-coder:1.5b`, `gemma:2b`, `llava` 등)을 자동 선택 연동합니다.
- **📋 테스트케이스 시나리오 자동 생성 & ✏️ 통합 모달 에디터**: 확정된 기획 사양에 맞춰 Given/When/Then 시나리오를 자동 설계하며, 통합 모달 다이얼로그를 통해 시나리오 항목을 직접 수정, 신규 추가(`➕`), 삭제(`🗑️`)할 수 있습니다.
- **🤖 브라우저 자율 주행 오토파일럿 (Self-Healing & SPA 무한루프 방지)**: Playwright 기반 자율 에이전트가 타겟 웹 서비스를 직접 탐색하며, DOM 변경 시 자동 복구(Self-Healing) 및 SPA 가상 경로 반복 이동 방지 로직을 수행합니다.
- **📤 스크립트 라이브 에디터 및 RCA 원인 분석**:
  - 테스트 성공 시: 즉시 재실행 가능한 **Playwright 테스트 스크립트(`.spec.js`)** 자동 도출 및 관제 콘솔 내 라이브 코드 편집·즉시 저장 기능 제공
  - 테스트 실패 시: 에이전트 주행 로그와 DOM 상태를 분석한 **원인분석 보고서(RCA.md)** 자동 생성
- **⏳ 서버 재시작 잔여 큐 자동 초기화 & 실시간 관제**: `npm run dev` 서버 재시작 시 이전 잔여 대기열을 자동 정제(Purge)하며, WebSocket 기반 실시간 상태 및 주행 스트리밍을 제공합니다.
- **🔝 상태별 우선순위 리스트 정렬**: 기획서 리스트를 `업로드/리뷰 진행 중(최상단) ➔ 오류 ➔ 초안 ➔ 완료(최하단)` 순서로 자동 정렬하여 작업 현황을 직관적으로 제공합니다.
- **🕰️ 연속적 기획 개정 및 버전 타임머신 (Continuous Auto-Versioning)**: 완료 승인 후에도 챗봇 피드백을 지속 전송할 수 있으며, 이전 버전(V1)의 아티팩트를 안전하게 아카이브 백업하고 신규 개정판(V2) 작성 및 테스트케이스 재도출을 지원합니다.

---

## 💻 시스템 요구사항 (Software Requirements)

- **Node.js**: `v18.0.0` 이상 (ES Modules & 내장 Fetch 지원)
- **npm**: `v9.0.0` 이상
- **Browser Engine**: Chromium (Playwright 패키지를 통해 자동 설치)
- **AI Provider**:
  - **클라우드 LLM**: Google Gemini API Key (기본), OpenAI API Key, 또는 Anthropic API Key 중 1개 이상
  - **로컬 LLM (선택)**: Ollama (e.g., `ollama run llama3`, `qwen2.5-coder` 등)
- **Docker / Docker Compose (선택)**: 컨테이너 환경 구동 시 필요

---

## 🛠️ 설치 및 구동 방법 (Installation & Setup)

### 방법 A: 로컬 환경 직접 구동 (Local Node.js)

#### 1. 레포지토리 클론 및 이동
```bash
git clone https://github.com/sanghyeok-Jung/testpilot-ai.git
cd testpilot-ai
```

#### 2. 환경 변수 설정 (`.env`)
프로젝트 루트 디렉토리에 `.env` 파일을 생성하고 사용하실 AI API Key 및 포트를 설정합니다.
```env
# 클라우드 LLM 설정 (Gemini 기본)
GEMINI_API_KEY=your_actual_gemini_api_key

# (선택) 기타 클라우드 LLM 설정
# OPENAI_API_KEY=your_openai_api_key
# ANTHROPIC_API_KEY=your_anthropic_api_key

# 서버 포트 (기본값: 3000)
PORT=3000

# (선택) 로컬 Ollama 사용 시
# OLLAMA_BASE_URL=http://localhost:11434
```

#### 3. 의존성 및 브라우저 드라이버 설치
```bash
npm install
npx playwright install chromium
```

#### 4. 애플리케이션 실행
```bash
npm start
```
서버 실행 후 브라우저에서 **`http://localhost:3000`** 접속하여 관제 콘솔을 이용할 수 있습니다.

---

### 방법 B: Docker Compose 구동 (Containerized)

Redis 및 Browserless 환경을 포함하여 Docker 컨테이너 기반으로 구동할 수 있습니다.

```bash
# 1. 환경 변수 설정 (.env 파일 작성)
cp .env.example .env   # API 키 입력

# 2. Docker Compose 빌드 및 실행
docker-compose up -d
```
구동 후 **`http://localhost:3000`** 주소로 접속합니다.

---

## 📂 프로젝트 디렉토리 구조 (Folder Structure)

```text
testpilot-ai/
├── data/                           # 데이터 및 백업 아티팩트 보관소
│   └── knowledge_base/
│       ├── specs_metadata.json     # 기획서 메타데이터 및 버전 상태
│       ├── originals/              # 업로드된 원본 PDF 파일
│       ├── ai_generated/           # AI가 생성한 사양서 (.md / .pdf)
│       ├── spec_reviews/           # 교차 검증 정책 검토 보고서 (.md)
│       └── archive/                # 버전별 아카이브 백업 (v1, v2...)
├── sample_specs/                   # 테스트용 샘플 기획서 PDF 보관 폴더
├── exported_scripts/               # 성공한 Autopilot 테스트 스크립트 (.spec.js)
├── debug_reports/                  # 실패한 QA에 대한 원인분석 보고서 (RCA.md)
├── src/
│   ├── analyzer/                   # 지식베이스 교차 검증 엔진
│   ├── generator/                  # 테스트케이스 설계 시나리오 도출기
│   ├── agent/                      # DOM 파서 및 Playwright 자율 주행 에이전트
│   ├── utils/                      # Multi-LLM 어댑터, RAG 리트리버, 대기열 매니저
│   ├── dashboard/                  # 대시보드 관제 콘솔 웹 UI
│   └── index.js                    # Express 및 WebSocket 통신 게이트웨이
├── Dockerfile                      # 애플리케이션 Docker 이미지 명세
├── docker-compose.yml              # Redis & Browserless 연동 구성
├── package.json
└── README.md
```

---

## 🔄 사용자 표준 워크플로우 (Workflow)

1. **기획서 업로드**: 상단 `[➕ 기획서 업로드]` 버튼을 통해 기능 요구사항 PDF를 업로드합니다.
2. **AI 사양 분석 및 교차 검증**: AI가 PDF를 정제된 Markdown 사양서로 자동 변환하고, 기존 지식베이스와 교차 검증하여 정책 충돌 여부를 분석합니다.
3. **기획 확정 (`Finalize`)**: 검토 완료 후 `[완료 처리]`를 수행하면 시나리오 테스트케이스가 즉시 생성됩니다.
4. **자율 QA 실행**: 원하는 테스트 시나리오에서 플랫폼(Web/App) 및 URL을 지정하고 `[🤖 자율 QA 시작]`을 실행합니다.
5. **결과 확인**:
   - 성공 시: Executable Playwright 스크립트(`.spec.js`) 다운로드 및 확인
   - 실패 시: RCA(원인분석) 보고서 확인 및 가이드 반영
