import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { WorkbenchStore } from '../core/store';
import { useWorkbenchStore } from '../hooks/useStore';

interface Props {
  store: WorkbenchStore;
}

function DurationInput(props: { duration: number; onChange: (v: number) => void }): ReactElement {
  const [text, setText] = useState(String(props.duration));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(String(props.duration));
  }, [props.duration]);
  return (
    <input
      type="number"
      min={0.1}
      step={0.5}
      value={text}
      onFocus={() => {
        focused.current = true;
      }}
      onChange={(e) => {
        setText(e.target.value);
        const v = parseFloat(e.target.value);
        if (Number.isFinite(v) && v > 0) props.onChange(v);
      }}
      onBlur={() => {
        focused.current = false;
        setText(String(props.duration));
      }}
    />
  );
}

export function Timeline({ store }: Props) {
  const state = useWorkbenchStore(store);
  const { doc, selectedId, playTime, playing } = state;
  const duration = doc.duration;
  const selected = selectedId ? doc.objects[selectedId] : null;
  const clip = selected?.pathMotion ?? null;

  const pct = Math.min(100, (playTime / duration) * 100);
  const clipStartPct = clip ? Math.min(100, (clip.startTime / duration) * 100) : 0;
  const clipEndPct = clip ? Math.min(100, (clip.endTime / duration) * 100) : 0;

  return (
    <div className="panel timeline">
      <div className="timeline-controls">
        <button onClick={() => (playing ? store.pause() : store.play())}>
          {playing ? '⏸ 暂停' : '▶ 播放'}
        </button>
        <button onClick={() => store.stop()}>■ 停止</button>
        <input
          type="range"
          min={0}
          max={duration}
          step={0.01}
          value={playTime}
          onChange={(e) => store.seek(parseFloat(e.target.value))}
          aria-label="时间轴拖动"
        />
        <span className="time-readout">
          {playTime.toFixed(2)} / {duration.toFixed(2)} s
        </span>
        <label className="duration-edit">
          时长
          <DurationInput duration={duration} onChange={(v) => store.setDuration(v)} />
          s
        </label>
      </div>

      <div className="timeline-track">
        <div className="track-line" />
        {clip && (
          <div
            className="path-clip-band"
            title={`路径片段 ${clip.startTime.toFixed(2)}s → ${clip.endTime.toFixed(2)}s（此后保持终点）`}
            style={{ left: `${clipStartPct}%`, width: `${Math.max(0, clipEndPct - clipStartPct)}%` }}
          />
        )}
        {clip && clipEndPct < 100 && (
          <div
            className="path-clip-hold"
            title="片段结束后保持终点"
            style={{ left: `${clipEndPct}%`, width: `${100 - clipEndPct}%` }}
          />
        )}
        <div className="track-playhead" style={{ left: `${pct}%` }} />
        {selected?.keyframes.map((kf) => (
          <button
            key={kf.time}
            className="kf-dot"
            title={`跳到 t=${kf.time.toFixed(2)}s 关键帧`}
            style={{ left: `${(kf.time / duration) * 100}%` }}
            onClick={() => store.seek(kf.time)}
          >
            ◆
          </button>
        ))}
      </div>
      <p className="timeline-hint">
        关键帧之间按时间线性插值；角度直接对连续输入值插值（不走最短转向，例如 0→2π 正向转一圈）；
        无关键帧的属性播放时取默认值。◆ 为当前选中对象的关键帧，点击可跳转。
        {clip && '绿色条为路径运动片段区间（右侧浅色为终点保持区）。'}
      </p>
    </div>
  );
}
