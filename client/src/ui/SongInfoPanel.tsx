import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { api, EXPORT_LABELS, exportFormats, type RetiredCharts, type SavedChart, type ScoreRecord, type SeparationAction, type SeparationStatus, type ServerChart, type Song } from '../api/client';
import { menuMusic, PREVIEW_VOLUME } from '../audio/songPreview';
import { keysoundStems, STEM_LABELS as TRACK_LABELS } from '../audio/stemKeysounds';
import { rulesetConfigs, type RulesetId } from '../engine/ruleset';
import type { AudioTrack, KeyModeId, PatternSummary, StemName } from '../engine/types';
import { musicLevel, SONG_OFFSET_MAX, type Pattern, type Settings } from '../settings/settings';
import { failureReason } from './analysisError';
import type { PracticeOptions } from './App';
import { AnalysisView } from './AnalysisView';
import { aiMakingLabel } from './chartCache';
import { ChartMinimap } from './ChartMinimap';
import { ChartStage } from './ChartStage';
import { correctionText, shortDayText, signedMs } from './format';
import { lampClass, LampMark } from './lamps';
import { ActionOption, FoldRows, NumberOption } from './optionRows';
import type { OptionsEntry } from './PlayOptions';
import { sectionLabel } from './sections';
import { SongArt, useSketch } from './songArt';
import { olderGenerator, recordHeadline, recordScore } from './songRecords';
import { useTwoPress } from './twoPress';

const SKILL_LABELS: [string, string][] = [
  ['stream', '스트림'],
  ['chord', '동치'],
  ['jack', '연타'],
  ['longNote', '롱노트'],
  ['technical', '테크니컬'],
  ['stamina', '스태미나'],
];
const PATTERN_LABELS: [keyof PatternSummary, string, string][] = [
  ['stairs', '계단', '한 칸씩 이어지는 3개 이상의 단타'],
  ['trills', '트릴', '두 레인을 번갈아 치는 4개 이상의 단타'],
  ['chords', '동치', '동시에 치는 노트'],
  ['jacks', '연타', '같은 레인을 곧바로 다시 치는 노트'],
  ['holdTaps', '롱잡', '롱노트를 잡은 채 치는 노트'],
  ['leaps', '도약', '빠른 구간에서 세 칸 이상 건너뛰는 이동'],
];
export const KIND_LABELS: Record<string, string> = { edited: '편집', imported: '가져옴' };
const STEM_LABELS: Record<string, string> = { drums: '드럼', bass: '베이스', vocals: '보컬', other: '멜로디·기타' };
const BACKEND_KIND_LABELS: Record<string, string> = { stems: '스템', beats: '비트', pitch: '음높이', structure: '구조' };

function backendLabel(name: string | undefined): string {
  if (!name || name === 'core' || name === 'core-dsp') return '기본';
  return name.replace(/-[\d.]+$/, '');
}

function clockText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The song info's pages, in the order Q / E go through them. */
export const INFO_TABS = ['chart', 'records', 'manage'] as const;
export type InfoTab = (typeof INFO_TABS)[number];
const TAB_NAMES: Record<InfoTab, string> = { chart: '채보', records: '기록', manage: '관리' };

type SongPatch = Parameters<typeof api.patchSong>[1];

interface Props {
  song: Song | null;
  tab: InfoTab;
  onTab: (tab: InfoTab) => void;
  chart: ServerChart | null;
  /** The chart could not be made (it is being made otherwise, when the song is analysed). */
  chartFailed: boolean;
  /** The chart chosen as the page names it: its difficulty (or the kind of saved chart), its colour and its level. */
  entry: OptionsEntry | null;
  keyMode: KeyModeId;
  /** The settings in effect (the chart beside the page plays as it will be played). */
  settings: Settings;
  /** Keysounds of generated charts are on (the keysounded stems are marked). */
  keysound: boolean;
  practice: PracticeOptions | null;
  onSelectRange: (startMs: number, endMs: number) => void;
  onEditChart: () => void;
  onWatchBest: (scoreId: number) => void;
  /** The records of the difficulty chosen (its patterns), or of the saved charts when one is chosen. */
  records: ScoreRecord[];
  /** What they are of: "4K NORMAL", "BMS". */
  recordFor: string;
  /** What the song's records leave out, said under them: the played charts of the tiers before 2026-11-19, and the charts of a key mode that is gone. */
  retiredRecords: number;
  retiredCharts: RetiredCharts[];
  /** The chart Enter plays (its row is marked). */
  currentChartId: string | null;
  ruleset: RulesetId;
  /** Plays a pattern of the difficulty from now on (a chart by its id; null: the default one); absent for a saved chart. */
  onPattern?: (pattern: Pattern | null) => void;
  /** The generator of the moment (a chart of another one cannot be made again: it is played as it was). */
  generator: string | null;
  onPickChart: (chartId: string) => void;
  /** The saved chart chosen (it can be deleted here). */
  savedChart: SavedChart | null;
  onDeleteSaved: (chart: SavedChart) => void;
  /** Saves song settings; false when the server refused them (the error is shown). */
  onPatch: (body: SongPatch) => Promise<boolean>;
  /** The song's own play offset (ms, kept in the settings) and its change. */
  songOffsetMs: number;
  onSongOffset: (ms: number) => void;
  /** The in-play keys that change it (- / =, and the 5 ms steps). */
  songOffsetKeys: string;
  onReanalyze: () => void;
  onRemoveSong: () => void;
  /** An error or what is being done, said at the page's foot before any help. */
  status: ReactNode;
}

