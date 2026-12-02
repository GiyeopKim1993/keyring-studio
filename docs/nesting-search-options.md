# 네스팅 탐색 옵션 3종 측정 기록

측정일 2026-11-10 · `tests/nesting-search-bench.js` (재현: `node tests/nesting-search-bench.js [잡 수] [시드]`)

판정 기준은 **시트 수** 하나다. 점유율은 지표 착시가 있어(아웃라인 주머니 베이스와 AABB 혼산) 비교에 쓰지 않았고,
배치가 깨지지 않는지는 `tests/nesting-order.test.js`가 매 옵션마다 검증한다(여백 · 겹침 · 행 간격 · 전량 배치).

## 추가된 옵션

| 옵션 | 값 | 기본 |
| --- | --- | --- |
| `order` | `input` / `auto` / `size-desc` / `size-asc` | `input` |
| `beamWidth` · `candidateLimit` | UI 프리셋 `fast` 2·8 / `standard` 3·16 / `thorough` 6·40 | `standard` |
| `absorbLastSheet` | 마지막 시트를 앞 시트로 흡수 재시도 | `false` |

기본값은 `b5d6bac`의 동작과 비트 단위로 같고, 골든 아이덴티티(`tests/golden/identity.json`)도 재캡처 없이 통과한다.

## 왜 순서가 원래는 거의 영향을 주지 않는가

행 후보 창이 `pool.filter(미사용).slice(0, candidateLimit)`이고 `candidateLimit`이 16이다.
**항목이 16개 이하면 창이 곧 전체 풀**이라 빔 서치가 모든 후보를 이미 본다. 그래서 전역 정렬을 걸어도
행이 고를 수 있는 집합은 그대로고 결과도 그대로다(아래 small 밴드 0/40). 순서는 풀이 창보다 넓어질 때만 작용한다.

`candidateLimit`을 40으로 늘려도(순서 없이) 시트 수는 45잡 중 0건 변화였다. 창 넓이는 병목이 아니다.

## 측정 1 — 밴드 비교 (각 40잡, 시드 777)

small = 4–12개, big = 17–24개. `saved`/`added`는 시트 수 합계, 시간은 기본 대비 배수.

```
== small jobs (4-12 pieces): 40 jobs, 35 multi-sheet, base 2.17 sheets / 102ms
   size-desc     saved   0 / added   0   better   0 worse   0 same  40   time 0.93x
   size-asc      saved   0 / added   0   better   0 worse   0 same  40   time 0.94x
   fast          saved   0 / added   0   better   0 worse   0 same  40   time 0.84x
   thorough      saved   0 / added   0   better   0 worse   0 same  40   time 1.33x
   absorb        saved   0 / added   0   better   0 worse   0 same  40   time 5.64x
   asc+absorb    saved   0 / added   0   better   0 worse   0 same  40   time 5.57x

== big jobs (17-24 pieces): 40 jobs, 40 multi-sheet, base 5.10 sheets / 506ms
   size-desc     saved   0 / added   2   better   0 worse   2 same  38   time 1.01x
   size-asc      saved   2 / added   0   better   2 worse   0 same  38   time 1.00x
   fast          saved   4 / added   3   better   4 worse   3 same  33   time 0.79x
   thorough      saved   0 / added   0   better   0 worse   0 same  40   time 1.31x
   absorb        saved   0 / added   0   better   0 worse   0 same  40   time 6.19x
   asc+absorb    saved   2 / added   0   better   2 worse   0 same  38   time 6.00x
```

## 측정 2 — 큰 잡 200회 (시드 777, 17–24개)

```
base            1013 sheets (avg 5.07)  542ms
size-desc       better 3  worse 9   saved 3  lost 9    0.99x   ← 순손실
size-asc        better 10 worse 0   saved 10 lost 0    1.01x   ← 유일한 무손실 이득
```

