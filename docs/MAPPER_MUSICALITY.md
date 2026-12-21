# Mapperatorinator 음악성·반복 기억 엔진 (`mapper/musicality.py`)

Mapperatorinator의 리듬 타이밍·노트 밀도·롱노트 길이를 그대로 유지하면서, 일반 음원 분석(`analysis.json`)만으로 **멜로디 레인 흐름(Phase A)**, **반복 멜로디 기억 및 밀도 급변 진단(Phase B)**, **키 모드별 운지·역할 분담(Phase C)**을 최적화하는 후처리 엔진이다.

## 1. 파이프라인 위치 및 기존 채보 보존

```text
.osu 변환 → drop_silent → attach_sources → normalize_notes → chart_sections
  → optimize_musicality (건반 레인 최적화, 타이밍·롱노트 길이 불변)
  → structural_problems (FX 전 구조 검증)
  → thinned (필요 시 레벨 상한 솎기)
  → fx_notes (4K+FX / 6K+FX FX 레인 분배)
  → structural_problems (FX 후 구조 검증) → estimate → chart_consistency
```

- **별도 버전 & 기존 채보 보존**: `config/mapper.json`의 `musicality` 블록(`enabled`, `version: 1`, 가중치 3종)이 `chart_id`, `settings_tag`, `Mapper.fit_key`, `meta.generator.version`(`mapperatorinator-v32-3+m1`)에 반영된다. 기존에 생성된 v3 채보와 기록은 그대로 보존되며, `musicality.enabled = false`로 동일 시드 A/B 비교 및 롤백이 가능하다.
- **정답 파일 미사용**: 모든 최적화는 일반 `analysis.json`의 `pitch`, `melody`, `harmonic`, `attack`, `source`, `band`, `soundGroup`, `sections`만 사용한다.

## 2. 핵심 설계

### Phase A. 멜로디 기반 레인 배치 (Beam Search DP)
- **음높이 신뢰도(`pitch_conf`)**: `melody`, `harmonic`, `attack`, `source`를 결합해 순수 타악기(`drums` + 낮은 `melody`)의 가짜 기본주파수를 감쇠한다. 신뢰도가 낮고 레인 붕괴가 없는 구간은 모델의 원래 배치를 존중한다.
- **전역 윤곽 최적화**: 단일 음표 및 동시치기 내 멜로디 담당 레인(`mel_col`)이 음높이 상승/하강 방향과 비례 스텝을 따르도록 빔 서치(폭 16)로 전역 최적화한다. 동시치기↔단타 경계에서도 멜로디 성부 연속성을 유지해 반복 구간이 단타로 단순화돼도 자연스러운 계단 흐름이 유지된다.
- **동일 음형 일관성**: `soundGroup`의 최근 레인을 추적해 같은 음원이 여유 간격(`>= 1.55 × minJackMs`)으로 돌아올 때 일관된 레인을 선호한다.

### Phase B. 반복 멜로디 기억 & 밀도 급변 분석
- **이중 검증**: `sections.group`이 같더라도 실제 온셋의 리듬 Jaccard · 음높이 일치율 · `soundGroup` 일치율을 종합한 `motif_sim >= 0.35`(매칭 4건 이상)일 때만 반복 기억을 활성화한다. 오탐된 `group` 태그는 자동 기각한다.
- **동시치기 크기 변화 및 마지막 후렴 대응**: 첫 출현 섹션의 `all_cols`와 `mel_col`을 상대 박자 위치로 기록한다.
  - 동시치기 크기가 같으면 전체 코드 재사용을 강하게 보상하고,
  - 크기가 다르면 **멜로디 담당 레인(`mel_col`) 유지**를 최우선으로 두고 반주 레인의 가감을 허용한다.
  - 3회 이상 반복되거나 에너지가 상승한 마지막 후렴은 핵심 멜로디 레인을 고정하되 코드 잠금을 완화해 편곡 발전을 허용한다.
  - 섹션 내부의 2/4마디 반복 루프(`loopBars`)도 음향 유사도(`>= 0.54`) 검증 후 일관성을 보강한다.
- **무근거 밀도 급변 진단(`meta.generator.musicality.densityDrift`)**:
  - `C:\grg-ml\repeat\4K.osu` 실측 분석 결과, 첫 후렴(`E=1.00`, 177노트, 롱노트 0%, 2동치 74회) 대비 두 번째 후렴(`E=0.895`, 91노트, 롱노트 58.2%, 2동치 16회)에서 음원 에너지가 89.5% 유지됨에도 노트 밀도가 44.5%로 급감했다.
  - 원인은 디코더의 자기회귀 컨텍스트가 후반부에 **롱노트 위주 스타일로 표류(`hold_style_drift`)**하면서 동시치기(`chord_thinning`)와 타격 순간(`instant_drop`)이 연쇄 축소된 현상이다. 엔진은 타이밍을 임의 변조하지 않고 이 현상을 `densityDrift`에 구조화해 기록한다.

