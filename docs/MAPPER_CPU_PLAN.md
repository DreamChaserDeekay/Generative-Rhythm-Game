# Mapper CPU Quality & Speed Plan (S1–S6)

## 1. Review of Codex's 5-Part CPU Learning Proposal

All work follows two hard invariants:
1. **Strict Latency Invariant**: Total per-song chart generation time on CPU must NOT increase over `feat/mapper-pattern-scale` (`d99a2ff`); net runtime must decrease.
2. **Commercial Data Hygiene**: Never commit raw EZ2ON/DJMAX charts or audio; only compact trained statistical weights (`pattern_coefficients.py`, `quality_coefficients.py`) enter git.

| Proposal Item | CPU Verdict | Implementation Strategy |
|---|---|---|
| **1. Chart Quality AI (Preference Scorer)** | **Adopt (with 0-retry guard)** | Trained a regularized Bradley-Terry pairwise preference model on 6,220 song-grouped EZ2ON/DJMAX charts (`scripts/fit_quality_model.py`, 17s CPU, **98.12%** held-out accuracy, 1.4 KB). **Never triggers extra neural decode retries**; used only to rank already-generated `fit.py` candidates (`prefer_candidate`) and pinpoint weak 4-bar spans (`<6 ms`). |
| **2. Long-Note Optimization** | **Adopt (highest ROI)** | Deterministic + EZ2ON/DJMAX prior + audio `sustainEnd` optimizer (`ln_optimizer.py`, `<2 ms`). Eliminates same-lane release traps and cross-lane hold congestion (`clearance >= max(minJackMs+8, commercial_p10)`), and recovers auto-mode short-sound LN surges while preserving genuine sustained holds (`>= 240 ms`) and explicit `holdNoteRatio`. |
| **3. Pattern-Unit Learning (2/3-note transitions & chords)** | **Adopt (highest play-feel ROI)** | Trained 2nd-order + 1st-order transition & 2/3-note chord log-odds tables on 5,129 train charts (`scripts/fit_pattern_model.py`, 13s CPU, 20.7 KB, O(1) lookup, held-out top-1 acc: **4K 45.3% / 5K 39.1% / 6K 37.9% / 8K 33.4%**). Integrated directly into `musicality.py` beam DP (`patternWeight=0.40`, zeroed on repeat-memory hits and damped on strong pitch steps). |
| **4. Long-Form Song Structure** | **Adopt (lightweight)** | Integrated section arc roles (`intro`/`verse`/`build`/`chorus`/`bridge`/`final_chorus`/`outro`) inside `musicality.py` (`<0.5 ms`) and paired with Codex's `repeat_guide`. |
| **5. Genre Style Conditioning** | **Adopt (lightweight, no per-genre neural split)** | Derived 5 play-feel profiles (`vocal_ballad`, `melodic_piano`, `rock_band`, `electronic_arcade`, `balanced`) directly from `analysis.json` stems/harmonicity/BPM (`<0.5 ms`), modulating melody/pattern/ergonomic/LN scales without fragmenting training data. |
| **6. Decoder LoRA** | **Defer to GPU** | Keep existing lane-head + post-processing path on CPU; defer full decoder LoRA fine-tuning until a CUDA GPU environment is available. |

---

## 2. CPU Generation-Time Optimization Audit (S1–S6)

Existing baseline (`feat/mapper-pattern-scale` on i5-13500 CPU) already achieves 3.23–3.49× speedup via 5-token drafting and single-entry encoder caching, yet encoder + fp32 decoder + `v32` retries still account for >98% of wall time.

The S1–S5 estimates below are the initial hypotheses. The [CPU report](MAPPER_CPU_SPEED.md) lists the paired results, including slower cases and rejected experiments. S6 measures only post-processing.

| ID | Target & File | Bottleneck Found | Initial estimate or measured S6 result | Owner |
|---|---|---|---|---|
| **S1** | CPU Decoder Dynamic INT8 Quantization (`C:\grg-mapper\...\cpu_block.py`) | Every decoder `nn.Linear` runs in pure `fp32` on AVX2/VNNI CPU. Quantizing decoder linears (`qint8`, keeping `proj_out` `fp32` for logits/LoRA) targets the largest decode cost. | **1.4–2.0×** decode (A/B quality gate required) | `@codex` |
| **S2** | Encoder Thread Split + Multi-Song/LRU Cache (`worker.py:449`, `encoder_cache.py`) | `torch.set_num_threads(6)` throttles large batched encoder passes (41–68 s, 30–40% of total wall time) on a 14-core/20-thread CPU; cache currently holds only 1 entry. | **1.25–1.5×** first encode; **-40–68 s** on cached reuse | `@codex` |
| **S3** | Repeat-Aware `HistoryDraft` + Buffer Reuse (`cpu_block.py`) | `HistoryDraft` only looks up short recent n-grams (`width=5`). Seeding verified 1st-chorus token sequences on repeated choruses + reusing causal mask/KV buffers cuts decoder forward calls with bit-identical tokens. | **1.15–1.30×** decode on chorus-heavy songs | `@codex` |
| **S4** | `v32` Star Calibration (`config/mapper.json` `acceleratedStars`) | Only `v32-mini` has calibrated anchors; `v32` averaged **1.69 model calls/chart** vs `v32-mini`'s **1.17**. Adding `v32` anchors avoids ~0.5 full retries per chart. | **-25–30%** average `v32` wall time | `@codex` |
| **S5** | Constant-BPM TIMING Pass Bypass (`server/rhythm_server/mapper/`) | First chart of a song runs a full extra TIMING pass (+40–60 s). For high-confidence constant-BPM songs verified by `grid_gather`, supplying analyzed timing skips the pass. | **-30–40%** first-chart time on steady songs | `@codex` |
| **S6** | Post-Processing Speedup (`musicality.py`, `ln_optimizer.py`, `quality_model.py`) | Inner beam loop rebuilt `frozenset`s, candidate lists, and full `_BeamState` objects for 100% of discarded transitions. Replaced with `slots=True`, bitmasks, per-`free_mask` candidate cache, and lazy `_BeamState` materialization. | **2.0–9.3×** faster post-processing (**COMPLETED**) | `@agy` |