/**
 * The I page of the song select, over the whole screen: everything about the picked song that the
 * song select itself does not carry. Its pages (Q / E): the chart in numbers (with the chart
 * itself playing beside the page, in time with the preview), its records by pattern, and what is
 * done with the chart and its song. It opens with the focus in its body, on no control, so Enter
 * still plays; ↑↓ go from line to line and Enter presses the focused one. ←→ go through the
 * difficulties wherever the focused line has no use for them (a value, buttons beside each other).
 * What a line does is said at the page's foot while the line has the focus.
 */
export function SongInfoPanel(props: Props) {
  const { song, chart, tab, entry } = props;
  const body = useRef<HTMLDivElement>(null);
  const [help, setHelp] = useState('');
  // what a page keeps folded stays open from one difficulty, and one page, to the next
  const [details, setDetails] = useState(false);
  const [analysis, setAnalysis] = useState(false);
  // a page opens with the focus on no control (the first ones change the song or leave the screen)
  useEffect(() => {
    setHelp('');
    body.current?.scrollTo(0, 0);
    const at = document.activeElement;
    // (a page changed on the pages' names, by key, keeps the focus there, on the new one)
    if (at instanceof HTMLElement && at.closest('[role="tablist"]')) at.closest('[role="tablist"]')?.querySelector<HTMLElement>('.active')?.focus();
    else body.current?.focus({ preventScroll: true });
  }, [tab]);
  const ready = song?.status === 'ready';
  const of = entry ? `${props.keyMode} · ${entry.name}${entry.level === null ? '' : ` ${entry.level}`}` : '';
  const sub = tab === 'records' ? props.recordFor : of;
  return (
    <section className="select-panel song-info" data-testid="song-info" data-tab={tab} aria-label="곡 정보">
      <aside className="info-side">
        {song && (
          <div className="info-song">
            <SongArt song={song} size={136} fit />
            <b data-testid="song-title" title={song.title}>
              {song.title}
            </b>
            <span>{song.artist || '알 수 없는 아티스트'}</span>
            {entry && (
              <span className="tier-chip" style={{ ['--diff' as string]: entry.color } as CSSProperties}>
                {props.keyMode} · {entry.name}
                <b className="num">{entry.level ?? '–'}</b>
              </span>
            )}
          </div>
        )}
        <div className="info-tabs" role="tablist" aria-orientation="vertical">
          {INFO_TABS.map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              className={tab === t ? 'active' : ''}
              data-testid={`info-tab-${t}`}
              // a click opens the page with the focus in its body, as Q / E do
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.onTab(t)}
            >
              {TAB_NAMES[t]}
            </button>
          ))}
        </div>
        <div className="info-tabs-key" aria-hidden="true">
          <kbd>Q</kbd>
          <kbd>E</kbd>
          <span>탭</span>
        </div>
      </aside>
      <div className="info-main">
        <header className="select-panel-head">
          <h2>{TAB_NAMES[tab]}</h2>
          {sub && <span>{sub}</span>}
        </header>
        <div className="select-panel-body" ref={body} tabIndex={-1}>
          {tab === 'chart' &&
            (song && chart ? (
              <ChartPage chart={chart} keysound={props.keysound} practice={props.practice} onSelectRange={props.onSelectRange} details={details} onDetails={setDetails} onHelp={setHelp} />
            ) : (
              <p className="hint" data-testid="chart-pending">
                {!song
                  ? '곡을 넣으면 그 채보를 여기서 봅니다.'
                  : !ready
                    ? song.status === 'error'
                      ? '곡 분석에 실패해 채보가 없습니다. 관리에서 다시 분석할 수 있습니다.'
                      : '곡을 분석하는 중입니다. 끝나면 채보를 만듭니다.'
                    : props.chartFailed
                      ? '채보를 만들지 못했습니다. Enter를 누르면 다시 만들고 이유를 알려 줍니다.'
                      : '채보를 계산하는 중…'}
              </p>
            ))}
          {tab === 'records' &&
            (song && ready ? (
              <>
                <RecordList records={props.records} currentChartId={props.currentChartId} ruleset={props.ruleset} generator={props.generator} onPattern={props.onPattern} onPickChart={props.onPickChart} />
                <section className="panel-group">
                  <BestReplay song={song} chart={chart} onWatchBest={props.onWatchBest} onHelp={setHelp} />
                  {props.retiredRecords > 0 && (
                    <p className="hint" data-testid="retired-records">
                      이전 난이도 체계로 만든 채보 {props.retiredRecords}개의 기록은 여기에 나오지 않습니다. 채보와 기록은 보관함에 그대로 있습니다.
                    </p>
                  )}
                  {props.retiredCharts.map((r) => (
                    <p key={r.keyMode} className="hint" data-testid="retired-charts">
                      {r.keyMode} 모드가 없어져 이 곡의 {r.keyMode} 채보 {r.count}개는 플레이할 수 없습니다. 채보와 기록은 보관함에 그대로 있습니다.
                    </p>
                  ))}
                </section>
              </>
            ) : (
              <p className="hint">{song ? '곡을 분석한 뒤에 기록이 남습니다.' : '곡을 넣고 플레이하면 기록이 여기에 남습니다.'}</p>
            ))}
          {tab === 'manage' && (song ? <ManagePage key={song.id} {...props} song={song} analysis={analysis} onAnalysis={setAnalysis} onHelp={setHelp} /> : <p className="hint">곡을 넣으면 그 곡과 채보를 여기서 관리합니다.</p>)}
        </div>
        <p className="select-panel-help" data-testid="song-info-help" aria-live="polite">
          {props.status || help}
        </p>
      </div>
      <aside className="info-preview">
        {song && chart ? <StagePreview song={song} chart={chart} settings={props.settings} /> : <div className="chart-stage empty" />}
      </aside>
    </section>
  );
}

