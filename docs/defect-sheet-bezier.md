# 결함 보고서 · 네스팅 시트의 베지어 칼선 미처리 (NaN 좌표)

상태: **수정 완료** (기존 결함, 리팩토링 `2fb83a8`과 무관 — 커밋 전 트리 `ca7c0b3`에서 동일 재현)
발견: 2026-11-10, 리팩토링 동일성 검증 중(실이미지 2개 배치 → 시트 PDF 저장 시도)

## 0. 수정 요약

- `cut-vector.js`: `shiftLoops(loops,dx,dy)` 신설('C' 6성분 평행이동) 및 export.
  `app.js shiftPaths`는 이 헬퍼에 위임.
- `app.js exportNestingPdf`: 인라인 `[x,y]` shift 삭제 → `CutVector.shiftLoops`
  (시트 칼선도 단품과 동일하게 베지어 보존).
- `nesting.js`: `flattenLoop`(공차 샘플링, CutVector 부재 시 'C' 행 제거 폴백)을
  `cutOutlineOf` 진입과 베이스 필 래스터에 적용. `pathData`는 'C' 커맨드 출력 지원,
  미리보기 shift는 `CV.shiftLoops`(CV 부재 시 flatten+shift 폴백).
- 테스트: `tests/nesting-bezier.test.js` 신설 4종(크기 동일·클리어런스·미리보기 NaN 0·
  베이스 풋프린트), `nesting-pdf.test.js` +1(베지어 createSheet), identity 세션에
  `nesting.previewNaN` 필드 추가. suite 120/120.
- 브라우저 실검증: 시트 PDF `image-1-nesting-400x300.pdf` 저장 성공(MyWhite/MyCut 포함),
  상태 `사용 높이 0.0 mm → 149.7 mm`, 점유율 97.7%, 미리보기 NaN 0, 콘솔 오류 0.

## 1. 증상

1. **시트 PDF 저장 하드 실패** — 배치(실이미지) 항목이 포함된 네스팅 시트 저장 시
   `네스팅 PDF 생성 실패: PDF 좌표가 올바르지 않습니다.`
   스택: `pdf.js pdfNumber ← vectorPath ← createSheet ← exportNestingPdf`.
   `pdfNumber`는 유한하지 않은 수를 만나면 던지도록 설계된 안전장치이고, 실제로 NaN이 도달함.
2. **미리보기 SVG 깨짐** — 콘솔에 `<path> attribute d: Expected number, "MNaN 409.521LNaN …"`.
   개체의 칼선 경로가 그려지지 않음.
3. **배치 기하가 침묵 중에 붕괴** — 상태 문구:
   `행 1개 [2개·끝 1.0] · 배치 2/2 · 베이스 88개 · 점유율 89.8% · 사용 높이 0.0 mm`
   150mm 급 스탠드 2개인데 "사용 높이 0.0mm·행 끝 1.0mm" = 개체 크기가 0으로 취급되어
   **모든 개체가 원점 근처에 겹쳐 배치**되고, 빈 시트로 인식돼 베이스 88개가 깔림.
   (겹침 경고도 안 뜸: 경고는 수동 편집 후 베이스-개체 AABB만 검사하므로)
4. **합성 베지어 루프만 넣으면 팩커 행(hang)** — jsdom_probe에서 직선 베지어 사각형 1개짜리
   항목을 `packNesting`에 넣자 120초 타임아웃(NaN 비교로 루프가 진전하지 않음).
   즉 입력에 따라 무한대기까지 가능한 미정의 동작.

## 2. 원인 — 루프 포맷 계약 위반

컷 루프는 Plan B 벡터 칼선(`f0229fb`) 이후 **혼합 포맷**이다
(`cut-vector.js:220`에 계약 명시):

```
[[x,y], ['C', c1x,c1y, c2x,c2y, x,y], ...]   // 맨 점=직선, 'C'=3차 베지어
```

단품 경로(단품 PDF/SVG/PNG, 시트 수집 단계 `shiftPaths`)는 이 포맷을 처리하지만,
**네스팅 쪽 소비자 4곳이 모든 꼭지점을 `[x,y]`로 구조분해**한다:

| # | 위치 | 코드 | 결과 |
|---|------|------|------|
| A | `app.js:648` `exportNestingPdf` 인라인 `shifted` | `l.map(([x,y])=>[x+shift[0],y+shift[1]])` | 'C' 꼭지점이 `['C0.5', y]`류로 변질 → `createSheet`의 `vectorPath`→`pdfNumber`에서 **throw** (증상 1) |
| B | `nesting.js:1037` `nestingPreviewSvg` | 동일 패턴 + `pathData` | `Math.round('C…'*1000)=NaN` → **SVG d="MNaN …"** (증상 2) |
| C | `nesting.js:332` `cutOutlineOf` | `loop.map(([x,y])=>({X:round(x*scale)…}))` | NaN가 Clipper로 → union 실패/쓰레기 → catch 후 폴백(`polygonArea`도 'C'를 misread) → **충돌 외곽선 소실** → 개체 크기 0 취급 (증상 3·4) |
| D | `nesting.js:588` 베이스 필 래스터 | 매트릭스 지도 전 `[x,y]` 분해 | NaN 행 → 개체 풋프린트가 마스크에 안 찍힘 → **개체 밑에 베이스 스탬프** 가능 |