`absorb`를 같은 크기의 잡에 추가 측정한 45회에서는 0건 변화에 **5.85배** 시간이었다.
`asc+absorb`의 이득은 `size-asc` 혼자일 때와 동일했다(흡수가 얹은 것 0건).

## 측정 3 — 흡수가 성공할 수 있는 잡이 존재하는가

`absorbLastSheet`는 "마지막 시트 + 앞 시트"를 하나로 다시 싸서 **전량이 한 시트에 들어가면** 채택한다.
그 전제 자체가 성립하는 잡을 찾기 위해 사각 항목 4000개를 무작위로 뽑아
기본이 2시트인 잡만 골라 `size-desc` / `size-asc`로 1시트가 되는지 봤다 → **0건**.
별도로 190잡 스윕(연속 치수 + 양자화 치수)에서 순서·빔·무작위 셔플 20종을 전부 대조했을 때
기본을 이긴 경우는 150잡 중 1건(양자화 치수, `size-desc`)뿐이었다.

이유는 구조적이다. 새 시트가 생기는 원인은 순서가 아니라 **행 높이 양자화**다
(예: 250 mm 행을 쓰면 298 mm 중 47.75 mm가 남고, 거기에는 148 mm 항목이 들어갈 수 없다).
재배치 순서를 바꿔도 남는 높이는 같으므로 흡수 시도는 거의 항상 실패하고, 실패한 시도는 되돌려진다.

## 자동 = 적은 시트 채택 (`order:'auto'`)

"사용자가 고르지 말고 적은 쪽을 채택하라"는 지시로 추가됐다. `packSheetsAuto`는 세 플랜
(입력 → 작은 항목 → 큰 항목)을 순서대로 싸서 **시트가 적은 쪽**을 채택한다.
동률은 먼저 실행된 플랜(입력 순서)을 유지하므로, 어느 순서도 이득이 없는 잡은 결과 바이트가 그대로다.
미배치 개수가 시트 수보다 우선한다(일을 놓고 오는 플랜은 절대 이기지 못한다).

비용 절감: 이웃한 **단순화 컷 영역**은 서로 겹치지 않고 여백 안쪽에만 놓이므로
`sum(순 컷 면적) ≤ 시트 수 × usable 면적` → `LB = ceil(컷 면적 / usableArea)`는 허용 가능한 하한이다.
어떤 플랜이 전량 배치로 `LB`에 닿으면 뒤의 플랜은 이길 수 없으므로 **즉시 중단**한다.
컷 면적은 순서에 무관하고 **첫 시트 팩이 잡 전체를 입력으로 받는다**(이후 시트는 그 나머지만 받으므로)
→ `sheets[0].result.totalAreaMm2`가 곧 잡 전체 컷 면적이고, 모든 플랜에 공통인 하한 하나를 정의한다.

> **바운딩 박스는 하한이 아니다.** 맞물리는 실루엣은 박스끼리 겹칠 수 있다.
> 통합 40종 측정에서 실제 배치는 4시트인데 박스 면적 하한은 5를 주장해 반증됐다 → 컷 면적으로 교체.
> (테스트: `the sheet bound uses net cut area, not bounding boxes`)

### 실이미지 측정 (높이 148.5 mm 정규화)

세트 A — 첫 첨부 20종 (폭 47–135 mm):

```
input 2 / size-asc 2 / size-desc 2 / thorough 2 / auto 2   per=[12,8]   7.8–9.3 s
```

컷 면적 하한 2 = 도달 → 최적. 자동은 1회 팩(7.8 s ≈ input 8.1 s)으로 증명.

세트 B — 추가 첨부 20종 (폭 52–148 mm, 웅크린 포즈 · 가방 포함 옆실루엣 등):