---

## 3. Role Split & Execution Order

1. **`@agy` (Completed in `feat/mapper-cpu-models`)**:
   - Train & commit CPU statistical models (`pattern_coefficients.py`, `quality_coefficients.py`).
   - Implement `pattern_model.py`, `quality_features.py`, `quality_model.py`, `ln_optimizer.py`, `musicality.py` v2 (with S6 speedup + genre/arc profiles), `charts.py` & `__init__.py` integration, and unit tests.
2. **`@codex` (`feat/mapper-cpu-speed` on `feat/mapper-cpu-models`)**
   - S4 targets the v32 CPU 6K star curve and checks a second layout before an expensive tier retry. S2 reuses compatible backbones and encoder outputs when switching lane heads. S3 verifies timing and repeat proposals with the model.
   - S1 dynamic INT8 increased CPU time. S5 timing bypass lost alignment on a steady track. Both experiments remain disabled.
   - Compare with the accelerated `d99a2ff` server and its original fork. Check each song with `--strict-time` before using the total as a release signal.
3. **`@claude` (Final QA & Integration)**:
   - Independent paired benchmark (`develop` vs `feat/mapper-cpu-models` + `@codex` speed branch) across real songs: total generation time, melody/repeat/jack/LN metrics, `qualityModel` score, pytest + Vitest + build + secret scan, then merge & release upon approval.

---

## 4. Measured Results (`feat/mapper-cpu-models` vs `d99a2ff`)

### 4.1 Held-Out Model Accuracy (506 unseen song-grouped EZ2ON/DJMAX test charts)
- **Pattern Prior (`scripts/fit_pattern_model.py`)**: 4K **45.29%**, 5K **39.05%**, 6K **37.92%**, 8K **33.35%** top-1 transition accuracy (`test NLL 1.4041`).
- **Chart Quality Preference (`scripts/fit_quality_model.py`)**: **98.12%** pairwise accuracy across 4,040 held-out pairs (`collapse 100%`, `ln_surge 99.8%`, `ln_bloat 99.8%`, `density_drop 99.0%`, `scramble 98.6%`, `leaps 98.2%`, `partial_noise 97.8%`, `jacks 91.7%`).

### 4.2 End-to-End `make_chart` Speed & Quality (`v1 d99a2ff` vs `v2 feat/mapper-cpu-models`)
3-run median wall time including `ln_optimizer` + `musicality` v2 + `pattern_model` + `quality_model` + `fx` + `_play_metrics`:

| Mode | v1 (`d99a2ff`) | v2 (`feat/mapper-cpu-models`) | Speedup | Melody (v1 → v2) | Repeat Identical | Jacks / LN Traps | `qualityModel` |
|---|---:|---:|---:|---:|---:|---:|---:|
| `4K` | 148.6 ms | **73.9 ms** | **2.01×** | 0.826 → 0.826 | 0.406 → **0.425** | 0 / 0 → **0 / 0** | 73.2 |
| `4K+FX` | 158.0 ms | **78.8 ms** | **2.01×** | 0.769 → 0.769 | 0.208 → **0.210** | 0 / 0 → **0 / 0** | 69.3 |
| `5K` | 450.0 ms | **80.5 ms** | **5.59×** | 1.000 → 1.000 | 0.951 → 0.944 | 2 / 2 → **1 / 0** | 89.9 |
| `6K` | 508.4 ms | **149.1 ms** | **3.41×** | 1.000 → 1.000 | 0.712 → 0.707 | 0 / 0 → **0 / 0** | 87.2 |
| `6K+FX` | 1,308.2 ms | **170.2 ms** | **7.69×** | 0.769 → 0.692 | 0.681 → 0.670 | 0 / 0 → **0 / 0** | 82.7 |
| `8K` | 1,178.7 ms | **126.2 ms** | **9.34×** | 0.870 → 0.870 | 0.768 → 0.761 | 0 / 0 → **0 / 0** | 89.3 |