### Phase C. 키 모드별 운지·양손 분담·붕괴 복구
- **6K/8K 레인 붕괴 자동 감지 및 복구**: 원 채보에서 특정 레인 점유율이 기대치의 25% 미만이거나 좌우 손 편향이 35%를 넘으면(`collapseRepaired: true`) 원 배치 고착을 풀고 전체 건반 균형을 복원한다.
- **4K/5K/6K/8K 운지 규칙**: `minJackMs` 기반 억지 잭 억제, 265ms 이내 의도치 않은 연속 잭/광역 도약 억제, 한손 도약(`sameHandLeaps`) 및 약지 트릴(`{2,3}`, `{3,4}`) 억제, 5K 중앙 엄지(`lane 2`) 자연 활용, 양손 누적/순간 피로 균형 유지.
- **+FX 모드 롱노트 여유 보장**: `4K+FX`·`6K+FX`에서 FX 후보 롱노트가 잡힌 손의 구간(`endT + minJackMs`)에 동손 단타가 겹치지 않도록 유도해 `fx_notes`의 FX 롱노트 할당(`holdShare ≈ 0.60`)과 좌우 균형을 보존한다.

## 3. 실측 개선 수치 (`C:\grg-ml\repeat` 기준, `truth.json`은 평가 전용)

| 모드 | 항목 | 수정 전 (`enabled=false`) | 수정 후 (`enabled=true`) | 변화 |
|---|---|---:|---:|---|
| **4K** | 음높이 방향 일치 | 57.9% (22/38) | **76.3% (29/38)** | +18.4%p |
| **4K** | 후렴 동크기 완전 일치 | 10.0% (1/10) | **80.0% (8/10)** | +70.0%p |
| **4K** | 후렴 멜로디 레인 겹침 | 55.9% (33/59) | **100.0% (59/59)** | +44.1%p |
| **4K** | 전곡 `repeatLane` / `leaps` | 0.056 / 0.116 | **0.402 / 0.047** | 7.2× / −59% |
| **4K+FX** | 음높이 방향 / 겹침 / FX 롱노트 | 55.8% / 51.7% / 8 | **70.5% / 100.0% / 17** | 손 0.498/0.502 · 좌16·우13 |
| **6K** | 음높이 방향 일치 | 61.5% (8/13) | **84.6% (11/13)** | +23.1%p |
| **6K** | 후렴 동크기 완전 일치 | 25.6% (10/39) | **94.9% (37/39)** | +69.3%p |
| **6K** | 후렴 멜로디 레인 겹침 | 53.1% (34/64) | **100.0% (64/64)** | +46.9%p |
| **6K** | 좌우 손 부하 (`L/R`) | 0.877 / 0.123 (5·6열 공백) | **0.491 / 0.509** | 전 6열 균등 복원 |
| **6K** | 전곡 `repeatLane` / `jacks` / `leaps` | 0.219 / 0.079 / 0.219 | **0.708 / 0.003 / 0.125** | 3.2× / −96% / −43% |
| **6K+FX** | 좌우 손 부하 / 동크기 / FX 롱노트 | 0.845 / 9/38 / 14 | **0.467 / 39/39 / 23** | FX 좌20·우18 균형 |
| **5K** *(합성 검증)* | 음높이 방향 / `repeatLane` / `jacks` | 36.5% / 0.123 / 0.211 | **80.8% / 0.948 / 0.022** | 7.7× / −90% |
| **8K** *(8열 붕괴 검증)* | 8열 점유 / `L/R` / `repeatLane` / `shLeaps` | 9노트 / 0.604 / 0.116 / 0.155 | **38노트 / 0.467 / 0.942 / 0.009** | 8열 붕괴 복원 (`weakTrills 0`) |

## 4. v2 CPU 학습 모델 · 롱노트 최적화 · 후처리 가속 (`+m2`)

- **상업 채보 패턴 모델 (`pattern_model.py`, `pattern_coefficients.py`)**: 5,129곡(EZ2ON/DJMAX) 학습 2차 전이·코드 로그오즈(`patternWeight: 0.40`, 반복 기억 구간에서는 0으로 감쇠해 반복 일관성 유지)를 빔 서치에 O(1) 통합.
- **롱노트 최적화 (`ln_optimizer.py`)**: `lnOptimize: true`일 때 타격 시각(`t`)과 노트 수는 그대로 유지하면서, 교차 레인 롱노트 혼잡·동일 레인 릴리즈 트랩(`releaseGap < max(minJackMs+8, 상업 p10)`)을 정리하고, 자동 모드의 단음 롱노트 과밀(서지) 시 `sustainEnd >= 240ms` 지속음 롱노트는 보존한 채 단음 롱노트만 탭으로 복구(`holdNoteRatio` 명시 시 서지 복구 생략).
- **채보 품질 선호 모델 (`quality_model.py`, `quality_coefficients.py`)**: 6,220곡 기반 Bradley-Terry 모델(테스트 정확도 98.12%, `<6 ms`)로 `meta.generator.qualityModel`을 기록하고 `Mapper._fitted()` 다중 후보 선택(`prefer_candidate`)에 무추가 추론으로 활용.
- **장르별 프로필·장문 아크·S6 가속**: `detect_style_profile` 5종과 섹션 아크(`intro`/`build`/`final_chorus` 등)를 반영하면서 `slots=True`·비트마스크·`free_mask` 후보 캐시·지연 `_BeamState` 실체화로 전체 후처리 시간을 v1 대비 **2.0–9.3× 단축**(`8K` 1,179 ms → 126 ms, `6K+FX` 1,308 ms → 170 ms). 상세 로드맵과 전체 수치는 `docs/MAPPER_CPU_PLAN.md` 참고.