왜 지금까지 안 잡혔나:
- 네스팅 단위테스트는 전부 **폴리곤 전용 픽스처**(베지어 없음).
- 임포트 PDF 항목은 폴리라인이라 임포트 PDF끼리의 시트는 정상 → "시트는 된다"는 착시.
- 브라우저 e2e가 파이프라인 항목으로 시트 저장을 끝까지 돌린 적이 없음
  (미리보기는 throw 없이 "완료"를 띄우고 NaN은 콘솔에만 남음).
- 도입 시점(`f0229fb`, 벡터 칼선)부터 잠재. 리팩토링 회귀가 아님을 `ca7c0b3` 대조로 확인.

## 3. 수정 계획 (원인 단계 = 소비자 측에서 포맷 준수)

대안 검토 후 기각: 저장 시점에 베지어를 폴리곤으로 굽기 → 시트 칼선 정밀도가 단품 PDF보다
떨어지고 이미 확정된 벡터 계약을 되돌림. **소비자가 포맷을 읽게** 하는 쪽을 채택.

### 3.1 공유 헬퍼 (`cut-vector.js` — 포맷의 소유자)
- `CutVector.shiftLoops(loops, dx, dy)`: 'C' 6성분 전부 평행이동.
- `CutVector.flattenLoop(loop, tolMm=0.05)`: 베지어를 공차 기반 폴리라인으로 샘플링
  (기하 소비자용). 기존 `simplifyLoop`/`loopStats` 옆에 배치.
- `app.js`의 `shiftPaths`는 `shiftLoops`에 위임해 중복 제거.

### 3.2 소비자 교정
- `app.js:648`: 인라인 `shifted` 삭제 → `CutVector.shiftLoops` 사용 (시트 칼선도 단품과
  동일하게 베지어 그대로 보존).
- `nesting.js cutOutlineOf`: Clipper/폴백 양방향에 들어가기 전 `flattenLoop`.
- `nesting.js:588` 래스터: flatten 후 매트릭스 지도.
- `nesting.js pathData`(:1001): 'C' 커맨드 출력 지원(미리보기가 실제 곡선 표시),
  호출부(:1037)는 shift를 `shiftLoops`로.
- 전수 감사: `nesting.js`/`pdf.js`/`app.js`/`pdf-import.js`의 `([x, y]) =>` 구조분해 전부를
  목록화해 루프 순회인지(교정 대상) 포인트 전용인지(유지) 분류 후 교정.

### 3.3 테스트
1. `tests/nesting-bezier.test.js` 신설:
   - 직선 베지어 사각형 ≡ 폴리곤 사각형 배치 동일(위치·크기 공차 내), 행 hang 없음(가드 타이머).
   - `cutOutlineOf` 간접 검증: union 면적 ≈ 해석값.
   - `nestingPreviewSvg` 출력에 `NaN` 0건.
2. `tests/nesting-pdf.test.js` 확장: 베지어 cutPaths로 `createSheet` → throw 없음,
   스트림에 ` c` 연산자 존재, 좌표 유한.
3. `tests/identity-session.js` 필드 추가: `nestPreviewNaN`(미리보기 svg NaN 경로 수),
   `nestUsedHeightMm`(상태 문구 파싱). 수정 후 골든 재캡처 — **의도된 동작 변경**으로
   커밋 메시지에 전/후 값 명시(지금 골든의 "사용 높이 0.0mm" 자체가 결함 증거).
4. 브라우저 e2e(`/tmp/refactor-e2e.js`) 재실행: 시트 PDF 다운로드 성공 +
   `MyWhite/MyCut` 포함 + 미리보기 NaN 0 + 상태의 사용 높이 > 0.

### 3.4 순서
헬퍼 → nesting.js 4곳 → app.js 1곳 → 단위테스트 → identity 골든 재캡처 → 브라우저 e2e
→ 커밋. 예상 규모: 헬퍼 ~40줄, 교정 ~30줄, 테스트 ~120줄.

## 4. 사용자 영향(수정 전 회피법)

시트 저장은 현재 **임포트(완성) PDF끼리만** 안전하다. 파이프라인 결과를 시트에 넣는 경로는
이 결함 수정 전까지 사용 불가로 취급해야 한다.