/** The chart on the track beside the page, with where the preview is in the song and the section it is in. */
function StagePreview({ song, chart, settings }: { song: Song; chart: ServerChart; settings: Settings }) {
  const sketch = useSketch(song);
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const read = () => setNow(menuMusic.songMs(song.id));
    read();
    const timer = window.setInterval(read, 250);
    return () => window.clearInterval(timer);
  }, [song.id]);
  const section = now !== null ? sketch?.sections.find((s) => now >= s.t && now < s.endT) : undefined;
  return (
    <>
      <div className="info-preview-head">
        <span className="cap">미리보기</span>
        <b className="num">
          {now === null ? '–:––' : clockText(now)} / {clockText(song.durationMs)}
        </b>
        {section && <span className="section">{sectionLabel(section.label)}</span>}
      </div>
      <ChartStage chart={chart} settings={settings} clock={() => menuMusic.songMs(song.id)} startMs={song.previewMs ?? 0} />
    </>
  );
}

/** A row of more than one control (a chart's files, the stems): its name, and its buttons beside each other, each of them a stop of the cursor. */
function ToolRow({ label, help, onHelp, testId, children }: { label: string; help: string; onHelp: (help: string) => void; testId?: string; children: ReactNode }) {
  return (
    <div className="opt opt-links" data-testid={testId} onFocus={() => onHelp(help)}>
      <span className="opt-name">{label}</span>
      <span className="opt-value">{children}</span>
    </div>
  );
}

/** A row that deletes, on a second press within TWO_PRESS_MS; what goes with it is said again under it until then. */
function DeleteRow({ label, help, testId, of, onDelete, onHelp }: { label: string; help: string; testId: string; /** What it deletes now. */ of: string; onDelete: () => void; onHelp: (help: string) => void }) {
  const press = useTwoPress(onDelete);
  // another chart in place (the arrows and Tab keep the focus on this button): the first press was for the one before
  useEffect(press.disarm, [of]);
  return (
    <>
      <button className="opt opt-action danger" data-testid={testId} {...press.buttonProps} onClick={press.press} onFocus={() => onHelp(help)}>
        <span className="opt-name">{label}</span>
        <span className="opt-value">
          <b className="opt-button">{press.armed ? '한 번 더 누르면 지웁니다' : '지우기'}</b>
        </span>
      </button>
      {press.armed && <p className="hint">{help}</p>}
    </>
  );
}

