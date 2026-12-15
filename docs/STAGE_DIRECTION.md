# 스테이지 연출과 FX 사운드 (2026-12-11)

후속 검토 문서인 [플레이 경험 분석과 개선 제안](PLAY_EXPERIENCE_REVIEW.md)에 키 입력 중 노트 대비 측정, 곡별 연출 콘티와 검증 계획을 정리했습니다.

브랜치 `claude/ui-finish`. 사용자의 요청("다른 리듬게임과 차별화된 플레이 경험: 얼불춤 커스텀 맵처럼 화면 전체에 강한 시각 효과, 드라마틱한 줌인, 카메라 액션. 사운드 볼텍스의 FX처럼 노래에 이펙트")으로 만든 두 기능의 근거, 규칙, 코드 자리입니다.

- **스테이지 연출**: 곡의 구조(후렴·빌드업·브레이크)와 노트를 읽어, 곡마다 카메라와 화면 전체의 빛, 곡 그림으로 만든 배경을 자동으로 연출합니다. 같은 채보는 언제나 같은 연출입니다.
- **FX 사운드**: 4K+FX·6K+FX에서 FX 롱노트를 누르고 있는 동안 곡에 효과(필터·게이트·리트리거)가 걸립니다.

## 1. 왜 이것인가 (조사한 것)

조사는 여섯 갈래로 했습니다: 얼불춤 이펙트 맵, 사운드 볼텍스의 카메라와 FX, 다른 리듬게임의 차별점과 모드차트, 게임 필과 광과민성·멀미 기준, 상업 리듬게임의 UI 기준, 음악에 맞춘 자동 연출(무대 조명·VJ).