```
input          sheets=3 unplaced=0  20737ms  per=[12,7,1]
size-asc       sheets=3 unplaced=0  19576ms  per=[12,7,1]
size-desc      sheets=3 unplaced=0  19714ms  per=[12,7,1]
thorough       sheets=3 unplaced=0  23388ms  per=[12,7,1]
auto           sheets=3 unplaced=0  20583ms  per=[12,7,1]   ← 컷 면적 하한 3 도달, 조기 종료
```

통합 40종 (A+B):

```
input          sheets=4 unplaced=0  68656ms  per=[13,12,8,7]
size-asc       sheets=4 unplaced=0  60493ms  per=[13,11,9,7]
size-desc      sheets=4 unplaced=0  66236ms  per=[13,11,9,7]
thorough       sheets=4 unplaced=0  94962ms  per=[14,11,8,7]
auto           sheets=4 unplaced=0  ~3플랜   per=[13,12,8,7]   ← 하한 3 < 4라 조기 종료 없음, 동률 → 입력 채택
```

40종은 컷 면적 하한(3)과 실제 최적(4) 사이에 간극이 있어(실루엣 주머니 비용) 자동이 3회를 다 쓴다.
즉 자동의 비용은 "입력이 이미 증명적 최적이면 1회, 아니면 3회". 시트 수는 어느 실측 세트에서도
전략 간 차이가 없었고, 합성 18개 픽스처(5→4)처럼 순서가 이기는 잡에서만 채택이 발생한다.

세트 C — 3차 첨부 20종 (폭 47–135 mm, 이 중 16종은 A·B와 내용 중복 → 신규 4종):

```
input          sheets=2 unplaced=0   8220ms  per=[13,7]
size-asc       sheets=2 unplaced=0   7817ms  per=[13,7]
size-desc      sheets=2 unplaced=0   7100ms  per=[13,7]
thorough       sheets=2 unplaced=0   9339ms  per=[13,7]
auto           sheets=2 unplaced=0   7818ms  per=[13,7]   ← 컷 면적 하한 2 도달, 조기 종료
```

통합 44종 (A+B+C, 중복 제거: 신규 4종 = 보라 로브 · 빨강머리 도끼 · 가방 앉은 백발 · 핑크 미라):

```
input          sheets=5 unplaced=0  29413ms  per=[13,12,9,8,2]
size-asc       sheets=5 unplaced=0  27911ms  per=[13,11,9,8,3]
size-desc      sheets=5 unplaced=0  31815ms  per=[13,12,9,8,2]
auto           sheets=5 unplaced=0  90180ms  per=[13,12,9,8,2]   ← 하한 3 < 5, 3플랜 전부, 동률 → 입력 채택
input+absorb   sheets=5 unplaced=0 193171ms  per=[13,12,9,8,2]   ← 6.6배 비용, 이득 0
```

세트 D — 4차 첨부 20종 (폭 44–96 mm): 배치 내 바이트 동일 2쌍 + 기존 코퍼스와 바이트 동일 3장
(= 통합 18·19·15번) → **신규 15종**. 신규 후보 15종은 기존 44종과 육안 대조(의심 쌍 4건은 확대 비교)로
모두 다른 실루엣임을 확인.

```
input          sheets=2 unplaced=0   6410ms  per=[13,7]
size-asc       sheets=2 unplaced=0   6157ms  per=[13,7]
size-desc      sheets=2 unplaced=0   6035ms  per=[13,7]
thorough       sheets=2 unplaced=0   7568ms  per=[13,7]
auto           sheets=2 unplaced=0   5938ms  per=[13,7]   ← 컷 면적 하한 2 도달, 조기 종료
```

통합 59종 (A+B+C+D, 중복 제거):

```
input          sheets=6 unplaced=0  44065ms  per=[13,12,12,10,8,4]
size-asc       sheets=6 unplaced=0  39759ms  per=[14,11,12,10,8,4]
size-desc      sheets=6 unplaced=0  42592ms  per=[13,11,11,11,8,5]
auto           sheets=6 unplaced=0 127286ms  per=[13,12,12,10,8,4]   ← 하한 4 < 6, 3플랜 전부, 동률 → 입력 채택
```

