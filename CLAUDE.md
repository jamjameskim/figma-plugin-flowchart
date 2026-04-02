# FlowMap - Figma 플러그인 개발 히스토리

Overflow 유사 와이어프레임/사용자 흐름 설계 Figma 플러그인.

## 파일 구조

```
figma-flow-plugin/
├── manifest.json   # 플러그인 메타 정보
├── package.json    # npm 의존성 (TypeScript 빌드용)
├── tsconfig.json   # TypeScript 컴파일 설정
├── code.ts         # 플러그인 메인 로직 (TypeScript 원본)
├── code.js         # 실제 실행 파일 (code.ts 컴파일 결과 또는 직접 편집)
└── ui.html         # 플러그인 UI (HTML + CSS + JS 단일 파일)
```

> **빌드**: `code.ts`가 소스. 수정 후 반드시 `npm run build`로 컴파일.
> 빌드 결과는 `out/code.js` → 루트의 `code.js`로 복사됨.
> `npm run build && cp out/code.js code.js`

## 설치 및 실행

```bash
# Figma 데스크탑 앱 기준
# Plugins → Development → Import plugin from manifest...
# → figma-flow-plugin/manifest.json 선택
# → Plugins → Development → FlowMap 실행
```

```bash
cd ~/figma-flow-plugin
npm install
npm run build && cp out/code.js code.js   # code.ts → code.js
npm run watch   # 변경 감지 자동 컴파일 (cp out/code.js code.js 별도 필요)
```

수정 후 반영: Figma에서 플러그인 **닫고 재실행**만 하면 됨 (reimport 불필요).

---

## 구현된 기능

### 탭 1 - 프레임 관리
- 캔버스에서 프레임 선택 후 "선택한 프레임 추가" → 플로우 목록에 등록
- 프레임 카드 클릭 → 캔버스에서 해당 프레임으로 포커스/줌
- 카드 우측 × 버튼 → 목록에서 제거 (캔버스 프레임은 유지)
- 전체 초기화 (캔버스 프레임/선은 유지, 목록만 초기화)
- 프레임 목록은 `figma.currentPage.getPluginData('flowmap_v1')`로 페이지별 영속 저장

### 탭 2 - 연결
- 출발/도착 프레임 드롭다운 선택
- 인터랙션 유형 6가지 (색상 + 화살표 스타일 + 점선 자동 적용):
  - 기본 이동: `#4C6FFF` 파란 실선, ARROW_EQUILATERAL
  - 조건/분기: `#F59E0B` 주황 점선, ARROW_EQUILATERAL
  - 뒤로가기:  `#8E8E93` 회색 실선, ARROW_LINES
  - 팝업/모달: `#9B59B6` 보라 실선, CIRCLE_FILLED
  - 오류/경고: `#E53E3E` 빨간 점선, ARROW_EQUILATERAL
  - 자동 이동: `#38A169` 초록 실선, TRIANGLE_FILLED
- 선 종류: 꺾인 선(ELBOWED) / 직선(STRAIGHT)
- 레이블: 입력 시 연결선 중앙에 pill 형태 텍스트 배지 생성 (그룹으로 묶음)

### 탭 3 - 자동 배치
- 가로 / 세로 / 격자(√n 열) 배치
- 간격 슬라이더 (40px ~ 400px, 기본 120px)
- 첫 번째 프레임 위치 기준 정렬

---

## 핵심 기술 결정 및 이슈 히스토리

### 1. 커넥터 방식: `figma.createConnector()` 채택
- **선택 이유**: 프레임 이동 시 선이 자동으로 따라오는 유일한 방법
- **이슈**: Figma Design 구형 버전에서 `figma.createConnector is not a function` 에러
- **해결**: `typeof figma.createConnector === 'function'` 체크 후 분기
  - FigJam / 최신 Figma Design → `ConnectorNode` (자동 추적 ✅)
  - 구형 Figma Design → `figma.createLine()` 벡터 폴백 (정적, 자동 추적 ❌)
- **권장**: "선이 따라 움직이는" 기능은 **FigJam 파일**에서 안정적으로 동작

### 2. `manifest.json` editorType
```json
"editorType": ["figma", "figjam"]
```
- 최초 `["figma"]`만 지정 → FigJam에서 실행 불가 → 양쪽 추가

### 3. `catch` without binding 문법 오류
- `catch {` → Figma 플러그인 런타임(구형 JS 엔진)에서 Syntax Error
- **수정**: `catch (e) {` 로 변경 (ES2019+ Optional catch binding 미지원)

### 4. 커넥터 엣지 연결 (중앙 → 엣지)
- 초기 `magnet: 'AUTO'` 사용 시 중심점끼리 연결되는 현상 발생
- **해결**: `calcMagnets()` 함수로 두 프레임 중심점 사이 각도 계산 → 방향에 맞는 엣지 결정
  ```
  가로 방향: RIGHT → LEFT (또는 LEFT → RIGHT)
  세로 방향: BOTTOM → TOP (또는 TOP → BOTTOM)
  기준: 45도 임계값 (π/4)
  ```
- ConnectorNode의 `magnet` 필드와 벡터 폴백의 `getEdgePoint()` 모두 동일 로직 적용

### 5. 레이블 구현
- Figma ConnectorNode API에 텍스트 직접 삽입 불가 (플러그인 API 미지원)
- **방식**: 별도 텍스트 노드 + 배경 Rectangle을 그룹으로 생성, 연결선 중앙 좌표에 배치
- **한계**: 프레임 이동 시 레이블은 따라오지 않음 → 수동 이동 필요

---

## 데이터 흐름

```
캔버스 선택
    ↓
figma.on('selectionchange') → syncUI()
    ↓
figma.ui.postMessage({ type: 'sync', frames, selected })
    ↓
ui.html 드롭다운/목록 갱신

연결하기 버튼
    ↓
ui.html → parent.postMessage({ type: 'connect', ... })
    ↓
code.js figma.ui.onmessage → handleConnect()
    ↓
calcMagnets() → figma.createConnector() or createVectorArrow()
    ↓ (레이블 있으면)
createConnectorLabel() → figma.loadFontAsync() → Text + Rect 그룹
```

---

## 미완성 / 추후 수정 필요 사항

- [ ] 레이블이 프레임 이동 시 자동으로 따라오지 않음
- [ ] 연결선 삭제 기능 없음 (수동으로 캔버스에서 삭제해야 함)
- [ ] 기존 연결 목록 조회/관리 기능 없음
- [ ] 대각선 방향 프레임 연결 시 엣지 선택 로직 개선 여지
- [ ] ComponentSet(Variant) 타입 프레임 미지원
- [ ] 다중 페이지 간 연결 불가 (Figma API 제한)
- [ ] TypeScript 빌드 환경 미사용 (code.ts / code.js 이중 관리 중)
- [ ] 프레젠테이션 모드 (플로우 순서대로 프레임 순회) 미구현
- [ ] 내보내기 (PNG/PDF) 미구현
- [ ] 연결선에 애니메이션 종류 정보 기록 기능 없음