**빈자리.** 레인을 치는 PC 리듬게임은 고정된 기어 위에 미리 만든 영상(BGA)을 깔고, 플레이에 대한 보상은 점수 배수(FEVER)뿐입니다. 얼불춤 커스텀 맵, NotITG·FNF 모드차트, SDVX의 카메라처럼 화면 전체가 곡을 따라 움직이는 연출은 사람이 곡마다 손으로 짭니다. 음악에서 플레이를 자동으로 만드는 게임(Audiosurf, Beat Hazard, Melody's Escape, Riff Racer)은 음량과 온셋에만 반응하고, 곡의 구간을 읽는 것은 Riff Racer뿐이며, 읽히는 노트 필드를 연출하는 것은 없습니다. 이 게임은 어떤 곡이든 채보를 만드는 게임이므로, **어떤 곡이든 그 곡만의 무대 연출까지 만들어 주는 것**이 맞는 차별점입니다.

**얼불춤 이펙트 맵에서 잰 것** (수상작 시기의 맵 6개, 카메라 이벤트 2,147개).

| 기법 | 실제 값 |
|---|---|
| 박자 범프 | 킥마다 줌을 0.82–0.95배로 즉시(중앙값 0.90, 10% 당김), 120–375ms(중앙값 234ms)에 OutCubic으로 복귀 |
| 회전 킥 | ±5°(가장 흔함) 또는 ±15°로 즉시, 175–350ms에 0으로. 360–720° 회전은 강조에만 |
| 빌드업 → 드롭 | 드롭 전 In-ease로 당기고(약 0.7초, 흑백과 함께이기도), 드롭에 밖으로 튀어 0.4–0.9초에 안착, 흑백 해제, 플래시 또는 흔들림 |
| 조용한 구간 | 3–9초의 느린 움직임 하나 |
| 플래시 | 487개 중 흰색 시작은 11%. 대부분은 검정·색 오버레이가 40–60% 사이를 0.25–1초에 오가는 어둡게 하기 |
| 필터 | 구간 룩은 8–16마디 유지, 강조 버스트는 1–2박 |
| 밀도 | 가장 빽빽한 구간에는 카메라 이벤트가 거의 없음. 카메라·플래시·필터·흔들림을 한꺼번에 쌓는 것은 마지막 클라이맥스뿐 |

비판도 같이 봤습니다: "계속 움직이는 카메라와 화면을 일그러뜨리는 필터"는 읽기 어렵다는 평을 받고, 추천 레벨은 처음 봐도 읽혀야 합니다.

**SDVX.** 카메라 값은 대부분 1–2박에 걸쳐 변하고 61%가 마디·반 마디 선에서 끝납니다. 되풀이되는 모양: 박자 펌프, 구간이 바뀌기 전 마디의 계단, 8마디 프레이즈 마지막 마디의 스핀(1마디 안에 한 바퀴, 차트당 1–4번), 한 구간 내내 위에서 본 시점, 엔딩의 큰 줌인. 레이저를 따라 레인이 기울고 최대 2박 앞서 기울기 시작합니다. FX는 차트의 시각에 만들어지고, 누르고 있는 동안만 들립니다.

**무대 조명·VJ의 문법.** 기본 룩은 장비의 4분의 1만 쓰고 나머지는 강조에 남깁니다("모든 것을 강조하면 아무것도 강조되지 않는다"). 벌스는 다운비트만, 후렴은 매 박. 구간 경계는 올라갈 때 끊고 내려갈 때 풉니다. 드롭 직전은 반 박–한 박의 암전, 드롭은 흰 섬광 한 번. 드롭마다 다른 연출을 씁니다. 프레이즈 머리에서는 하나만 바꿉니다.

**안전.** 1초에 섬광 3번 이하(WCAG 2.3.1, ITU-R BT.1702; 334ms 이상 떨어진 섬광은 밝기·면적과 무관하게 허용), 박자마다 뛰는 것은 휘도 변화 0.1 미만, 포화된 빨강 섬광 금지, 반전과 급한 필터 교체도 섬광으로 셉니다. 멀미: 0.2–0.4Hz의 주기적 흔들림을 피하고, 화면에 고정된 기준(판정선)을 두고, 한 번에 한 축만 돌립니다. 영상보다 소리가 늦으면 20–25ms부터 어긋나 보이고, 영상이 80ms까지 앞서는 것은 괜찮습니다.

출처는 문서 끝에 있습니다.

## 2. 스테이지 연출

### 읽는 것 (`client/src/stage/structure.ts`)

채보에서만 읽습니다(서버에 새로 묻는 것이 없습니다).

- **장면**: 분석이 준 구간(`sections`)이 있으면 그 이름과 세기(구간 음량과 노트 밀도의 평균)로, 없으면(가져온 채보) 노트 밀도를 4마디씩 묶어 읽습니다. 구간이 서로 겹쳐 있으면 앞 구간이 끝나는 마디에서 다음 구간이 시작하게 맞추고, 그래서 마디가 남지 않는 구간은 뺍니다(한 마디에 장면은 하나).

  | 장면 | 무엇 | 어디서 |
  |---|---|---|
  | intro | 곡이 시작되기 전 | `intro` |
  | calm | 조용한 벌스 | 세기가 가장 센 구간의 30% 미만인 `verse` |
  | groove | 곡이 흘러가는 구간 | `verse` |
  | build | 피크로 올라가는 구간 | 후렴·드롭 앞의 `pre-chorus`. 없으면 피크 앞 장면의 마지막 1–2마디 |
  | peak | 후렴, 드롭 | `chorus` · `drop`. 이름이 없으면 세기가 가장 센 구간들 |
  | break | 곡이 물러서는 구간 | `bridge` |
  | outro | 끝 | `outro` |

- **노트**: 동시에 치는 노트(코드), 한 박 이상의 롱노트, 사이드(FX) 노트, 노트가 없는 틈.

### 짜는 것 (`stage/show.ts`)

연출은 두 가지로 이루어집니다. **트랙**은 한동안 유지되며 다음 값으로 옮겨 가는 것(카메라의 기본 자세와 룩), **히트**는 한순간 일어나고 지나가는 것(박자의 범프, 드롭의 섬광)입니다.

| 장면 | 연출 |
|---|---|
| intro | 넓은 시야, 위아래 바가 닫혀 있고 배경은 어둡게. 곡이 시작되며 바가 열림 |
| calm · break · outro | 느린 기울기 이동 하나(6초 이상인 구간), 마디마다 배경의 숨. break는 시야가 크게 물러나고 바가 닫힘 |
| groove | 마디 첫 박의 작은 범프, 4마디마다 기울기 방향이 바뀜, 배경은 매 박 |
| build | 수평을 잡고, 점점 빠르게 당기며(끝에서 14%), 색이 빠지고(채도 0.35), 바가 닫히고, 집중선이 나오고, 배경이 빨라짐. 마지막 한 박은 배경만 암전 |
| peak 첫 박 | 드롭. 섬광, 시야가 튀어 나갔다 안착, 기울기 킥, 흔들림, 레인 끝에서 터지는 빛줄기, 채도 버스트. 곡의 드롭마다 넷 가운데 다른 것(임팩트 · 슬램 · 트위스트 · 플레어) |
| peak | 매 박 범프(강박 6%, 약박 4%), 4마디 프레이즈마다 하나를 바꿈(펌프 · 스웨이 · 린), 프레이즈 머리에 색 섬광, 마지막 두 박은 다음 프레이즈로 당김. 뒤의 피크일수록 큼(첫 피크 0.85배, 마지막 1.2배) |
| 마지막 노트 | 크게 당기며 섬광과 빛줄기, 그 뒤 물러남. 한 박 이상의 롱노트로 끝나는 곡은 소리가 나는 시작에서 그렇게 하고, 손을 떼는 끝에서 가볍게 한 번 더 맺음(빛줄기 · 배경의 숨 · 작은 범프 · 옅은 섬광) |
| 마지막 노트 뒤 | 곡이 더 이어져도(노트 없는 후렴, 페이드아웃) 남은 마디는 outro 한 장면(`structure.ts` `afterNotes`: 마지막 노트의 끝이나 그 뒤에 시작하는 첫 마디부터). 한 마디에 걸쳐 잔잔한 룩으로 내려오고, 색이 천천히 빠지며, 끝의 두 마디에 바가 닫힘. 카메라 히트와 섬광은 없고 배경의 숨만 남음(빈 레인에 대고 연출하지 않음) |

노트가 하는 것: 코드는 흔들림(피크 밖에서는 범프도), 두 박 이상의 롱노트는 누르는 동안 당김, **사이드 롱노트는 그쪽으로 레인이 기울고**(반 박 앞서 시작, SDVX의 레이저처럼) 사이드 탭은 그쪽으로 킥.

곡마다의 테마(`themeOf`, 채보 ID에서 나온 씨앗): 장면별 배경, 처음 기우는 방향, 드롭 넷의 순서, 후렴 움직임 셋의 순서, 피크의 색 돌림.

### 읽기를 지키는 규칙 (만들 때부터 들어 있음)

- 판정선은 움직이지 않습니다. 카메라는 판정선을 축으로 돌고 줌합니다(`TrackRenderer.frameCamera`). 예외는 흔들림의 몇 픽셀뿐입니다.
- 레인이 한 바퀴 도는 스핀은 `강하게`에서만, 그 마디에 오는 노트가 없을 때만 나옵니다. 아니면 킥이나 당김으로 바뀝니다.
- 노트가 빽빽할수록 레인이 덜 기웁니다(마디 밀도 박당 2개부터 줄어 6개에서 45%).
- 암전은 배경만 합니다. 레인과 노트는 그대로입니다.
- 섬광은 레인 뒤에서 온전히, 레인 위로는 40%만 덮습니다.
- 화면 필터는 배경과 레인에만 겁니다. HUD는 제 색을 지킵니다(판정 색과 종료 램프의 색은 뜻이 있습니다).
- 섬광은 다른 섬광과 0.5초 이상 떨어집니다(`FLASH_GAP_MS`, 더 센 것이 남음).
- 180 BPM이 넘으면 강박만 보여 줍니다(`BEAT_MIN_MS` 334ms).
- 한 순간의 같은 종류 히트는 가장 센 것 하나만 남습니다.
- 곧바로 바뀌는 값(드롭의 첫 박에 열리는 바 등)은 그 트랙에서 아직 옮겨 가던 것을 그 시각에서 끊습니다. 한 마디짜리 인트로 바로 뒤의 드롭에도 바가 닫힌 채 남지 않습니다.

### 읽어 내는 것 (`stage/sample.ts`)

곡 시각 하나에서 그 순간의 무대 전체(`StageState`)를 계산합니다. 앞 순간의 기억이 없어서, 일시정지·연습 구간 반복·되감기 어디서나 같은 그림이 나옵니다. 히트는 닫힌 식입니다(범프는 OutCubic 복귀, 펀치와 킥은 감쇠 진동 `settle`, 흔들림은 트라우마의 제곱에 20Hz 잡음).

### 플레이가 보태는 것 (`stage/director.ts`)

- **열기**: 콤보가 80에 이르면 무대가 가장 뜨겁습니다(배경의 빛과 채도가 오름). 놓치면 곧바로 식습니다.
- **놓쳤을 때**: 0.08초에 걸쳐 레인이 수평 쪽으로 돌아오고(기울기의 35%), 순간 연출(범프 · 흔들림)이 줄고, 색이 빠졌다가 0.42초에 걸쳐 돌아옵니다. 한 프레임에 튀지 않고(가시기 전에 또 놓쳐도 그때의 값에서 이어 오름), 장면이 잡고 있는 시야(얼마나 가까운지 · 내려다보는 각)는 건드리지 않습니다. 놓친 직후에 화면 크기가 바뀌면 레인을 다시 읽어야 하기 때문입니다.
- **FEVER**: 켜져 있는 동안 배경의 빛과 채도가 오르고 화면 양옆으로 빛줄기가 올라갑니다.
- 점수나 판정에는 아무것도 하지 않습니다.

### 그리는 것

| 층 | 무엇 | 코드 |
|---|---|---|
| 카메라 | 줌 · 기울기 · 다이브 · 흔들림(`CameraPoseFx`에 `shiftX` · `shiftY` 추가) | `PlayController.cameraAt` → `TrackRenderer` |
| 통합 HDR 배경 | 곡 그림으로 만든 움직이는 그림 넷(drift · kaleido · tunnel · prism), **배경 전용 방사형 충격파 굴절**, 레인 뒤 HDR 섬광을 메인 `TrackRenderer` 단일 WebGL2 컨텍스트의 `HalfFloatType` 전용 버퍼(`backdropMaxPx` 상한 1280/960/640px, 0× MSAA)에 그림(별도 배경 `<canvas>` 폐기). 레인 끝(`TrackRenderer.trackEndNow`) 추적, 시계 방향 기울기(`mat2(cr, sr, -sr, cr)`), GPU HSV 색 돌림(`uPicTurn`), 터널 링·포털·드롭 빛줄기·충격파 림·FEVER 커튼을 선형 HDR(`> 1.0`)로 방출. 3D 트랙·판정선·노트는 굴절 대상에서 완전 제외(판정선 이동 0px) | `render/stageBackdropPass.ts` (단독 미리보기/테스트용 `stage/backdrop.ts` 유지) |
| 분할 패스 GPU 후처리 (Phase 1) | 노트·기어·레인 바닥(`LANE_TINT` 등)·마디선은 기본 sRGB 프레임버퍼에 직접 그려(네이티브 MSAA + sRGB 알파 블렌딩) SDR 색감과 반투명 혼합을 1:1(`<= 2/255`) 그대로 보존. 별도 `HalfFloatType` 1/2 해상도 버퍼에서 배경의 순수 HDR 초과분(`threshold 1.0`, `knee 0`, 13-tap Karis 프리필터)과 전용 발광 씬(`bloomScene`: 판정선·샤인·타격·플래시·홀드·플로우·키빔만 포함, 노트·기어 제외)을 3~5단 Dual-Kawase Bloom으로 합성해 화면에 가산 블렌딩(가장자리 UV 클램프 방사형 색수차, 투명 BGA 유효 premultiplied 알파). 소프트웨어 렌더러·`낮음` 프리셋은 자동 바이패스 | `render/postFx.ts` (`PostPipeline`) |
| HUD 아래 / 위 및 색 룩 | 레터박스 바 · HUD 위 옅은 섬광(합성 전용 transform/opacity) 및 `FILTER_REST` 밖에서만 걸리는 경량 CSS `saturate`/`invert hue-rotate`(SVG `<filter>` / `url(#...)` 및 구형 2D `.stage-lines` 캔버스 완전 폐기). `.play-stage`에 걸려 HDR · BGA 영상 · `낮음`/소프트웨어 대체 모드 모두에서 배경과 레인의 채도·반전이 일치함(대체 모드에서는 의도적으로 색수차를 생략하고 채도·반전만 적용). 통합 HDR 배경이 꺼졌을 때만 레인 뒤 섬광·워시·비네트 DOM 폴백 | `stage/layers.ts` (`.stage-back`, `.stage-under`, `.stage-over`) |
| 3D 입체 타격 · 셰이더 키빔 · 판정선 파동 (Phase 2) | **① 3D 입체 타격 이펙트**: 모두 낙하 노트(`renderOrder 4`)와 `SUDDEN+`/`HIDDEN+` 커버(`renderOrder 9`) 아래에 배치해 연타 노트 가독성을 유지 — 원근 압축 바닥 충격파(`renderOrder 2.8`, Z 0.6×), 중공 프레넬 3D 수직 라이트 필라(`renderOrder 2.95`), 트랙 폭 클램프 수평 아나모픽 렌즈 플레어(`vfx_flare`, 프리즈매틱 색분산 + 28ms 창 동시치기 브리지 플레어). **② GPU Instanced 3D 스파크(`SparkField`)**: 1,024 슬롯 링 버퍼 · 단일 드로우콜 · `renderOrder 2.98` · 좌우 대각선 V-팬 탄도 분사(충격파·빛기둥·스파크 모두 커버 `renderOrder 9` 아래에 배치되어 `SUDDEN+`/`HIDDEN+` 커버 영역만 가리고 판정선 및 하단 이펙트는 온전히 유지). **③ 판정 등급별 시각 차별화 & 접근성**: `MAX 100%` > `MAX 90%` > `GOOD` / `MISS`(크림슨 깨진 링 + 하향 파편). `번쩍임 줄이기` 모드에서는 필라·플레어 및 Phase 2 HDR 블룸을 꺼 WCAG 2.3.1 10° 창 섬광 면적을 기준의 30% 미만으로 유지하며, 커스텀 스킨 플립북 타격 그림은 원형 강도를 보존. **④ 다층 GLSL 셰이더 키빔**: 플로우맵(`vfx_flow`) 상승 에너지 커스틱·사이드 레일 엣지 발광·스캔라인 + `SUDDEN+`/`HIDDEN+` 월드-Z 클리핑. **⑤ 판정선 국소 발광 파동**: 판정선 좌표 고정(이동 0px), 최대 12개 동시 전파 파동 + 동시치기 보강 간섭. 유휴 프레임에서는 모든 메시 `visible = false`로 0/255 SDR 보존 유지. 1K~2K 텍스처 아틀라스 파이프라인(`scripts/assets/make_vfx_textures.py` + `build_vfx_textures.py`, Gemini Image API `GOOGLE_API_KEY`/`GEMINI_API_KEY`, 런타임 `import.meta.env.BASE_URL` 기준 경로). 2026-12-12부터 링·플레어 전부와 노이즈 R·G, 흐름 B는 Gemini 생성 원본(`assets-src/vfx/`)에서 만듦: 셰이더가 채널마다 다른 값을 읽으므로(링 R 중심선 · G 광륜 · B 광선, 노이즈 R 플라스마 · G 커스틱 · B 입자, 흐름 RG 속도 · B 리본) 그림을 그대로 넣지 않고 정렬(링 중심선 r = 0.68, 플레어 가로 줄기를 가운데로 · 2:1 크롭) · 반복 텍스처 이음매 제거(주기 + 매끈 성분 분해) · 채널마다 절차적 텍스처의 평균과 99.5% 값에 맞춤(노트 대비 · 섬광 면적 기준 유지)을 거쳐 담음. 흐름 RG 속도와 노이즈 B 입자는 절차적 그대로. 원본이 없으면 전부 절차적 | `render/hitVfx.ts`, `render/sparkField.ts`, `render/keyBeamFx.ts`, `render/judgeRippleFx.ts`, `render/vfxTextures.ts` |
| 실시간 FFT 리액터 · 3D 사이버 무대 · AI 스테이지 디렉터 (Phase 3) | **① 4-Band FFT + Onset Flux 리액터(`AudioReactor`)**: `AudioEngine.analyser`(1024 FFT, smoothing 0.62)에서 `subBass`(20–110Hz)·`bass`(110–300Hz)·`mid`(300–2500Hz)·`high`(2500–12000Hz) + 적응형 양(+) 스펙트럼 플럭스 온셋 + 8-로그밴드 EQ 바를 프레임당 0 할당으로 추출. **② 트랙 외곽 3D 사이버 무대(`CyberStage3D`)**: 트랙 바닥(`renderOrder 0`) 뒤 음수 계층(`-3.0..-1.5`)과 `bloomScene` 트랙 차폐 매트(`renderOrder -0.2`)로 노트 하이웨이 내부 침범을 차단하고, 측면 HUD(`SCORE`/`SPEED`·`FEVER`/`CLEAR` 게이지) 영역 바깥(`x >= halfW + 3.65`, 아치 근접 페이드 `z -9.0..-16.5`)에 8개 원근 네온 게이트 아치, 6개 볼류메트릭 스포트라이트 + 6개 스위핑 콘서트 레이저, 16개 3D 오디오 리액티브 EQ 필라, **120개 GPU Instanced 3D 워프 스피드 빔(기존 2D `.stage-lines` 전면 교체)**, 레일 외측 언더글로우(`renderOrder 0.5`)를 배치. 이펙트 품질(`ultra`/`high`/`medium`/`low` 및 `PaceWatch` 하향)에 따라 게이트·조명·워프 인스턴스 수를 자동 축소. `번쩍임 줄이기`(워프 `<= 0.25`, 레이저 고정/감쇄, 블룸 `0.25×`) 및 `동작 줄이기`(`still`: 셰이더 `uTime`·아치 맥동·EQ 높이·오디오 흔들림·워프 전부 완전 고정) 준수. **③ Gemini API 곡별 AI 스테이지 디렉터**: 서버 `GET /api/songs/{id}/stage-script`는 환경 변수(`GOOGLE_API_KEY`/`GEMINI_API_KEY`, `GOOGLE_CLOUD_PROJECT` 시 Vertex AI)가 설정돼 있을 때 곡당 1회 `x-goog-api-key` 헤더로 Gemini를 호출해 무드·건축 양식·팔레트(포화 빨강 `R/(R+G+B) >= 0.78` 차단)·레이저 패턴·구간 조명 큐를 생성하고, 성공한 Gemini 결과만 `stage_script.json`에 영구 캐싱함(프롬프트에는 BPM·길이·구간 구조만 전송하며 **곡 제목·아티스트는 절대 외부 전송하지 않음**). 키 미설정·오프라인·오류 시에는 디스크에 잠그지 않고 결정론적 폴백을 반환해 추후 키 설정 시 자동 업그레이드되며, 키가 있더라도 환경 변수 **`GRG_STAGE_AI=0`**으로 런타임 Gemini 호출을 끌 수 있음(E2E 서버는 키와 `GRG_STAGE_AI=0`을 명시 차단) | `audio/audioReactor.ts`, `render/cyberStage.ts`, `stage/aiDirector.ts`, `server/rhythm_server/stage_director.py` |
| 3D 사이드 FX 리본/아크 & FX GPU 화면 동기화 (Phase 4) | `FxRack.visualAt(songNow)`(10종 효과: `filter`·`hpf`·`phaser`·`flanger`·`bitcrush`·`retrigger`·`gate`·`echo`·`sidechain`·`tapestop`)를 0 할당으로 **① 3D 사이드 에너지 리본 & 외곽 플라스마 아크(`FxRibbon3D`)**와 **② 배경 전용 GPU 포스트 싱크(`BACKDROP_DISPLAY_FRAGMENT` & `StageBackdropPass`)**에 동시 연동. 좌/우 FX 레인을 독립 구동하고 에코 잔향 꼬리까지 이어 표현하며, LPF 수축·HPF 리프트·Retrigger 외곽 희소 수평 티어라인(1/7 밴드, `<= 0.010` UV, `<= 1.82Hz` 시드 스텝 + 일정 색분산으로 고대비 재킷·밝기 1.0에서도 WCAG 2.3.1 준수; 빠른 조각 박자는 소면적 3D 리본 셰브론이 담당)·Bitcrush 배경 픽셀화·Gate 휘도 보존 색변조(`ΔL < 0.05`)·Phaser/Flanger 스윕·Sidechain 호흡·Tape-Stop 흐름 감속/채도 저하를 **3D 트랙 뒤 배경 패스에만 적용**해 판정선 이동 `0px` 및 외곽/내측 노트 대비 `>= 7.0:1`을 유지. 리본/아크 모두 소면적·비적색 팔레트(`R/(R+G+B) <= 0.62`)로 10Hz 고속 게이트/리트리거에서도 WCAG 2.3.1 섬광 안전을 지키며, `번쩍임 줄이기`에서는 스트로브·글리치를 끄고 `동작 줄이기(still)`에서는 통합 배경 흐름(`StageBackdropPass`)과 모든 FX 애니메이션을 함께 고정. 캔버스 `data-fx-visual` 텔레메트리 제공 | `render/fxRibbon3d.ts`, `render/postFx.ts`, `render/stageBackdropPass.ts` |
| 판정 글린트 · 마일스톤 · FEVER 진화 · 시네마틱 & Gemini 엠블럼 (Phase 5) | **① 판정 텍스트 메탈릭/홀로그램 스윕 글린트 & 등급별 모션**: `Hud.ts`가 모든 타격을 `max100`/`max90`/`good`/`miss`로 분류해 `data-grade`와 합성 전용(0 레이아웃) 대각선 글린트(`.hud-judge-glint`) 및 등급별 탄성·반동 모션(`JUDGE_MOTION`)을 적용(커스텀 스킨 `[data-fill]` 보존). **② 50/100/200/500/1000+ 콤보 마일스톤 외곽 라이트 버스트**: `CinematicFx3D`가 트랙 바깥 음수 계층(`renderOrder -1.1`, 600ms 쿨다운)에서 좌우 대칭 3D 셰브론 윙 파동 + 외곽 엠블럼 오라를 펼치고, HUD 콤보 링 펄스를 연동해 노트 대비 `>= 7.0:1`을 유지. **③ FEVER 쇼크웨이브 컷인 & x2~x5 3D 무대 진화**: 발동·배율 상승 시 화면 상단 안전대(`top: 14%`)에 Gemini `emblem_fever` 마스크가 들어간 아케이드 홀로그램 컷인(`.hud-fever-cutin`)과 3D 중공(hollow) 쇼크웨이브 링을 동시 발화하고, `CyberStage3D`와 외곽 3D 엠블럼이 `x2`(시안 오버드라이브) → `x3`(바이올렛 서지) → `x4`(솔라 골드) → `x5`(프리즈매틱 어센션, `<= 0.08Hz` 완만 드리프트)로 단계 진화(`data-fever-tier` 텔레메트리). **④ 인트로 · 클리어 · 풀콤보 · ALL PERFECT · TRACK CRASH 3D 파쇄 시네마틱 & Gemini 2K 엠블럼 4종**: `scripts/assets/make_emblems.py` + `build_emblems.py`로 생성한 `client/public/emblems/emblem_{fever,milestone,clear,crash}.webp`(512×512 RGBA, 절차적 폴백 포함, `BASE_URL` 기준 로드)를 HUD 램프 오라와 3D 호라이즌 크레스트에 적용. `TRACK CRASH` 시 64개 GPU Instanced 3D 흑요석 파쇄 파편 + 48개 합선 스파크가 균열을 따라 분출되며, `CLEAR`/`MAX COMBO`/`ALL PERFECT`에서는 상승 축하 불꽃 엠버가 외곽 레일을 타고 오름. 전 팔레트 `R/(R+G+B) <= 0.62`, `번쩍임 줄이기`(10° 창 `<= 11,000px`), `동작 줄이기(still)`(모션·파쇄 완전 정지) 준수 | `render/cinematicFx.ts`, `render/emblemTextures.ts`, `render/cyberStage.ts`, `ui/Hud.ts`, `scripts/assets/make_emblems.py`, `scripts/assets/build_emblems.py` |

곡의 색(`stage/palette.ts`)은 곡 그림의 주색 · 그와 50° 이상 떨어진 둘째 색 · 강조색입니다. 색이 거의 없는 그림은 곡 번호에서 색을 정합니다.

**재킷이 없는 곡**(또는 재킷을 읽지 못한 곡)은 기존 사전 생성 추상 배경 8종을 폐기하고, 곡 번호에서 결정론적으로 생성한 어두운 시드 팔레트 그라데이션(`colors`)을 안전 폴백으로 유지합니다. 배경 캔버스의 `data-stage-picture`(또는 `data-picture`)는 재킷 로드 후 `jacket`, 읽기 전/미보유 시 `colors`를 기록합니다.

층은 한 번 만들고 불투명도와 transform만 바꿉니다. 배경은 프레임이 느리면(평균 간격이 28ms와 화면 주기의 1.5배 중 큰 쪽을 2초 넘게 넘으면: 30Hz 화면의 33ms는 느린 것이 아님) 작게 · 드물게 그리고(960px 매 프레임 → 640px 2프레임마다 → 384px 3프레임마다), 가장 작게 그려도 느리면 배경을 끄고 곡 그림의 흐린 정지 장면으로 돌아갑니다(`PaceWatch`, 캔버스의 `data-stage-backdrop`이 `off`). 다음 플레이는 지난 플레이가 끝난 단계보다 한 단계 좋게 시작합니다. **그래픽 카드 없이 그리는 브라우저(SwiftShader 등)에서는 배경을 그리지 않습니다**: 가장 작게 그려도 레인의 프레임이 절반이 되었습니다(이 저장소의 e2e 환경이 그렇습니다). WebGL 2가 없어도 같습니다. 그래픽이 끊겼다 돌아오면 스스로 다시 준비합니다.

### 설정 (설정 → 연출·배경)

| 항목 | 값 | 하는 일 |
|---|---|---|
| 이펙트 품질 | 최상 · 높음(기본) · 보통 · 낮음 | HDR 배경 해상도 상한(`backdropMaxPx`: 2560/1920/1280/0px, 0× MSAA) 및 1/2 해상도 Dual-Kawase Selective Bloom 단수(5/4/3/0) 제어. `낮음` 및 소프트웨어 렌더러(SwiftShader 등)는 오프스크린 패스 자동 바이패스(`PaceWatch`가 프레임 저하 시 단계적으로 하향) |
| 스테이지 연출 | 끔 · 약하게 · 보통(기본) · 강하게 | 카메라 0.55배 · 1배 · 1.5배. 강하게만 스핀과 반전(스핀은 카메라 연출이 45% 이상일 때만: 한 바퀴는 줄여서 돌 수 없어, 그보다 낮으면 스핀 자리에 보통의 움직임이 들어감). 끄면 플레이 중 스테이지 배경·외곽 3D 무대·FEVER/마일스톤 연출을 모두 끄고 채보 카메라 신호만 유지하되, 곡 종료 시네마틱(CLEAR/FC/AP/TRACK CRASH)은 그대로 재생 |
| 스테이지 배경 | 켬(기본) · 끔 | 끄면 움직이는 셰이더 배경과 외곽 3D 무대(`CyberStage3D`)를 모두 숨기고 고해상도(`480×270`) 정지 재킷 배경만 표시. 배경 영상이 있는 곡은 영상 |
| 카메라 연출 | 0–100% (기본 60%) | 연출의 카메라를 60% 기준으로 늘이고 줄임. 0이면 카메라는 서 있고 빛과 배경만 |
| 번쩍임 줄이기 | | 섬광 0.35배, 반전과 색 번짐 없음, 카메라 절반 |
| 배경 밝기 | | 배경의 밝기(35%면 배경은 66%: 움직이는 배경은 정지 그림보다 밝아야 읽힘) |
| 동작 줄이기 (시스템) | | 카메라가 움직이지 않음 |

연출이 켜지면 채보에 든 카메라 신호(`effects`)는 쓰지 않습니다(연출이 곡 전체에서 카메라를 직접 짭니다). 콤보 100마다의 펄스와 놓친 뒤의 수평은 그대로입니다. 싱크 테스트에는 연출이 없습니다.

## 3. FX 사운드 (`client/src/audio/fxRack.ts`, `client/src/audio/fxCore.ts`)

효과는 레인과 롱노트 길이, 노트가 든 32박 구간으로 정해집니다. 한 구간 안에서는 같은 효과가 이어지고 구간이 바뀌면 다음 효과로 넘어갑니다(왼쪽은 8구간, 오른쪽은 2구간마다 한 바퀴). 같은 채보는 언제나 같은 효과입니다. 구간 첫 박에서 1/32박 앞까지의 노트는 그 구간에 넣습니다(채보 시각은 ms로 반올림됨).

| 레인 | 롱노트 길이 | 효과(구간 순서) |
|---|---|---|
| 왼쪽 FX | 모두 | 필터 → 하이패스 → 페이저 → 비트크러셔 → 필터 → 하이패스 → 플랜저 → 비트크러셔. 2박보다 짧은 노트는 페이저·플랜저 대신 필터, 워클릿이 없으면 비트크러셔 대신 필터 |
| 오른쪽 FX | 1.5박 미만 | 리트리거 → 에코. 되풀이할 것이 없으면(워클릿이 없고 키음 채보라 곡 버퍼가 들리는 소리와 다름) 리트리거 대신 빠른 게이트(박의 1/4마다 앞 절반) |
| 오른쪽 FX | 1.5박 이상 | 게이트 → 사이드체인. 노트 아래에 다른 노트가 하나도 없는 롱노트(브레이크)는 워클릿이 있으면 테이프 스톱 |

| 효과 | 소리 |
|---|---|
| 필터 | 로우패스가 노트 가운데까지 480Hz로 닫혔다가 끝에서 다시 열림(Q 2.4) |
| 하이패스 | 노트 시작 60Hz에서 끝 1.6kHz까지 음높이로 고르게 올라가고(Q 1.4), 끝에서 바로 열려 다음 박에 저음이 돌아옴 |
| 페이저 | 올패스 6단(900Hz, ±1500센트)을 2박에 한 번 오르내림, 음악의 절반이 지나감 |
| 플랜저 | 0.5~5.5ms 지연을 한 마디에 한 번 오르내림, 음악의 절반이 지나감. 피드백 없음: 루프 안의 지연은 렌더 퀀텀(2.67ms)보다 짧아질 수 없어 스윕의 짧은 쪽을 잃기 때문 |
| 비트크러셔 | 8kHz로 붙잡고 6비트로 계단을 만듦(워클릿) |
| 리트리거 | 노트 시작의 조각(박의 1/4)을 되풀이, 조각마다 앞 70%만. 워클릿이 있으면 버스(곡과 키음)를 받아 되풀이하고, 없으면 곡 버퍼를 둘째 소스로 되풀이 |
| 에코 | 3/4박 뒤에 되풀이, 되풀이마다 0.45배(3.2kHz 로우패스), 음악 옆에 0.6. 노트가 끝나면 새로 받지 않고 남은 울림은 사라질 때까지 둠 |
| 게이트 | 박의 반마다 앞 절반만 소리 |
| 사이드체인 | 박마다 0.22까지 3ms에 내려가 박의 8% 동안 머물고, 박의 20%를 시간 상수로 올라옴 |
| 테이프 스톱 | 노트 길이의 3/4(최대 4박)에 걸쳐 테이프처럼 느려지고 낮아져 멈춤(속도 40% 아래에서는 소리도 줄어듦), 노트 끝까지 무음, 끝에서 음악이 그때 자리로 돌아옴(워클릿) |

워클릿(`FxCoreDsp`)은 버스의 최근 4초를 링 버퍼에 두고, 받은 시각(컨텍스트 초)을 컨텍스트 프레임 위에 놓습니다. 메시지가 오디오 스레드에 늦게 닿아도 효과는 랙이 놓은 자리에 걸리고, 조금 늦게 잡은 리트리거는 이미 지나간 조각을 링 버퍼에서 가져옵니다. 일시정지 뒤 다시 시작하면 곡이 컨텍스트 시간 위에 새로 놓이므로(`AudioEngine.playingSince`), 그보다 앞의 버퍼는 곡이 아닙니다. 그때 다시 거는 효과는 워클릿이 곡을 가진 곳부터 시작하고, 리트리거는 노트 격자의 다음 조각부터 시작합니다. 워클릿 모듈은 `FxCoreDsp` 클래스의 소스를 Blob으로 올린 것이라 단위 테스트가 오디오 스레드와 같은 코드를 돌립니다. 배포 빌드에서는 이 클래스가 이름 없는 클래스가 되므로 클래스 안에서 자기 이름을 쓰지 않습니다. AudioWorklet이 없는 곳에서는 Web Audio 노드만으로 연주합니다.

- 효과는 플레이어가 겁니다. 롱노트를 잡으면 걸리고(`holdStart`), 떼거나 놓치면 그 순간 원래 소리로 돌아옵니다(`holdEnd`). 오토 플레이와 리플레이에서도 같습니다.
- 효과가 없는 동안 음악은 건드리지 않습니다. 음악은 제 길(`dry`)로 그대로 지나가고 효과 길(필터 · 페이저와 플랜저 · 에코)은 무음입니다. 워클릿도 들어온 것을 그대로 내보내, 출력이 원래 음악과 샘플 하나 다르지 않습니다(E2E로 확인). 효과는 4ms 크로스페이드로 넘어갑니다. 효과 길에서도 필터는 필터 · 하이패스 효과가 걸려 있을 때만 지나갑니다(게이트 · 리트리거만 걸린 곡은 필터를 거치지 않음: 열린 필터도 맨 위 대역은 조금 건드림).
- 리듬 효과는 노트 시작부터의 채보 격자에 놓여, 조금 늦게 잡아도 박에 맞춰 끊기고, 조금 일찍 잡으면 노트와 함께 시작합니다(그때까지는 곡이 그대로). 격자는 오디오가 지금 렌더링하는 곡 시각으로 잡습니다: 지금 들리는 시각은 출력 지연만큼 뒤라서, 그 시각으로 잡으면 조각과 그 끊김이 지연만큼 어긋납니다.
- 노트의 끝에서는 누르고 있든 아니든 격자에 맞춰 곡이 돌아옵니다(게이트가 열리고, 리트리거가 끝나고 곡이 돌아옴). 끝까지 누른 롱노트의 '뗌'은 끝난 뒤 한 프레임과 출력 지연만큼 늦게 알 수 있어, 그것을 기다리면 다음 박의 머리가 잘립니다.
- 리트리거가 들어올 때 조각은 곡이 내려가는 것과 같은 빠르기(4ms)로 올라옵니다: 그 순간 둘은 같은 소리라, 합이 곡의 크기 그대로입니다. 필터를 중간에 떼면 그때의 위치에서 12ms에 걸쳐 열립니다.
- 일시정지와 플레이의 끝에서 모든 효과가 풀립니다. 일시정지에서 돌아오면, 아직 누르고 있는 롱노트의 효과는 곡이 멈췄던 자리로 돌아온 순간(키 판정이 다시 열리는 때) 다시 걸립니다. 필터는 노트의 가운데를 지나서 다시 잡으면 그 시각의 자리까지 60ms에 내려간 뒤 노트 끝에 맞춰 열립니다.
- 효과가 걸리고 풀릴 때마다 길(곡 · 효과, 필터 · 우회, 리트리거가 곡을 끊는 예약)을 그때 걸려 있는 효과 전부에서 다시 놓습니다(`route`). 한 효과를 떼어도 다른 효과의 예약은 지워지지 않습니다.
- 빠른 템포에서는 조각이 70ms보다 짧아지지 않게 박의 1/2을 씁니다.
- 설정 → 소리 → FX 사운드(기본 켬). 캔버스의 `data-fx`가 지금 걸린 효과를 말합니다.
- 화면 연동은 `FxRack.visualAt(들리는 곡 시각)`으로 읽습니다. 로우패스가 닫힌 정도 · 하이패스가 올라간 정도 · 게이트가 막은 동안 · 리트리거의 몇 번째 조각과 그 안의 위치 · 페이저와 플랜저의 스윕 · 비트크러셔 · 에코와 그 잔향 · 사이드체인이 내린 정도 · 테이프가 멈춘 정도를 노트 격자에서 계산해 돌려줍니다(매번 같은 객체).

엔진에는 음악 볼륨과 시각화 analyser 사이에 끼우는 자리(`AudioEngine.setInsert`)와 곡 버퍼 · 배치(`songBuffer` · `songPlacement`), 곡을 마지막으로 시작한 컨텍스트 시각(`playingSince`)이 있습니다. 곡과 노트 키음은 함께 그 아래를 지나고, 효과음(`sfxBus`)과 메뉴 소리(`uiBus`)는 지나지 않습니다. 시각화도 효과가 걸린 소리를 봅니다.

### Phase 6 오디오 SFX · 아나운서 파이프라인

- **오프라인 생성·마스터링 (`scripts/assets/make_sfx.py`):** `ELEVENLABS_API_KEY`(`xi-api-key` 헤더)가 있으면 ElevenLabs Sound Effects / TTS API로 생성하고, 없으면 상업급 멀티레이어 절차적 합성 폴백으로 28종 48 kHz 16-bit PCM WAV(`client/public/sfx/` + `manifest.json`)를 생성합니다. 두 경로 모두 20 Hz DC 차단 → **0 ms 어택 트림**(타격음 `<= 0.15 ms`) → **ITU-R BS.1770-4 K-가중 LUFS 정규화**(타격음/이벤트 `-14 LUFS`, 메뉴 `-16 LUFS`, 아나운서 `-13 LUFS`) → **4× 오버샘플 `-1.2 dBTP` 트루피크 리미터**를 거칩니다.
- **런타임 엔진 (`client/src/audio/sfxBank.ts`):** 앱의 단일 `AudioContext`(`AudioEngine.ctx`) 위에서 동작하며, `sfxBus → softLimiter`로만 흘러 `FxRack`의 LPF/게이트/테이프스톱에 영향을 받지 않습니다. 디코드 완료 전에도 제로 레이턴시 Web Audio 합성이 즉시 대체합니다.
- **탑재 구성:**
  - **타격음 5종 팩**(`hitSoundPack`: `아케이드` · `사이버` · `메카니컬` · `크리스털` · `드럼`, 설정 → 소리에서 실시간 미리듣기 지원, 동시치기 `1/√n` 헤드룸 스케일링)
  - **하이테크 메뉴음 7종**(`uiSound.ts`의 순수 사인파 전면 교체: 디코드된 사이버 글래스 WAV + 필터드 트라이앵글/FM/택타일 클릭 Web Audio 합성)
  - **플레이·결과 이벤트 SFX 10종:** FEVER 발동/단계 상승(배율별 피치 상승), 50–1000+ 콤보 마일스톤(티어별 피치 상승), FX 롱노트 개시/해제 스위치, CLEAR · MAX COMBO · ALL PERFECT 팡파르, TRACK CRASH 파쇄/전원 다운, 결과 화면 랭크 스탬프 & NEW RECORD 차임
  - **아나운서 보이스 6종**(`announcerVoice` ON/OFF, 기본 끔 — ElevenLabs 실제 음성 자산 생성 전까지는 합성 음성 폴백, 모노포닉 25 ms 크로스페이드 교체): `READY` · `FEVER` · `FULL COMBO` · `ALL PERFECT` · `TRACK CLEAR` · `TRACK CRASH`

### Phase 7A 전 스킨 노트 · 롱노트 · 사이드 FX 2K 리빌드 및 실시간 GLSL 셰이더

- **2K 텍스처 전수 리마스터 (`scripts/assets/make_notes_p7a.py`):** 9종 바+롱노트(`solid`/`flat`, `prism`, `sky`, `fire`, `aqua`, `steel`, `noir`, `wire`, `astral`), 4종 AI 로고 노트 재질(`gpt`, `gemini`, `grok`, `claude`), 2종 사이드 FX(`bar`, `dots`) 총 15종을 `gemini-nano-banana-3` 2K로 업그레이드하고 기존 `manifest.json` 규격(`1024×256`, `512×256`, `512×512`, `1024×512`, `256×128`)으로 빌드했습니다. `side/bar.png`는 수직 이음매 없는 128px 홀로그램 대각 메쉬 타일을 보존합니다.
- **실시간 노트·롱노트·사이드 FX GLSL 레이어 (`client/src/render/noteShaderFx.ts`):** 추가 드로우콜 없이 `tintMaterial()` 내부 sRGB `[0, 1]` 범위에서 동작합니다.
  - **탭 노트 (`tap`):** 판정선 하단 36% 접근 구간에서 대각 광학 스페큘러 스위프와 하단 타이밍 엣지 미세 글린트.
  - **롱노트 (`long-idle`/`long-held`):** 양측 네온 사이드 튜브 + 상향 플라스마/셰브론 에너지 흐름(홀드 시 가속·강화, 미스 시 즉각 정지·디밍).
  - **사이드 FX (`side-tap`/`side-idle`/`side-held`):** 양단 레이저 브래킷 강조 + 미세 홀로그램 스캔라인(하단 키 노트 가독성 보존).
  - **품질·접근성 불변식:** 모든 품질 프리셋에서 동일 연산으로 동작해 `높음`↔`낮음` SDR 1:1(`<= 2/255`)을 유지하며, 일시정지(`moving=false`)에서는 시간을 고정하고, `동작 줄이기(still)`에서는 키빔·노트 셰이더 시간·에너지 `0`으로 완전 정지하며 `번쩍임 줄이기`에서는 시간 고정·정적 미세 광택(`0.18`)으로 억제합니다.

### Phase 7B 전 13종 기어 패널 2K 리빌드 · 3D 아케이드 키캡 · 사이버 레일 · FFT/FEVER 기어 라이팅 · 광학 레이저 판정선

- **전 13종 기어 패널 2K 리마스터 (`scripts/assets/make_panels_p7b.py` → `build_skin_panels.py`):** `standard`, `prism`, `sky`, `fire`, `gpt`, `gemini`, `grok`, `claude`, `aqua`, `steel`, `noir`, `wire`, `astral` 전 13종 하단 덱 패널을 Vertex AI `gemini-nano-banana-3` 21:9 2K(`3061×1312` → `deckPanels.json` 정확 해상도 `2048×876`/`869`/`977`)로 리마스터링했습니다. 기존 `PANEL_MARKS` 라이트 앵커와 테마 모티프를 픽셀 단위로 보존하며, 특히 기본 `standard` 덱을 어쿠스틱 스피커 그릴·카본 윙·CNC 스모크 글래스·리세스 시안 LED 바로 전면 격상했습니다.
- **3D 베벨 아케이드 키캡 & 백라이트 타격 발광 (`client/src/render/deckArt.ts`):** `standard` 키캡을 리세스 키웰 소켓 + 2단 경사 가공 크라운 + 상단 타이밍 엣지 마이크로 LED 슬릿 구조로 개선하고, `paintLitKey()`에 중앙 광학 LED 디퓨저 코어·상단 광택 베벨을 추가했습니다.
- **사이버 트랙 레일 (`GEAR_FRAMES.standard`):** CNC 브러시드 티타늄 경사 단면, 반복 마이크로 틱 노치, 이중 코어 광학 시안 레이저 튜브(FEVER 시 고전압 백열 코어 강화)로 개선했습니다.
- **광학 레이저 판정선 & FFT/FEVER 기어 라이팅 (`TrackRenderer.ts`, `gearLights.ts`):** 판정선 양단 레일 접합부에 CNC 레이저 에미터 엔드캡 브래킷(수직 이동 `0px`)을 추가하고, `GearLightLayer.update()`가 실시간 FFT 저역(`bass`)·온셋(`onset`)·FEVER 배율(`x2`–`x5`)에 연동되도록 확장했습니다. `동작 줄이기(still)`에서는 판정선 쉬머·레일 스윕·덱 라이트를 모두 완전 정지(`<= 1/255`)하며 `번쩍임 줄이기`에서는 급격한 온셋 튐을 차단합니다.

### Phase 7C 전 13종 스킨 타격/홀드 FX 2K 리빌드 · 3D 롱노트 홀드 보텍스 · P2 고배속 롱노트 몸통 스무딩

- **전 13종 스킨 타격/홀드 FX 2K 리마스터 (`scripts/assets/make_skinfx_p7c.py` → `build_skin_fx.py`):** `basic`(`flash`), `prism`, `sky`, `fire`, `gpt`, `gemini`, `grok`, `claude`, `aqua`, `steel`, `noir`, `wire`, `astral` 전 13종 버스트·홀드 4×4 스프라이트 시트(총 26종)를 Vertex AI `gemini-nano-banana-3` 1:1 2K(`2048×2048`)로 리마스터링하고 6-레이어 `layerFx` WebP 아틀라스(`1152×768` / `768×512`)와 `manifest.json` 붕괴 곡선으로 재빌드했습니다.
- **실시간 3D 롱노트 홀드 보텍스 & 나선형 에너지 컬럼 (`client/src/render/holdVfx.ts`):** 롱노트 홀드 중 판정선 접합부에 `renderOrder 2.86` 바닥 역회전 플라스마 보텍스 링과 `renderOrder 2.88` 프레넬 중공 3D 나선형 에너지 컬럼을 실시간 구동하고, 콤보 틱(`holdTick`)마다 상승 충격파 링을 발사하며 HDR 선택적 블룸에도 연동합니다. 노트(`4`)와 커버(`9`) 아래에 배치해 다가오는 노트 가독성과 `HIDDEN+`/`SUDDEN+` 클리핑을 완벽히 보존하며, 유휴·`hitEffectSize='off'`에서 `0/255`, `동작 줄이기(still)`에서 컬럼 숨김·링 완전 정지(`<= 1/255`), `번쩍임 줄이기`에서 컬럼 숨김·정적 저강도 헤일로(`0.26×`)로 억제합니다.
- **P2 고배속(HI_SPEED 10) 롱노트 몸통 대비 완화 (`build_long_notes.py`, `noteShaderFx.ts`):** `fire`·`solid`(`flat`)·`prism`·`sky` 연속형 롱노트 몸통에 종방향 리플 스무딩(`smooth_y`)을 적용해 가로 네온 레일 선명도는 유지하면서 세로 얼룩 스크롤로 인한 WCAG 10° 창 동시 전이를 대폭 낮췄습니다.

### Phase 7D 전 스킨 최종 가독성 · 고배속 WCAG 2.3.1 매트릭스 게이트 · 쇼케이스 갤러리

- **전 14종 기어 · 13종 리빌드 테마 · 2종 사이드 FX 통합 감사 (`client/e2e/phase7dFinalGate.spec.ts`):** `standard`, `prism`, `sky`, `fire`, `gpt`, `gemini`, `grok`, `claude`, `aqua`, `steel`, `noir`, `wire`, `astral`, `piano` 및 `6K+FX bar`/`dots` 전 조합을 실제 디코드 아틀라스 + HDR + 3D 홀드 보텍스 + FFT/FEVER 조명으로 렌더링해 WebGL 에러 0건, 판정선 수직 이동 **`0.02px` @1080p**(`< 1px`), 인접 레인 대비 `14.64:1` / `8.96:1`, 홀드 중인 `side/bar`·`side/dots` 하단 키 노트 대비 `8.06:1` / `9.10:1`, 롱노트 해제 직후 40ms 동일 레인 대비(`HoldVfx 켬 2.96:1` vs `끔 2.85:1`, 추가 저하 없음)를 검증했습니다.
- **고배속(HI_SPEED 10, `500ms`) × `fire`/`flat` 롱노트 × 홀드 FX × `번쩍임 줄이기` 켬·끔 60fps WCAG 2.3.1 매트릭스:** 6K+FX 200 BPM 킥 + 0.25박(75ms) 홀드 틱 + FEVER x5 포함 7종 극한 시나리오 전 항목에서 **0회/초**, 341×256 10° 창 최대 동시 전이 `1,788px`–`8,572px`(한도 `21,760px`의 8–39%, `번쩍임 줄이기` 전 항목 `<= 7,380px`)로 안전 여유를 확보했습니다.
- **실플레이 상업 쇼케이스 & Before/After 갤러리 (`client/test-results/phase7d-shots/`):** 4K/6K+FX 기본·`fire`·`astral` 실플레이 4종(HUD 비겹침 + WebGL 에러 0건), 16-타일 전 스킨 컨택트 시트, Phase 0 → Phase 1–6 → Phase 7D 진화 비교 배너를 수록했습니다.

### 스테이지 속도감 개편 · 단일 엔딩 통합 · 고해상도 배경 업그레이드 (`feat/stage-velocity-polish`)

- **스테이지 설정 마스터 OFF 연동 (`PlayController.ts`, `TrackRenderer.ts`, `cyberStage.ts`, `cinematicFx.ts`):** `스테이지 연출`을 끄거나(`stageFx='off'`) `스테이지 배경`을 끄면(`stageBackdrop=false`) 셰이더 배경과 외곽 3D 무대(`CyberStage3D`)가 모두 즉시 숨겨집니다(`0` 드로우콜, `data-cyber-stage="off"`). `스테이지 연출`을 끌 때 플레이 중 외곽 FEVER/마일스톤/인트로 시네마틱도 함께 꺼지지만, 곡 종료 연출(CLEAR · HARD · MAX COMBO · ALL PERFECT · TRACK CRASH)은 그대로 유지됩니다.
- **종료 연출 단일화 (`Hud.ts`, `styles.css`, `PlayController.ts`, `TrackRenderer.ts`):** Phase 5 `CinematicFx3D` 3D 종료 엠블럼·상승 불씨·3D 크리스털 TRACK CRASH 파쇄와 겹치던 기존 2D 인장(`.hud-lamp-seal`)·링(`.hud-lamp-ring`)·폭발(`.hud-lamp-burst`)·스파크(`.hud-lamp-sparks`)·콤보 비행(`.hud-lamp-fly`)·중복 CSS 엠블럼(`.hud-lamp-emblem`)·레인 타격 웨이브(`wave()`)·평면 레인 균열(`TrackRenderer.shards`)을 전면 제거해 단일 시네마틱과 깔끔한 텍스트/캘리그래피만 출력합니다(결과 화면의 `result-seal`은 유지).
- **네온 터널 게이트 · 부유 EQ 기둥 · 한 점 방사형 빛줄기 전면 폐기 → B안 레일 밀착 3밴드 EQ + 기어 측면 3D 슬립스트림 파티클 (`cyberStage.ts`, `stageBackdropPass.ts`, `backdrop.ts`):**
  - 3D 네온 터널 아치 게이트, 16개 공중 EQ 기둥, 한 점에서 뻗는 스포트라이트·부채꼴 레이저·배경 `uBurstLight` 방사형 스포크(`ray`)·`kaleido` 방사 직선(`fold`)을 모두 삭제했습니다(드롭 버스트는 동심원 충격파 링 크레스트로 대체).
  - 트랙 양쪽 레일 외곽에 밀착된 저높이 **3밴드(저/중/고역) 종방향 글로우 바** 6개(지수 어택/릴리즈 스무딩), 기어와 레일 옆을 스쳐 지나가는 **280개 GPU 인스턴스 3D 슬립스트림 파티클**, 외곽 주변부 **144개 3D 워프 스트릭**, HI_SPEED 연동 동심원 배경 링과 레일 속도 눈금으로 속도감을 극대화했습니다.
- **배경 해상도 및 선명도 향상 (`postFx.ts`, `stageBackdropPass.ts`, `backdrop.ts`, `PlayBackground.ts`):** `backdropMaxPx`를 `2560/1920/1280/0`(기존 `1280/960/640/0`)으로, 셰이더 텍스처 캔버스 `PICTURE_PX`를 `1024×1024`(기존 `512×512`)로, 정지 배경 `PlayBackground`를 `480×270`(기존 `160×90`)으로 상향해 1080p/1440p 기하·링·엣지 선명도를 확보했습니다. 움직이는 재킷 텍스처에는 `1024px` 기준 `+1.0` 밉맵 보정과 고정 터널 스크롤 계수(`0.22/0.12`), 전경 폭 제한 얇은 동심원 링, `번쩍임 줄이기` 속도 상한(`<= 1.0`)을 적용해 기본 밝기(`0.35`)·`0.72`·`1.0` × `HI_SPEED 10` 전 14개 WCAG 2.3.1 게이트(`cyberStage.spec.ts`)를 통과합니다.

### 스테이지 디테일 2차 고도화 · AI 재킷 기반 1080p 파노라마 배경 (`feat/stage-polish-v2`)

- **무단차 연속 레일 광선 리본 & 키 입력 일렁임 파동 (`cyberStage.ts`, `TrackRenderer.ts`):** 좌우 3분할 단차 EQ 바를 좌·우 각 **단일 연속 풀렝스 리본**(`railRibbons`)으로 통합해 레일 이음매 단차를 `0%`로 없애고, `uBass`/`uMid`/`uHigh` 3대역을 가우시안 연속 가중치로 블렌딩합니다. 키 입력 상승 에지(`drawBeams`) 및 노트 타격(`hitEffect`)마다 `triggerRailKeyPulse()`로 4-슬롯 진행 파동(`uWavePos`/`uWaveAmp`/`uHitPulse`)과 유기적 일렁임 쉬머를 좌우 레일 리본·언더글로우에 전달합니다(`동작 줄이기` 완전 정지, `번쩍임 줄이기` `0.35×`).
- **FEVER · 콤보 마일스톤 · 판정 글린트 사각형 아티팩트 제거 (`cinematicFx.ts`, `styles.css`):** `MILESTONE_WING_FRAGMENT`를 타원형 셰브론 마스크(`length(ell)`)로 교체하고, `EMBLEM_CREST_FRAGMENT`·`SHOCK_HALO_FRAGMENT`에 원형 쿼드 경계 클램프(`quadClip`)와 노이즈 플로어 컷오프를 적용해 `PlaneGeometry` 사각 윤곽을 완전히 제거했습니다. `.hud-fever-cutin`의 상하 단단한 보더를 페더드 레이저 헤어라인(`::before`/`::after`)으로, `.hud-judge-glint`를 타원형 방사 페더 마스크로 교체했습니다.
- **음악 밀도·박자 연동 파티클 밀도 & 노트 속도 비례 이동 속도 (`cyberStage.ts`, `PlayController.ts`, `TrackRenderer.ts`):** `PlayController.instantNoteDensity()`(2초 이진탐색 윈도우 NPS)와 비트 위상(`beatPulse`)·FFT 에너지로 `uDensity`를 연속 산출하고, 280개 슬립스트림 파티클(`aMisc.z`)과 144개 워프 스트릭(`aRank`)을 부드러운 `smoothstep` 랭크 게이팅으로 조용한 구간(약 16%)에서 드롭(100%)까지 팝핑 없이 밀도를 조절합니다. 파티클 Z-스크롤 속도는 `stageSpeed = clampHiSpeed(hiSpeed) / 4.0`에 엄격히 선형 비례하며(`번쩍임 줄이기` 시 `<= 1.0` 상한), WCAG 2.3.1 안전 기준을 유지합니다.
### EZ2ON 네이티브 고해상도 재킷 기반 추상 MV · 장르별 자동 연출 분기 · 레일 일렁임/파티클 강화 (`feat/ez2on-procedural-stage`)

- **단일 정적 AI 배경 & 사전 생성 추상 배경 8종 완전 삭제:** `stage_backdrop_gen.py`·`/api/songs/{id}/stage-backdrop`·`uArtworkTex` 경로와 `client/public/backdrops/*`·`assets-src/backdrops/*`·`housePictures.ts`·`make_backdrops.py`·`build_backdrops.py`를 모두 제거했습니다.
- **네이티브 1080p/1440p EZ2ON 추상 MV 4장면 업그레이드 (`stageBackdropPass.ts`, `backdrop.ts`):** 앨범 재킷 색감 대기층과 `fwidth()` 안티앨리어싱 기반 네이티브 해상도 프로시저럴 모션 그래픽·저속 선명 재킷 굴절 반사를 결합했습니다:
  - `drift`(서정/어트모스피어): 실크 광선 커튼 + 2레이어 육각 광학 보케(셀별 재킷 색상 반사) + 외곽 선명 재킷 유리 에코 카드(`uProfile` 전환 시 누적 위상 연속성 유지)
  - `prism`(Lepusnette 크리스털 유리 파편): 2축 교차 다이아몬드 유리 패싯 + 저속 선명(`LOD 1.65`, `번쩍임 줄이기` 시 `+1.55` 완화) 재킷 굴절 + 1px 스펙큘러 베벨 엣지·외곽 다이아몬드 프레임
  - `kaleido`(지오메트릭 트랜스): 6/8겹 대칭 재킷 코어 + 외곽 선명도 보강 + 역회전 동심 다각형 와이어프레임·코너 노드·분절 궤도 아크(한 점 방사선 0)
  - `tunnel`(Flow.D 사이버네틱 터널): develop 벽면 LOD(`2.1`) + WCAG 안전 고정 스크롤(`0.22/0.12`) + `fwidth` 네이티브 1080p 원근 `log(rPoly)` 다각형 건축 리브(원/육각/마름모 전 3변형 좌우 외곽 전개)·분절 회로 아크·코너 노드 글린트
- **오프라인 장르/무드 자동 연출 분기 (`audio_io.py`, `library.py`, `jobs.py`, `stage_director.py`, `visualProfile.ts`, `show.ts`, `director.ts`):** PyAV 오디오 태그(`genre`)와 `analysis.json` 스템 비율·조화도(`harmonic`)·템포 안정성·온셋 밀도로 API 키 없이 100% 오프라인 4종 프로파일(`classical` · `jazz_lounge` · `melodic_pop` · `electronic_cyber`)을 자동 판별합니다(ASCII 단어 경계 매칭 및 한국어 `어쿠스틱`→`classical` 포함). `classical`은 차분한 `drift`(실크·보케) 전용 + 카메라 `0.28×` + 스핀/반전/쉐이크/색수차 완전 비활성화 + 저속 부유 파티클로 정적 몰입감을 보장합니다.
- **키 입력 레일 일렁임 & 주변 파티클 체감 강화 (`cyberStage.ts`):** 무단차 연속 레일 리본 폭을 `1.24u`로 확장하고, 키 입력마다 판정선에서 외곽으로 부풀어 오르는 액체 파동 윤곽(`contour` 0.18→0.88)과 선명한 파동 크레스트 라인(`crestLine`)·언더글로우 파동 동기화를 추가했습니다. 슬립스트림(320개)·워프 스트릭(160개)의 폭·코멧 헤드·헤일로·게인을 강화해 음 밀도 및 `HI_SPEED` 선형 속도감을 선명히 체감할 수 있으며, 순수 배경 전용 선명도 검증(4장면 + `tunnel` 3변형) 및 전 17종 60fps WCAG 2.3.1 게이트(`cyberStage.spec.ts`)를 통과합니다.
- **플레이 경험 Phase 3~6 비주얼 디렉션 업그레이드 (`hitVfx.ts`, `holdVfx.ts`, `cyberStage.ts`, `jacketForm.ts`, `wingArt.ts`, `stageBackdropPass.ts`):**
  - **Phase 3 (악기별 6종 타격 VFX · 롱노트 3D 접힘 · 레일 파동 고도화):** 분리된 스템(`note.src`)과 장르 재질에서 6종 악기 보이스(`drums` 날카로운 파편 · `bass` 묵직한 저음 팽창 및 넓은 레일 파동 · `piano` 투명한 수면 잔광 · `guitar` 사선 슬래시 · `synth` 유동 파형 · `vocals` 오로라 헤일로)를 구분해 레인 색과 `ImpactMask` 가독성 예산을 해치지 않고 타격 형태·스파크 탄도·레일 팽창을 분화했습니다. 롱노트 정상 종료 시 180ms 3D 다이아몬드 접힘 소멸(`HoldVfxSystem.triggerRelease`)과 동시치기 이중 크레스트·홀드 연속 레일 흐름을 추가했습니다.
  - **Phase 4 (재킷 9대 특징 기반 곡별 고유 메인 무대):** `jacketFeatures()`로 윤곽 각도·여백·광원 중심에 더해 직선/곡선 이방성(`anisotropy`)·좌우 대칭성(`symmetry`)·명암 대비(`contrast`)·질감 복잡도(`complexity`)·채도(`chroma`)를 추출해 4종 메인 무대(`drift`/`kaleido`/`tunnel`/`prism`)의 기하 각도·대칭 축·보케 형태·유리 면 분할 및 흑백 모노크롬 재킷 보호까지 직접 조형합니다.
  - **Phase 5 · 반복 후렴과 연주 문양** — 첫 입력을 받은 쪽부터 날개가 열립니다. 브리지에서는 속도선이 걷히고, 후렴이 반복되면 처음 연주한 자리 위에 새 입력이 겹칠 때 금색 고리가 생깁니다.
    - `PhraseMemory`는 신뢰도 0.55 이상이고 그룹 이름이 같은 구간만 연결합니다. 첫 구간을 건너뛴 경우 처음 성공한 입력이 있는 구간부터 기억합니다. 좌우 각 8칸에 마디 안의 위치와 실제 홀드 길이를 남깁니다. BREAK와 입력 없이 받은 FX MAX 1%는 새 흔적을 만들지 않습니다.
    - 아웃트로와 결과 화면은 같은 16칸을 씁니다. 실제 연주한 마지막 반복 후렴 또는 드롭에 첫 연주의 흔적을 65% 크기로 겹칩니다. 반복이 없으면 채운 칸이 많은 후렴을 고르고, 동률이면 구간 정확도와 연주 시각 순으로 정합니다. 후렴이 없는 곡은 일반 구간을 우선합니다. 우세 스템은 문양이 접힐 때 재킷에서 섞어 올 색만 바꿉니다.
    - 리플레이는 녹화한 판정을 따라갑니다. 재시작과 연습 반복은 흔적과 연출 진행 상태를 지우며, 연습 도중 나가면 마지막으로 완료한 회차의 문양을 보여 줍니다. 관련 검사는 `stage/phraseMemory.test.ts`와 `e2e/phraseMemory.spec.ts`에 있습니다.
  - **Phase 6 (8종 장르별 독립 시각 세계):** `water`(클래식)·`brass`(재즈)·`silk`(발라드)·`windows`(시티팝)·`metal`(록·메탈)·`facets`(트랜스)·`circuit`(하드코어)·`breaks`(드럼앤베이스) 8종을 외곽 건축·메인 무대 4종·3D 슬립스트림/워프 입자 형태(클래식/재즈 부유 보케 원반, 드럼앤베이스 사선 교차 입자 등)까지 통합 확장했습니다.

### 플레이 경험 Phase 7 · 키 모드별 연출

곡 선택에서 Space를 눌러 플레이 옵션을 열거나, 설정의 연출·배경 탭에서 현재 키 모드의 **플레이 연출**을 바꾼다. 두 화면은 같은 값을 사용한다. 실제 플레이에서는 채보의 키 모드로 값을 찾는다.

| 선택 | 플레이 화면 |
| --- | --- |
| 공연 | 기본값. 노트가 몰릴 때 카메라 움직임을 줄이고 양쪽 정보 카드를 유지한다. |
| 집중 | 카메라를 고정하고 오차 바와 BEST 비교를 켠다. 배경 밝기 상한은 0.18, 키빔 길이 상한은 0.5다. 타격광은 작게 표시하며 이미 끈 타격광은 그대로 둔다. 슬립스트림과 워프의 최대 개수를 품질별 한도의 약 1/3과 1/4로 줄이고 두 효과의 블룸을 끈다. 노트 배속과 레일 입력 반응은 유지한다. |
| 감상 | 직접 연주하면 공연으로 동작한다. 오토와 리플레이에서는 곡명, 재생 모드, 진행 바, 판정과 콤보를 남긴다. 양쪽 정보 카드와 FEVER 배너를 숨겨 무대를 넓게 보여 준다. 브리지 외 구간에서 입자 목표 밀도에 1.4배를 적용하되 장르별 상한을 지킨다. |

동작 줄이기, 번쩍임 줄이기, 스테이지 끔, 배경 끔 중 하나라도 적용되면 감상 모드의 무대 강화는 생략하고 간소화한 HUD만 적용한다. 캘리브레이션과 에디터 테스트는 프리셋에서 제외한다. 배속·커버 조작은 사용자가 바꾼 값만 저장한다. 검증 코드는 `ui/presentation.test.ts`, `render/cyberStage.test.ts`, `e2e/presentation.spec.ts`에 있다.

## 4. 검사

| 무엇 | 어디 |
|---|---|
| 구간 읽기(마지막 노트 뒤는 outro), 연출 규칙(섬광 간격, 스핀은 틈에서만, 빠른 템포, 번쩍임 줄이기, 노트가 끝난 뒤에는 히트 없음), 샘플러, 디렉터, 팔레트, 필터, 무대 그림(목록과 파일, 곡마다 같은 그림, 색 돌리기), 겹친 구간, 롱노트로 끝나는 곡의 맺음, 배경이 기우는 방향과 셰이더의 색 돌리기, 화면 필터 값(`layers.test.ts`) | `client/src/stage/*.test.ts` (100개) |
| FX 랙이 오디오에 요청하는 것(격자, 노트 끝의 복귀, 일찍 · 늦게 잡았을 때, 키음이 있을 때, 필터 우회, 가운데를 지나 잡은 필터, 한 효과를 떼어도 다른 효과의 예약이 남음, 리트리거 노드 정리, 프레이즈별 효과 배치와 박자 경계 반올림, 하이패스 · 페이저 · 플랜저 · 에코 · 사이드체인의 예약, 워클릿 명령과 일시정지 뒤 남은 음악 안으로 밀린 리트리거, 워클릿이 없을 때의 대체, 화면 연동 값, 랙을 치운 뒤 끝난 스윕) | `client/src/audio/fxRack.test.ts` (35개) |
| 워클릿 코어 DSP(쉴 때 그대로 통과, 리트리거 · 늦게 온 리트리거 · 테이프 스톱 · 비트크러셔, 해제, 모노와 무음), 워클릿 모듈이 혼자 돌아가는지 · 불러오기와 만들기 · 워클릿이 없거나 모듈을 거절할 때 | `client/src/audio/fxCore.test.ts` (11개) |
| Phase 1 분할 패스 HDR 후처리 프로파일 · `backdropMaxPx` 해상도 상한 · 소프트웨어 바이패스 · 배경 전용 충격파 파라미터 · 하이라이트 톤매핑 C1 연속성 · GLSL 300 es 셰이더 불변식 | `client/src/render/postFx.test.ts` |
| Phase 2 판정 등급 분류(`max100`/`max90`/`good`/`miss`) 및 에너지 위계 · `ChordTracker` 28ms 동시치기 감지 · 1,024 GPU 스파크 및 12-슬롯 판정선 파동 용량 · GLSL 300 es 셰이더 불변식 · `client/public/vfx/` 아틀라스 매니페스트 및 Gemini 스크립트 하드코딩 부재 | `client/src/render/hitVfx.test.ts` |
| Phase 2 3D 타격 이펙트 픽셀 검증(대비 · 섬광 · 커버 프로브는 `loadVfxImages()`로 webp를 먼저 디코드해 실제 플레이와 같은 텍스처로 측정 · `MAX 100%` / `MAX 90%` / `GOOD` / `MISS` 시각 차별화 · 3K 동시치기 브리지 플레어 · **맞은 동일 레인 40ms/60ms/90ms 앞 노트 WCAG 대비율(4.5:1 / 7:1+)** · **`번쩍임 줄이기` WCAG 2.3.1 시야 10° 창(341×256 · 427×240) 섬광 면적** · 1,024+ 스파크 링 버퍼 랩 · 셰이더 키빔 및 `SUDDEN+` 클리핑 · `HIDDEN+` 판정선 하단 3D 타격 보존(>= 95%) · 판정선 파동 수평 전파 및 수직 이동 0px · `hitEffectSize: off` · `?forcePostFx=1` 실플레이 0 WebGL 에러 · 컨텍스트 손실 복구) | `client/e2e/hitVfx.spec.ts` |
| Phase 3 4-Band FFT/온셋 리액터 · AI 스테이지 디렉터 스키마/클램프/캐시/Gemini 모킹 · 3D 사이버 무대 셰이더 불변식 및 2D `.stage-lines` 폐기 검증 | `client/src/audio/audioReactor.test.ts`, `client/src/stage/aiDirector.test.ts`, `client/src/render/cyberStage.test.ts`, `server/tests/test_stage_director.py` |
| Phase 3 3D 사이버 무대 픽셀 검증(유휴 0차이 · 전체 화면 on→off 왕복 `<= 1/255` · 좌우 외곽 게이트/레이저/EQ/언더글로우 · FFT 오디오 반응성 · 3D 워프 스피드 빔 · **피크 외곽/내측 레인 노트 WCAG 대비 `>= 7.0:1`, 피크+FEVER 기준 대비 `>= 92%` 및 `>= 6.0:1`** · `번쩍임 줄이기` · **`동작 줄이기(still)` 250ms 2프레임 외곽 변화량 기준 1.5배 이하** · 실플레이 `.stage-lines` 0개 · E2E `fallback` 격리 · 0 WebGL 에러) | `client/e2e/cyberStage.spec.ts` |
| Phase 4 3D FX 리본/아크 & GPU 화면 동기화 픽셀 검증(유휴 on→off `<= 1/255` · 좌/우 독립 및 동시 FX · 에코 꼬리 · LPF/Retrigger/Tape-Stop 중 **판정선 이동 `< 1px` @1080p** · 외곽/내측 레인 노트 대비 `>= 7.0:1` · **고대비 재킷(`mixed`·`checker`) + `brightness: 1.0` + `kaleido`/`tunnel` 60fps 4초 WCAG 2.3.1 회귀(Retrigger 150·200 BPM / Gate 10Hz / Sidechain 200 BPM 모두 `kaleido <= 2회/초` · 전체 `<= 3회/초` 및 동일 배경 효과 끔 기준선 이하)** · `번쩍임 줄이기` 글리치/스트로브 0차이 · `동작 줄이기(still)` 정지 · 6K+FX 실플레이 `data-fx`↔`data-fx-visual` 동기화 · 0 WebGL 에러) | `client/e2e/fxVisual.spec.ts`, `client/src/render/fxRibbon3d.test.ts` |
| Phase 5 판정 글린트 · 콤보 마일스톤 · FEVER x2~x5 진화 · 인트로/AP/TRACK CRASH 3D 파쇄 & Gemini 엠블럼 픽셀·WCAG 검증(실제 `emblem_*.webp` + `vfx_*.webp` 디코드 확인 · 유휴 on→off `<= 1/255` · 500 콤보 외곽 버스트 · FEVER `x2`~`x5` 텔레메트리 및 색·에너지 진화 · **FEVER x5 + 1000 콤보 피크 중 판정선 이동 `< 1px` @1080p & 외곽/내측 노트 대비 `>= 7.0:1`** · 인트로/ALL PERFECT/TRACK CRASH 3D 파쇄+스파크 · **`번쩍임 줄이기` 10° 창(341×256·427×240) `<= 11,000px`** · **`동작 줄이기(still)` 외곽 및 파쇄 0차이 정지** · HUD 글린트/컷인/실플레이 0 WebGL 에러 · **고대비 재킷(`mixed`·`checker`) + `brightness: 1.0` + `kaleido`/`tunnel` 60fps 4초 WCAG 2.3.1 회귀(마일스톤+FEVER x2~x5 / TRACK CRASH / ALL PERFECT 모두 `kaleido <= 2회/초` · 전체 `<= 3회/초` 및 기준선 이하)**) | `client/e2e/cinematicFx.spec.ts`, `client/src/render/cinematicFx.test.ts` |
| Phase 6 오디오 SFX · 아나운서 파이프라인 및 런타임 통합 검증(`make_sfx.py` 0ms 어택 트림 · BS.1770 LUFS 정규화 · `-1.2 dBTP` 클리핑 0건 · API 키 하드코딩 부재 · 28종 WAV 매니페스트 무결성 · 5종 타격음 팩 0ms 어택/음색 변별 · 하이테크 메뉴음 비사인파 스펙트럼 · 이벤트 SFX 10종 & 아나운서 기본 끔 무음 / ON·OFF 전환 · `sfxBus`의 `FxRack` 완전 우회 · 단일 `AudioContext` · 설정 UI 영속화 & 실플레이 0 WebGL/콘솔 에러) | `server/tests/test_make_sfx.py`, `client/src/audio/sfxBank.test.ts`, `client/e2e/phase6Sfx.spec.ts` |
| Phase 7A 전 스킨 노트·롱노트·사이드 FX 2K 리빌드 & 실시간 GLSL 셰이더 검증(15종 텍스처 매니페스트 규격 · `noteShaderFx` 접근성 `still`/`reducedFlash`/`moving=false` 불변식 · 전 13종 노트+2종 사이드 0 WebGL 에러 · 기본 `flat` 화이트/블루 노트 WCAG 대비 `>= 7.0:1` · 홀드 중인 FX `side/bar` 아래 키 노트 대비 `>= 7.0:1` · 홀드 롱노트 애니메이션 동작 및 `still` 완전 정지 `<= 1/255`) | `client/src/render/noteShaderFx.test.ts`, `client/e2e/phase7aNotes.spec.ts` |
| Phase 7B 전 13종 기어 패널 2K 리빌드 · 3D 키캡 · 사이버 레일 · FFT/FEVER 기어 라이팅 · 레이저 판정선 검증(14종 전 기어 0 WebGL 에러 · `standard` CNC 패널 표면 디테일 및 FFT+FEVER 시안 LED 리프트 · 3D 아케이드 키캡 백라이트 응답 · FEVER x5+고저역 중 판정선 수직 이동 `< 1px` @1080p · `still` 판정선 쉬머/레일 스윕/덱 라이트 완전 정지 `<= 1/255` · 4K/6K+FX 실플레이) | `client/src/render/gearLights.test.ts`, `client/src/render/deckArt.test.ts`, `client/e2e/phase7bGears.spec.ts` |
| Phase 7C 전 13종 스킨 타격/홀드 FX 2K 리빌드 · 3D 홀드 보텍스/컬럼 · P2 고배속 롱노트 WCAG 검증(전 13종 버스트+홀드 6-레이어 아틀라스 디코드 & 0 WebGL 에러 · 유휴/off `0` 활성 · 3D 홀드 보텍스+컬럼 리프트 및 콤보 틱 펄스 · `reducedFlash` 컬럼 숨김 · `still` `<= 1/255` 완전 정지 · HI_SPEED 10 `fire`/`flat` 롱노트+홀드 WCAG 10° 창 동시 전이 안전 여유 · 4K/6K+FX 실플레이) | `client/src/render/holdVfx.test.ts`, `client/e2e/phase7cHitHold.spec.ts` |
| Phase 7D 최종 통합 게이트(전 14종 기어/13종 리빌드 테마 + `bar`/`dots` 사이드 디코드·0 WebGL 에러·가독성·판정선 이동 `< 1px` @1080p·16-타일 갤러리 · **HI_SPEED 10(`500ms`) × `fire`/`flat` 롱노트 × 3D 홀드 FX × 200 BPM 틱 × FEVER x5 × `번쩍임 줄이기` 켬·끔 60fps 2초 WCAG 2.3.1 매트릭스(전 7종 `0회/초` · `< 21,760px` · `reducedFlash <= 11,000px`)** · 4K/6K+FX/`fire`/`astral` 실플레이 HUD 비겹침 & 쇼케이스 캡처) | `client/e2e/phase7dFinalGate.spec.ts` |
| 플레이에서: 인트로의 바, 드롭의 섬광, 통합 HDR 배경(그래픽 카드가 있으면 재킷 · 무대 그림으로, 없으면 정지 그림), 배경을 따로 그려 본 그림(재킷 · 무대 그림 넷, 레인과 같은 쪽으로 기욺, 읽지 못한 재킷은 무대 그림으로, 무대 그림의 색 돌리기), 끔/배경 끔/번쩍임 줄이기(`data-post-chroma=0`·`data-post-invert=0` 포함), 설정 행(`opt-fx-quality` 포함), FX 사운드가 사이드 롱노트 동안 걸렸다 풀림, 일시정지에서 풀리고 재개 뒤 다시 걸림 | `client/e2e/stage.spec.ts` |
| Phase 1 분할 패스 HDR + Selective Dual-Kawase Bloom + `backdropMaxPx` 캡 실플레이(`?forcePostFx=1`), 동일 시각 정지 프레임 `높음` vs `낮음` 노트·기어 픽셀 차 `<= 2/255`, `낮음` 대체 모드 CSS 채도 유지(SVG 없음), `번쩍임 줄이기` 억제, 픽셀 검증(6종 SDR 견본 `<= 1/255` · 드롭 0~400ms 판정선 이동 `< 1px` @1080p · 선택적 블룸 · 가장자리 안전 방사형 색수차 · 투명 BGA 블룸 · `backdropMaxPx` 상한) | `client/e2e/postFx.spec.ts` |
| 실제로 나는 소리: 브라우저의 Web Audio로 오프라인 렌더링해 출력 파형을 잼(필터 가운데에서 고음이 사라짐, 게이트의 단계, 리트리거의 반복, 걸리고 풀릴 때 딸깍임 없음, 게이트만 걸린 곡의 맨 위 대역이 그대로, 가운데를 지나 잡은 필터, 워클릿을 끼워도 효과가 없으면 샘플 하나 다르지 않음, 하이패스가 저음을 걷어 냄, 페이저와 플랜저의 스윕, 에코의 되울림과 다음 소리에 남지 않음, 사이드체인의 펌핑, 곡 버퍼 없이 키음만으로 거는 워클릿 리트리거, 테이프 스톱의 음높이 하강과 복귀, 비트크러셔의 계단과 풀린 뒤 원음) | `client/e2e/fxRack.spec.ts` |
| 플레이 경험 Phase 3~6 비주얼 디렉션 검증(6종 악기별 타격 픽셀 분화 · 롱노트 3D 접힘 및 `ImpactMask` 보호 · 재킷 9대 특징 추출 및 대각선 컬러 vs 모노크롬 메인 무대 분화 · 인트로 첫 키 손 우선 열림 · 반복 후렴 별자리 공명 · 브리지 워프 걷힘 · 8종 장르 세계 쌍별 픽셀 차별화 · `still` 0차이 · 5종 대표 장르 고대비 체커 WCAG 2.3.1 `<= 2/s` · 12장 쇼케이스 캡처) | `client/e2e/visualDirectionP36.spec.ts`, `client/src/stage/jacketForm.test.ts`, `client/src/render/hitVfx.test.ts`, `client/src/render/holdVfx.test.ts` |

테스트용 곡과 채보: `client/e2e/stageSong.ts`(서버의 구간이 있는 합성곡을 올리고, 그 분석에서 채보를 만듭니다. 이 환경에는 채보 생성기를 돌릴 GPU가 없습니다).

## 5. 알려진 한계

- 이 환경에는 GPU도 스피커도 없어, 움직임은 정지 프레임과 수식으로, 소리는 파형 측정으로 확인했습니다. 실제 기기에서의 체감(세기, 멀미, 프레임)은 사용자의 확인이 필요합니다.
- **대체 모드(소프트웨어 렌더러 / `낮음` 품질 / PaceWatch 하향):** GPU 후처리를 우회하므로 방사형 색수차는 꺼지며, 채도와 반전(번쩍임 줄이기 제외)만 CSS 필터로 유지합니다. 또한 워시·비네트는 HDR에서는 배경 패스(레인 뒤)에, DOM 대체 모드에서는 `stage-under`에 걸립니다.
- **고밝기 `tunnel` WCAG 안전 여유:** `bgBrightness`가 기본값(0.35, `uBright ≈ 0.66`)을 크게 넘어 1.0에 가까워지면 `tunnel` 셰이더가 밉맵 LOD(+2.8)·스크롤 속도·링 펄스를 부드럽게 완화해 고대비 체커 재킷에서도 WCAG 2.3.1 섬광 여유를 확보합니다.
- **AI 무대 디렉터 (`server/rhythm_server/stage_director.py`):** 기본 모델은 Vertex AI / Gemini API 모두 응답하는 `gemini-3-flash-preview`(`thinkingLevel: MINIMAL`)이며 `GRG_STAGE_MODEL`로 바꿀 수 있습니다. 요청 실패·타임아웃 시 메모리 내 60초 백오프(`GRG_STAGE_BACKOFF_SEC`)로 즉시 결정적 폴백을 돌려주며, 키가 없거나 `GRG_STAGE_AI=0`이면 외부 요청을 보내지 않습니다.
- 배경 영상(파일·유튜브)이 있는 곡은 배경 연출 없이 카메라와 화면 층만 나옵니다. 드롭의 빛줄기도 배경이 있을 때만 보입니다.
- 그래픽 카드 없이 그리는 환경과 프레임이 계속 느린 기기에서는 움직이는 배경이 없습니다(카메라와 화면 층은 그대로).
- 구간이 없는 채보(가져온 채보)는 노트 밀도로 장면을 읽어, 밀도가 고른 채보는 장면이 하나입니다.

## 출처

- 얼불춤: [에디터 가이드](https://adofaieditor.gitbook.io/english/events/visual-effects), [필터](https://adofaieditor.gitbook.io/english/event-skillful-formatting-and-showcases/filters-showcase), 분석한 맵 [CrewStibat/Maps-ADOFAI](https://github.com/CrewStibat/Maps-ADOFAI)
- SDVX: [KSH 형식](https://github.com/kshootmania/ksm-chart-format/blob/master/ksh_format.md), [unnamed-sdvx-clone](https://github.com/Drewol/unnamed-sdvx-clone), [K-Shoot MANIA FAQ](https://www.kshootmania.com/en/faq.html)
- 모드차트와 읽기: [StepMania ArrowEffects](https://github.com/stepmania/stepmania/blob/5_1-new/src/ArrowEffects.cpp), [osu!mania 랭킹 기준](https://osu.ppy.sh/wiki/en/Ranking_criteria/osu!mania), [NotITG](https://www.noti.tg/)
- 안전: [WCAG 2.3.1](https://www.w3.org/WAI/WCAG22/Understanding/three-flashes-or-below-threshold.html), [ITU-R BT.1702-3](https://www.itu.int/dms_pubrec/itu-r/rec/bt/R-REC-BT.1702-3-202311-I!!PDF-E.pdf), [Xbox 접근성 지침 117](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/117) · [118](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/118)
- 게임 필: [Juice It or Lose It](https://www.youtube.com/watch?v=Fy0aCDmgnxg), [감쇠 스프링](https://www.ryanjuckett.com/damped-springs/), [화면 흔들림](https://bevy.org/examples/camera/2d-screen-shake/)
- 음악에 맞춘 조명: [Beat Saber 조명 가이드](https://bsmg.wiki/mapping/basic-lighting.html), [rekordbox 조명](https://cdn.rekordbox.com/files/20241216130922/rekordbox7.0.7_lighting_operation_guide_EN.pdf), [드롭 검출 (ISMIR 2014)](https://archives.ismir.net/ismir2014/paper/000297.pdf)
- 영상·음성 동기: [ITU-R BT.1359-1](https://www.itu.int/dms_pubrec/itu-r/rec/bt/R-REC-BT.1359-1-199811-I!!PDF-E.pdf)
- 자동 생성 게임: [Audiosurf](https://en.wikipedia.org/wiki/Audiosurf), [Riff Racer 포스트모템](https://www.mcvuk.com/the-develop-post-mortem-riff-racer/)