측정된 컷 면적 하한(usable 118,604 mm² = 398×298): 세트 C 140,281 mm² → **2**, 세트 D 136,133 mm² → **2**,
40종 295,671 mm² → **3**, 44종 323,867 mm² → **3**, 59종 422,138 mm² → **4**.
세트 C·D는 하한 도달(최적 증명). 44종은 하한 3 vs 실제 5, 59종은 하한 4 vs 실제 6으로 간극 2장이 유지된다
(꼬리 시트 4–5개). 이 간극은 순서 옵션으로 닫히지 않았고, 44종에서 `absorbLastSheet`는 꼬리 시트가
2개뿐이어도 병합에 실패해 시트를 줄이지 못했다(비용만 6.6배). 59종 absorb는 미측정(44종 결론으로 갈음).
자동의 비용은 하한 미도달 잡에서 입력의 2.9–3.1배로 재확인(44종 3.07×, 59종 2.89×).

세트 E — 5차 첨부 20종: 15장은 4차 신규분의 재첨부(바이트 동일), 남은 5장 중 2장도 기존 코퍼스와
바이트 동일(= 통합 39·40번) → **신규 3종**(분홍 머리 안경 캐주얼 · 보라 머리 엘프 데님 · 보라 머리 핑크 카디건,
기존 41번과 확대 비교로 구분). 첨부 그대로의 20스탠드 잡:

```
input          sheets=2 unplaced=0   5586ms  per=[14,6]
size-asc       sheets=2 unplaced=0   5351ms  per=[14,6]
size-desc      sheets=2 unplaced=0   5739ms  per=[14,6]
thorough       sheets=2 unplaced=0   6554ms  per=[15,5]
auto           sheets=2 unplaced=0   5330ms  per=[14,6]   ← 컷 면적 하한 2 도달, 조기 종료
```

통합 62종 (A+B+C+D+E, 중복 제거):

```
input          sheets=6 unplaced=0  45575ms  per=[13,12,12,12,8,5]
size-asc       sheets=7 unplaced=0  43728ms  per=[14,11,11,10,8,7,1]   ← 실이미지 첫 손실: 꼬리 1장
size-desc      sheets=6 unplaced=0  47486ms  per=[13,12,12,12,8,5]
auto           sheets=6 unplaced=0 137416ms  per=[13,12,12,12,8,5]   ← asc(7) 기각, 동률 → 입력 채택, 3.02×
```

베이스 채움 on(앱 기본, 35 mm 베이스) 재측정: input/auto bases=[4,3,5,5,11,26] 총 **54**,
size-desc [4,2,0,6,10,26] 총 48, size-asc [4,9,10,9,14,14,73] 총 133 — 1개만 얹힌 7시트에 베이스 73개가
쏟아져 그 시트의 낭비를 그대로 보인다. 베이스 포함 시간: input 48.9 s / asc 47.0 s / desc 51.1 s /
auto 147.1 s(3.01×). (위 표의 시간은 베이스 채움 off 측정.)

62종은 **순서 옵션이 실제로 손실을 낼 수 있음**을 보인 첫 실측이다: `size-asc`는 마지막 행에 1개를
고립시켜 7시트를 썼다(입력·desc는 6). `auto`는 best-of로 이를 회피했다(채택=입력). 즉 "작은 항목 우선이
늘 안전"은 아니며, 고정 순서를 써야 하면 잡별로 시트 수를 확인하거나 `auto`를 써야 한다.
컷 면적 하한 추가: 세트 E 126,372 mm² → **2**, 62종 438,691 mm² → **4**(간극 2장 유지).
자동 비용 3.02×(62종)로 3배 수준 재확인.

세트 F — 6차 첨부 20종: **20/20 전부 기존 코퍼스와 바이트 동일**(39·40·45–62번) → 신규 0종, 코퍼스 62 유지.
첨부 잡 자체는 세트 E와 같은 멀티셋의 입력 순서 순열(6404번이 끝→앞)이라 팩 결과가 동일했다:

```
input 2 / size-asc 2 / size-desc 2 / thorough 2 / auto 2   per=[14,6] (thorough [15,5])   5.5–6.7 s
```

즉 이 20스탠드 잡에서는 입력 순서 순열이 시트 수·행 구성을 바꾸지 않았다(결정성 테스트의 실데이터 보강).

## 결론 / 권장

1. **`auto`(자동 · 적은 시트 채택)** — 순서별 승자가 잡마다 다르므로 팩커가 대신 고른다(62종: asc의 7시트 기각).
   동률 시 입력 순서 유지 + 컷 면적 하한 조기 종료로, 이득이 없는 잡에서는 결과·비용 모두 기본과 같다.
   2026-11-10 사용자 승격으로 **UI 기본값**(`#packOrder` selected + `nestingOptions()` 폴백 모두 `auto`).
   골든 재캡처는 불필요했다 — 아이덴티티 핑거프린트 무변경으로 136/136 통과(세션은 팩 옵션을 기본값에
   의존하지 않거나 동률 규칙으로 입력 결과와 바이트 동일).
2. **`size-asc`(작은 항목 우선)** — 합성 밴드에서는 시트를 가끔 1장 줄이고 늘린 적이 없었으나, **통합 62종
   실측에서 +1시트 손실**(꼬리 1장 고립). 단일 순서 고정이 필요하면 잡별로 시트 수를 확인할 것. 비용 1.0배.
   `auto`가 내부적으로 이 플랜을 포함하므로 best-of가 손실을 걸러 준다.
3. **`size-desc`(큰 항목 우선)** — 직관(FFD)과 달리 이 팩커에서는 순손실(−3/+9). 옵션으로는 남기지만 권장하지 않는다.
4. **`fast` / `thorough`** — `thorough`는 1.3배 시간에 시트 변화 0. `fast`는 0.8배지만 saved 4 / added 3으로
   방향을 보장하지 않는다. "빠르게 대략 보기" 용도 외에는 `standard`.
5. **`absorbLastSheet`** — 6~6.6배 비용에 측정 이득 0(합성 픽스처 · 통합 44종 모두, 꼬리 시트 2장에서도 실패). 코드는 남기되 UI에서 `실험`으로 표시하고 기본 off.
   불변 조건(시트 수 증가 금지 · 항목 유실 금지 · 실패 시 원본 유지 · 병합 시 베이스 재채움)은 테스트로 고정했다.

## 테스트

`tests/nesting-order.test.js` (13건)
- 18개 잡 고정 픽스처: 기본 5시트 `[7,5,3,2,1]` → `size-asc` 4시트 `[7,7,2,2]` (옵션이 실제로 배치를 바꾸는 증명)
- `size-desc`가 이득을 보장하지 않는다는 사실을 같은 픽스처로 고정
- `auto`: 18개 픽스처 5→4시트 채택, 동률 잡은 입력 순서와 바이트 동일, 시트 수 증가 금지, 컷 면적 하한 도달 잡은 입력 결과 유지
- 알 수 없는 `order` 값은 `input`과 바이트 동일, 호출자 배열을 정렬하지 않음, 반복 실행 결과 동일
- 하한은 순 컷 면적 기준(사각형 ≈ 박스 ±2%, L자 실루엣은 박스의 60–90%) — 박스 하한 반증을 고정
- `beamWidth` 1·6·12 / `candidateLimit` 1·40·64에서도 전량 배치 · 여백 · 겹침 · 행 간격 유지, 결정적
- 흡수: 병합 가능 케이스는 1시트로 합쳐지고 베이스를 다시 채움 / 불가 케이스는 시트 목록이 완전히 그대로 /
  여러 잡에서 시트 수 증가 · 항목 유실 없음