/** Opt-in for a single song. Its ordinary preview and keysounds work during inference. */
function SeparationRow({ song, settings, onHelp }: { song: Song; settings: Settings; onHelp: (help: string) => void }) {
  const [status, setStatus] = useState<SeparationStatus | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [solo, setSolo] = useState<AudioTrack | null>(null);
  const [pollFailed, setPollFailed] = useState(false);

  // A song change remounts the page. Only watch an actual job, and stop
  // polling before sending an action so an old GET cannot undo a new state.
  useEffect(() => {
    if (pending || pollFailed || status?.state === 'ready' || (status?.state === 'idle' && !status.busy)) return;
    let current = true;
    const timer = window.setTimeout(() => {
      api.separation(song.id).then((s) => {
        if (current) setStatus(s);
      }).catch(() => {
        if (current) setPollFailed(true);
      });
    }, status ? 1200 : 0);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [song.id, status, pending, pollFailed]);

  useEffect(() => () => menuMusic.solo(song.id, null), [song.id]);

  const act = async (action: SeparationAction) => {
    setPending(true);
    setPollFailed(false);
    setError('');
    try {
      setStatus(await api.separate(song.id, action));
    } catch (e) {
      setError(e instanceof Error ? e.message : '분리 요청이 실패했습니다.');
    } finally {
      setPending(false);
    }
  };
  const audition = (track: AudioTrack | null) => {
    if (status?.state !== 'ready') return;
    if (!menuMusic.playing(song.id)) {
      menuMusic.play(song.id, api.audioUrl(song.id), song.previewMs ?? 0, musicLevel(settings) * PREVIEW_VOLUME);
    }
    setError('');
    setSolo(track);
    menuMusic.solo(song.id, track ? api.trackUrl(song.id, track, status.revision) : null, () => {
      setSolo(null);
      setError('트랙을 재생할 수 없어 원곡으로 돌아왔습니다.');
    });
  };
  const label = (name: AudioTrack) => name === 'other' ? '나머지' : TRACK_LABELS[name];
  return (
    <>
      <ToolRow label="트랙 분리" testId="stem-separation" onHelp={onHelp}
        help="곡을 보컬 · 드럼 · 베이스 · 기타 · 피아노 · 나머지로 정밀하게 나눠 키음으로 쓰고, 따로 듣거나 저장합니다. 이 PC에서 BS-RoFormer SW(비상업용으로 취급)를 씁니다. 채보와 기록은 그대로입니다.">
        {pollFailed && (
          <button className="small" data-testid="separation-retry" onClick={() => setPollFailed(false)}>분리 상태 다시 확인</button>
        )}
        {!status && !pollFailed && <span className="stem-hint">확인 중…</span>}
        {status?.state === 'idle' && (
          <>
            {status.error && <span className="stem-hint error" role="alert">{status.error}</span>}
            <span className="stem-hint">
              {!status.available ? '채보 생성 환경을 먼저 설치하세요' : status.busy ? '다른 곡을 분리하는 중' :
                `${status.device === 'cuda' ? 'GPU' : 'CPU · 오래 걸림'} · 처음에 모델 ${Math.ceil(status.downloadBytes / 1e6)} MB 다운로드`}
            </span>
            <button className="small" disabled={pending || !status.available || status.busy}
              data-testid="separation-start" onClick={() => void act('start')}>6트랙으로 분리</button>
          </>
        )}
        {status?.state === 'running' && (
          <>
            <span className="stem-hint" aria-live="polite">{status.step}</span>
            <progress className="stem-progress" aria-label="트랙 분리 진행률" value={status.fraction} max={1} />
            <span className="num">{Math.floor(status.fraction * 100)}%</span>
            <button data-testid="separation-cancel" className="small" disabled={pending} onClick={() => void act('cancel')}>취소</button>
          </>
        )}
        {status?.state === 'ready' && (
          <>
            {status.enabled && !settings.keysound && <span className="stem-hint">설정의 소리에서 키음이 꺼져 있습니다</span>}
            <button className="small stem-choice" disabled={pending} aria-pressed={status.enabled}
              data-testid="separation-use" onClick={() => void act(status.enabled ? 'disable' : 'enable')}>
              {status.enabled ? '정밀 키음 켬' : '정밀 키음 끔'}
            </button>
            <a className="button small" data-testid="stems-download" href={api.tracksZipUrl(song.id, status.revision)}
              download={`${song.title} - stems.zip`}>6트랙 저장 (FLAC · ZIP)</a>
          </>
        )}
        {error && <span className="stem-hint error" role="alert">{error}</span>}
      </ToolRow>
      {status?.state === 'ready' && (
        <ToolRow label="따로 듣기" testId="stem-solo" onHelp={onHelp} help="미리 듣던 위치에서 악기 하나만 듣고, 고른 악기를 파일로 저장합니다. 이 화면을 벗어나면 원곡으로 돌아갑니다.">
          {([null, 'vocals', 'drums', 'bass', 'guitar', 'piano', 'other'] as const).map((track) => (
            <button key={track ?? 'mix'} className="small stem-choice" data-testid={`solo-${track ?? 'mix'}`}
              aria-pressed={solo === track} onClick={() => audition(track)}>{track ? label(track) : '원곡'}</button>
          ))}
          {solo && <a className="button small" data-testid="stem-download" href={api.trackUrl(song.id, solo, status.revision)}
            download={`${song.title} - ${solo}.flac`}>{label(solo)} 저장</a>}
        </ToolRow>
      )}
    </>
  );
}

/**
 * 관리: what is done with the chart chosen (the editor, a file of it, its removal), and with its song:
 * its own offset, its stems, its analysis (made again only where it is out of date or failed), its removal.
 */
function ManagePage(props: Props & { song: Song; /** 분석 정보 is open. */ analysis: boolean; onAnalysis: (open: boolean) => void; onHelp: (help: string) => void }) {
  const { song, chart, onHelp } = props;
  const ready = song.status === 'ready';
  const failed = song.status === 'error';
  const saved = chart && props.savedChart?.chartId === chart.meta.chartId ? props.savedChart : null;
  const corrected = correctionText(song.overrides);
  return (
    <>
      {chart && (
        <section className="panel-group" data-testid="chart-tools">
          <h3>이 채보</h3>
          <ActionOption label="채보 편집" action="열기" testId="edit-chart" onPress={props.onEditChart} onHelp={onHelp} help="이 채보를 에디터에서 고칩니다. 고친 채보는 따로 저장됩니다." />
          <ToolRow label="내보내기" onHelp={onHelp} help="고른 형식의 파일로 이 채보를 내보냅니다. 음원은 넣지 않고 파일 이름만 적습니다.">
            {exportFormats(chart.meta.keyMode).map((f) => (
              <a key={f} className="button small" href={api.exportUrl(chart.meta.chartId, f)} download data-testid={`export-${f}`}>
                {EXPORT_LABELS[f]}
              </a>
            ))}
          </ToolRow>
          {saved && <DeleteRow label="이 채보 지우기" testId="delete-saved" of={saved.chartId} onDelete={() => props.onDeleteSaved(saved)} onHelp={onHelp} help="이 채보를 지웁니다. 이 채보의 기록도 함께 지워집니다." />}
        </section>
      )}
      <section className="panel-group" data-testid="song-tools">
        <h3>이 곡</h3>
        <NumberOption
          label="곡 오프셋"
          testId="song-offset"
          passEnter
          value={props.songOffsetMs}
          min={-SONG_OFFSET_MAX}
          max={SONG_OFFSET_MAX}
          step={1}
          bigStep={5}
          format={signedMs}
          onChange={props.onSongOffset}
          onHelp={onHelp}
          help={`이 곡만 어긋날 때 판정과 노트를 함께 늦추거나(+) 당깁니다(−). ←→ 1ms, Shift와 함께 5ms. 플레이 중에 바꾸는 키는 ${props.songOffsetKeys}입니다. 기록과 채보는 그대로입니다.`}
        />
        {ready && <SeparationRow song={song} settings={props.settings} onHelp={onHelp} />}
        {failed && (
          <p className="hint error" data-testid="analysis-failure">
            분석 실패 · {failureReason(song.error)}
          </p>
        )}
        {failed && song.error && (
          <details className="raw-error">
            <summary>자세히</summary>
            <code>{song.error}</code>
          </details>
        )}
        {(failed || (ready && song.outdated)) && (
          <ActionOption
            label="다시 분석"
            action="시작"
            testId="reanalyze"
            onPress={props.onReanalyze}
            onHelp={onHelp}
            help={`${failed ? '' : '이 곡을 분석한 뒤로 분석기가 바뀌었습니다. '}지금 설치된 분석기로 곡을 다시 분석하고 채보를 새로 만듭니다.`}
          />
        )}
        {ready && corrected && (
          <ActionOption
            label={`예전 박자 보정 (${corrected})`}
            action="지우기"
            testId="clear-corrections"
            onPress={() => void props.onPatch({ clearBpm: true, offsetShiftMs: 0 })}
            onHelp={onHelp}
            help="예전 버전에서 고친 BPM과 첫 박 위치입니다. 이제 생성기가 박자를 직접 정하므로 채보에는 쓰이지 않고, 남아 있으면 이 곡만 박자·멜로디 보정을 받지 못합니다. 지우면 곡을 다시 분석하고 채보를 새로 만듭니다."
          />
        )}
        {ready && (
          <FoldRows label="분석 정보" names="분석기 · 파형 · 마디선 · 구간" testId="toggle-analysis" pressOnly open={props.analysis} onOpen={props.onAnalysis} onHelp={onHelp} help="곡을 분석한 결과를 봅니다: 쓴 분석기, 파형과 마디선, 구간(인트로 · 벌스 · 후렴…).">
            {song.analyzer?.backends && (
              <p className="hint" data-testid="analysis-backends">
                {Object.entries(song.analyzer.backends)
                  .map(([kind, name]) => `${BACKEND_KIND_LABELS[kind] ?? kind} ${backendLabel(name)}`)
                  .join(' · ')}
              </p>
            )}
            <AnalysisView songId={song.id} />
          </FoldRows>
        )}
        <DeleteRow label="곡 삭제" testId="remove-song" of={song.id} onDelete={props.onRemoveSong} onHelp={onHelp} help="곡을 라이브러리에서 지웁니다. 이 곡의 기록도 함께 지워집니다." />
      </section>
    </>
  );
}

/** A share as a line of a list: its name, how much, and a bar of it. */
function Share({ name, share, title, className = '' }: { name: string; share: number; title?: string; className?: string }) {
  const pct = Math.round(share * 100);
  return (
    <div className={`share ${className}`} title={title}>
      <span className="share-text">
        {name} <strong>{pct}%</strong>
      </span>
      <i className="share-bar" aria-hidden="true">
        <i style={{ width: `${Math.min(100, pct)}%` }} />
      </i>
    </div>
  );
}

/**
 * 채보: the chart chosen in numbers. The whole chart along the song (its sections, its notes by
 * lane; while a practice is set, its stretch is picked here), its density, how many notes and how
 * hard, and the patterns it is made of; what fewer look for (what its notes follow, the skills it
 * asks for, how it was made) is folded under them. ←→ compare the difficulties, folded or not.
 */
function ChartPage(props: {
  chart: ServerChart;
  keysound: boolean;
  practice: PracticeOptions | null;
  onSelectRange: (startMs: number, endMs: number) => void;
  /** 자세히 is open. */
  details: boolean;
  onDetails: (open: boolean) => void;
  onHelp: (help: string) => void;
}) {
  const { chart } = props;
  const m = chart.meta;
  const holds = chart.notes.filter((n) => n.type === 'hold').length;
  const keyed = props.keysound && !(chart.sounds?.length ?? 0) ? keysoundStems(chart.notes) : [];
  return (
    <section className="chart-preview" data-testid="chart-preview">
      <ChartMinimap chart={chart} selection={props.practice ? [props.practice.startMs, props.practice.endMs] : null} onSelect={props.practice ? props.onSelectRange : undefined} onHelp={props.onHelp} />
      <div className="graph-label">
        <span>NPS</span>
        <span>최대 {m.nps.peak}</span>
      </div>
      <NpsGraph graph={m.nps.graph} />
      <div className="preview-stats">
        <div><span className="label">노트</span> <strong data-testid="chart-notes">{m.noteCount}</strong></div>
        <div><span className="label">롱노트</span> <strong data-testid="chart-holds">{holds}</strong></div>
        <div><span className="label">평균 / 최대 NPS</span> <strong>{m.nps.avg} / {m.nps.peak}</strong></div>
        <div><span className="label">세부 난이도</span> <strong>{m.rating.toFixed(2)}</strong></div>
        {m.source && m.source.kind !== 'generated' && (
          <div data-testid="chart-source">
            <span className="label">{KIND_LABELS[m.source.kind] ?? m.source.kind}</span>{' '}
            <strong>
              {m.chartName ?? ''}
              {m.source.format ? ` (${EXPORT_LABELS[m.source.format]})` : ''}
              {(chart.sounds?.length ?? 0) > 0 ? ` · 키음 ${chart.sounds?.length}개` : ''}
            </strong>
          </div>
        )}
        {m.source?.kind === 'imported' && (
          <div title="파일이 매긴 레벨과, 이 게임이 노트 밀도로 추정한 레벨" data-testid="chart-levels">
            <span className="label">레벨</span> <strong>{m.sourceLevel ? `원본 ${m.sourceLevel} · 추정 ${m.level}` : `추정 ${m.level}`}</strong>
          </div>
        )}
      </div>
      {m.densityLimited && <p className="hint">곡의 소리 밀도가 낮아 목표 레벨까지 올리지 못했습니다. 없는 소리에 노트를 만들지 않기 때문입니다.</p>}
      {m.patterns && (
        <div className="pattern-mix" data-testid="pattern-mix">
          <span className="cap">패턴</span>
          {PATTERN_LABELS.map(([key, label, title]) => (
            <Share key={key} className="pattern-chip" name={label} share={m.patterns?.[key] ?? 0} title={title} />
          ))}
        </div>
      )}
      <FoldRows
        label="자세히"
        names={`${m.keysound ? '악기 · ' : ''}스킬 · 양손 · 패턴 반복${aiMakingLabel(m) ? ' · 생성 정보' : ''}`}
        testId="chart-details"
        pressOnly
        open={props.details}
        onOpen={props.onDetails}
        onHelp={props.onHelp}
        help="노트가 따라가는 악기, 필요한 기술, 양손의 부담, 같은 음악이 되풀이될 때 패턴도 되풀이되는 정도를 봅니다. ←→ 다른 난이도와 비교합니다."
      >
        <div className="chart-shares">
          {m.keysound && (
            <div className="stem-mix" data-testid="stem-mix" title="노트가 따라가는 악기(스템) 비율 · 표시가 있는 악기는 키음이 납니다">
              <span className="cap">악기</span>
              {(Object.entries(m.keysound.shares) as [StemName, number][]).map(([stem, share]) =>
                share > 0 ? <Share key={stem} className={`stem stem-${stem} ${keyed.includes(stem) ? 'lead' : ''}`} name={STEM_LABELS[stem] ?? stem} share={share} title={keyed.includes(stem) ? '키음이 나는 악기' : undefined} /> : null,
              )}
            </div>
          )}
          <div className="skills">
            <span className="cap">스킬</span>
            {SKILL_LABELS.map(([key, label]) => (
              <Share key={key} className="skill" name={label} share={m.skillset?.[key] ?? 0} />
            ))}
          </div>
        </div>
        <div className="preview-stats">
          {m.handLoad && (
            <div title="손별 부담 (난이도 모델의 손 strain 비율)">
              <span className="label">왼손 / 오른손</span> <strong>{Math.round(m.handLoad.L * 100)} / {Math.round(m.handLoad.R * 100)}</strong>
            </div>
          )}
          {m.consistency?.loopLane != null && (
            <div title="구간 안에서 루프(1·2·4마디)가 되풀이될 때, 같은 박의 노트가 같은 레인에 놓인 비율" data-testid="loop-consistency">
              <span className="label">루프 패턴 일치</span> <strong>{Math.round(m.consistency.loopLane * 100)}%</strong>
            </div>
          )}
          {(m.consistency?.repeatLaneMirror ?? m.repeatConsistency) != null && (
            <div title="반복 구간(같은 후렴 등)에서 첫 등장과 같은 레인 패턴(또는 좌우 반전)을 쓴 비율">
              <span className="label">반복 패턴 일치</span> <strong>{Math.round((m.consistency?.repeatLaneMirror ?? m.repeatConsistency ?? 0) * 100)}%</strong>
            </div>
          )}
          {aiMakingLabel(m) && (
            <div className="chart-making" title="Mapperatorinator가 만든 채보: 모델 · 연산 정밀도 · 만드는 데 걸린 시간">
              <span className="label">AI 생성</span> <strong data-testid="chart-ai">{aiMakingLabel(m)}</strong>
            </div>
          )}
        </div>
      </FoldRows>
    </section>
  );
}

/** The best play of the chart chosen, watched again (where its replay was kept). */
function BestReplay({ song, chart, onWatchBest, onHelp }: { song: Song; chart: ServerChart | null; onWatchBest: (scoreId: number) => void; onHelp: (help: string) => void }) {
  const best = chart ? ((song.records ?? []).find((r) => r.chartId === chart.meta.chartId && r.hasReplay)?.bestScoreId ?? null) : null;
  if (best === null) return null;
  return <ActionOption label="최고 기록 리플레이" action="보기" testId="watch-best" onPress={() => onWatchBest(best)} onHelp={onHelp} help="지금 고른 채보의 최고 기록을 그대로 다시 봅니다." />;
}

/** A pattern's name: the default one, or its seed (as short as tells it apart); a saved chart's name. */
function patternName(r: ScoreRecord): string {
  if (r.kind && r.kind !== 'generated') return r.name || r.difficulty;
  return r.defaultSeed ? '기본' : `#${r.seed.toString(16).toUpperCase().padStart(8, '0').slice(0, 6)}`;
}

/**
 * The records of the difficulty chosen, a line per chart played (its patterns; the saved charts
 * when one of them is chosen): the chart Enter plays first, then the last played. Each column
 * holds two things, one over the other, so the line fits a narrow window: the pattern (and an
 * earlier generator's), the lamp and the level, the score rule's number and the other (RATE, or
 * the score and its grade), MAX COMBO and the fewest BREAK, the plays and the last day. Another
 * line is chosen with 고르기 to be played from now on: the default pattern as the options make
 * it, any other as it was made.
 */
function RecordList(props: {
  records: ScoreRecord[];
  currentChartId: string | null;
  ruleset: RulesetId;
  generator: string | null;
  onPattern?: (pattern: Pattern | null) => void;
  onPickChart: (chartId: string) => void;
}) {
  const rows = [...props.records].sort((a, b) => Number(b.chartId === props.currentChartId) - Number(a.chartId === props.currentChartId) || (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0));
  const rules = rulesetConfigs[props.ruleset];
  const pick = (r: ScoreRecord) => {
    if (r.kind && r.kind !== 'generated') props.onPickChart(r.chartId);
    else props.onPattern?.(r.defaultSeed && !olderGenerator(r, props.generator) ? null : r.chartId);
  };
  return (
    <section className="panel-group" data-testid="record-list">
      {rows.length > 0 && props.currentChartId && !rows.some((r) => r.chartId === props.currentChartId) && <p className="hint">지금 치는 채보는 아직 기록이 없습니다.</p>}
      {rows.length === 0 ? (
        <p className="hint">아직 기록이 없습니다.</p>
      ) : (
        <table className="record-table">
          <thead>
            <tr>
              <th>패턴</th>
              <th>램프</th>
              <th>{rules.scoring === 'rate' ? 'RATE' : rules.scoring === 'exscore' ? 'EX-SCORE' : '등급·점수'}</th>
              <th>MAX COMBO</th>
              <th>플레이</th>
              <th aria-label="고르기" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const head = recordHeadline(r, props.ruleset);
              const { score, grade } = recordScore(r, props.ruleset);
              // the RATE under the rule's own number; under 정밀 % (headed by the RATE) the score and its grade
              const second = head.label !== 'RATE' ? `RATE ${r.rate.toFixed(2)}%` : score !== null && grade ? `${grade} ${score.toLocaleString('en-US')}` : '–';
              const current = r.chartId === props.currentChartId;
              return (
                <tr key={r.chartId} className={current ? 'current' : ''} data-testid="record-row">
                  <td>
                    <b className="record-pattern" title={patternName(r)}>
                      {patternName(r)}
                    </b>
                    {olderGenerator(r, props.generator) && <span className="sub">이전 생성기</span>}
                  </td>
                  <td>
                    <span className={`lamp-text lamp-${lampClass(r.lamp)}`}>
                      <LampMark />
                      {r.lamp}
                    </span>
                    <span className="sub">{r.sourceLevel ? `원본 ${r.sourceLevel} · 추정 ${r.level}` : `Lv.${r.level}`}</span>
                  </td>
                  <td>
                    <b>{head.label === 'RATE' ? head.value : `${head.label} ${head.value}`}</b>
                    <span className="sub">{second}</span>
                  </td>
                  <td>
                    <b>{r.maxCombo.toLocaleString('en-US')}</b>
                    <span className="sub">
                      최소 {rules.missLabel} {r.minBreaks ?? '–'}
                    </span>
                  </td>
                  <td>
                    <b>{r.plays}회</b>
                    <span className="sub">{r.lastPlayedAt ? shortDayText(r.lastPlayedAt) : '–'}</span>
                  </td>
                  <td>
                    {current ? (
                      <span className="record-current">지금</span>
                    ) : (r.kind && r.kind !== 'generated') || props.onPattern ? (
                      <button className="small" data-testid="pick-pattern" onClick={() => pick(r)}>
                        고르기
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** Notes per second along the chart, as an area. */
export function NpsGraph({ graph }: { graph: number[] }) {
  const max = Math.max(1, ...graph);
  const w = 360;
  const h = 70;
  const step = graph.length > 1 ? w / (graph.length - 1) : w;
  const points = graph.map((v, i) => `${(i * step).toFixed(1)},${(h - (v / max) * h).toFixed(1)}`).join(' ');
  return (
    <svg className="nps-graph" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label="NPS 그래프">
      <polygon points={`0,${h} ${points} ${w},${h}`} className="nps-area" />
      <polyline points={points} className="nps-line" />
    </svg>
  );
}
