# 기획 분석 엔진 및 RAG 정책 검증 시스템 사양서

## 1. 제품 및 피처 개요 (Overview)
*   **핵심 기능:** 업로드된 **기획서 PDF**를 분석하여 요점 마크다운(Markdown)을 추출하는 핵심 엔진.
*   **주요 역할:** 추출된 내용을 지식베이스와 교차 검증하여 다음의 정책 위험 요소 탐지:
    *   정책 충돌 (Contradiction) 여부 확인.
    *   규정 및 프로세스 누락 영역 (Gap Analysis) 식별.

## 2. 작동 프로세스 및 시나리오 (Flow & Scenario)
| 단계 | 액션 주체 | 상세 과정 | 핵심 기술/요건 |
| :--- | :--- | :--- | :--- |
| **초기화** | 백엔드 | PDF 수신 즉시 임시 UUID 부여 및 메타데이터 등록. 실시간 진행률 리더기(WebSocket)를 통해 상태 전파 시작. | WebSocket, Metadata Tracking |
| **1단계 분석** | 엔진 | 1. 이미지 변환 후 **Ollama Vision** 멀티모달 모델로 마크다운 요약본을 도출. <br>2. 실패 시 **PDFParse**를 이용한 텍스트 추출 폴백(Fallback) 적용. | Ollama Vision, PDFParse Fallback |
| **2단계 분석** | 엔진 | RAG 인덱싱 및 지식베이스 내 모든 기획서와 **Cosine 유사도 매핑**. 교차 정책 리뷰 보고서를 생성하여 최종 결과물에 포함. | RAG Indexing, Cosine Similarity Mapping |

## 3. 핵심 기능 동작 요건 (Functional Requirements)
*   **Ollama 실시간 관제:** Ollama NDJSON 토큰 스트림 파싱 시, **30토큰마다** 경과 시간 및 누적 토큰수를 WebSocket으로 프론트엔드에 즉시 방출해야 함.
*   **연결 안정성 확보:** `undici` 글로벌 에이전트의 `headersTimeout`을 **30분**으로 확장하여 장시간 분석 중 연결 끊김 오류를 원천 차단.
*   **최초 업로드 스마트 바이패스 (Optimization):**
    *   지식베이스 폴더가 비어 있을 경우, 2단계 교차 리뷰 LLM 호출을 생략함.
    *   "교차 검증 생략" 문구를 포함하여 파일을 빌드하고 3단계로 고속 우회 처리해야 함.

## 4. 제약 사항 및 예외 처리 (Constraints & Exceptions)
*   **중단 신호 강제 차단 (Critical):**
    *   진행 중인 분석 태스크에 삭제(Delete) 요청 수신 시, **`AbortSignal.any()`**를 통해 활성화된 HTTP fetch 요청을 0.001초 내에 안전하게 중단(Aborted)하고 큐를 반환해야 함.
*   **빈 사양서 차단 (Validation):**
    *   추출된 마크다운 내용이 **없거나 빈 문자열**일 경우, 다음 조치를 필수적으로 수행해야 합니다:
        1.  에러 코드를 메타데이터에 기입.
        2.  대시보드 상에 붉은색 에러 카드와 구체적인 실패 사유를 출력.