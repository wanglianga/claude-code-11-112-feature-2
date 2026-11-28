import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { WorkbenchStore } from '../core/store';
import { useWorkbenchStore } from '../hooks/useStore';
import { buildPathIndex } from '../core/pathMotion';
import type { AnimatableProp, PathOrientationMode } from '../core/types';

interface Props {
  store: WorkbenchStore;
}

const PROP_LABELS: Record<AnimatableProp, string> = {
  tx: '平移 X',
  ty: '平移 Y',
  rotation: '旋转 (rad)',
  scaleX: '缩放 X',
  scaleY: '缩放 Y',
};

const PROPS: AnimatableProp[] = ['tx', 'ty', 'rotation', 'scaleX', 'scaleY'];

function fmt(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  return Number(n.toFixed(3)).toString();
}

/**
 * 带本地文本缓冲的数字输入：
 * 聚焦期间允许输入 "-"、"1." 等中间态，实时解析值走合并式历史，
 * 失焦/回车时做最终提交并与外部值重新对齐。
 */
function NumberInput(props: {
  value: number;
  step: number;
  onLive: (v: number) => void;
  onCommit: (v: number) => void;
}): ReactElement {
  const [text, setText] = useState(String(props.value));
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setText(String(props.value));
  }, [props.value]);

  return (
    <input
      type="number"
      step={props.step}
      value={text}
      onFocus={() => {
        focused.current = true;
      }}
      onChange={(e) => {
        setText(e.target.value);
        const v = parseFloat(e.target.value);
        if (Number.isFinite(v)) props.onLive(v);
      }}
      onBlur={(e) => {
        focused.current = false;
        const v = parseFloat(e.target.value);
        if (Number.isFinite(v)) props.onCommit(v);
        setText(String(props.value));
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

const INDEX_SOURCE_LABELS: Record<string, string> = {
  'cache-hit': '缓存命中',
  built: '首次构建',
  'stale-rebuilt': '旧索引迟到，已按当前路径版重建',
};

/**
 * 路径运动编辑区：拐点增删改、片段起止时刻、姿态模式，
 * 以及画布位置的反查信息（所用路径版、段、运动时间、索引处理范围）。
 */
function PathMotionSection({
  store,
  objectId,
}: {
  store: WorkbenchStore;
  objectId: string;
}): ReactElement {
  const state = useWorkbenchStore(store);
  const obj = state.doc.objects[objectId];
  const clip = obj?.pathMotion ?? null;
  const trace = state.pathTraces[objectId];
  const lastUpdate = state.lastPathIndexUpdate;

  if (!obj) return <></>;

  if (!clip) {
    return (
      <section className="path-motion">
        <h4>路径运动（折线按弧长匀速）</h4>
        <p className="muted">
          未启用。启用后：t≥起始时刻时对象沿父局部系中的折线路径匀速运动（拐弯不忽快忽慢），
          结束时刻保持终点。
        </p>
        <button onClick={() => store.addPathMotion(objectId)}>启用路径运动</button>
      </section>
    );
  }

  const index = buildPathIndex(clip.points, clip.version);
  const segCount = Math.max(0, clip.points.length - 1);

  return (
    <section className="path-motion">
      <h4>路径运动（折线按弧长匀速）</h4>
      <p className="id-line">
        路径版 <code>v{clip.version}</code> · {clip.points.length} 点 / {segCount} 段 · 总弧长{' '}
        {fmt(index.total)}（父局部几何长度，不计父缩放）
      </p>

      <div className="path-times">
        <label className="prop-row">
          <span>起始时刻 (s)</span>
          <NumberInput
            value={Number(clip.startTime.toFixed(4))}
            step={0.1}
            onLive={() => undefined}
            onCommit={(v) => store.setPathClipTimes(objectId, v, clip.endTime)}
          />
        </label>
        <label className="prop-row">
          <span>结束时刻 (s)</span>
          <NumberInput
            value={Number(clip.endTime.toFixed(4))}
            step={0.1}
            onLive={() => undefined}
            onCommit={(v) => store.setPathClipTimes(objectId, clip.startTime, v)}
          />
        </label>
        <label className="prop-row">
          <span>姿态模式</span>
          <select
            value={clip.orientation}
            onChange={(e) =>
              store.setPathOrientation(objectId, e.target.value as PathOrientationMode)
            }
          >
            <option value="follow">跟随非零段方向（尖角瞬变）</option>
            <option value="keep">保持原朝向（旋转走关键帧）</option>
          </select>
        </label>
      </div>

      <ul className="path-point-list">
        {clip.points.map((p, i) => (
          <li key={i} className="path-point-row">
            <span className="path-point-name">
              #{i}
              {i === 0 ? ' 起点' : i === clip.points.length - 1 ? ' 终点' : ''}
            </span>
            <NumberInput
              value={Number(p.x.toFixed(4))}
              step={1}
              onLive={(v) => store.setPathPoint(objectId, i, { x: v, y: p.y }, false)}
              onCommit={(v) => store.setPathPoint(objectId, i, { x: v, y: p.y }, true)}
            />
            <NumberInput
              value={Number(p.y.toFixed(4))}
              step={1}
              onLive={(v) => store.setPathPoint(objectId, i, { x: p.x, y: v }, false)}
              onCommit={(v) => store.setPathPoint(objectId, i, { x: p.x, y: v }, true)}
            />
            <button
              className="small"
              title="在此点后插入拐点（取相邻中点）"
              onClick={() => store.insertPathPoint(objectId, i)}
            >
              ＋
            </button>
            <button
              className="danger small"
              disabled={clip.points.length <= 1}
              title={clip.points.length <= 1 ? '至少保留 1 个点' : '删除该拐点'}
              onClick={() => store.removePathPoint(objectId, i)}
            >
              ✕
            </button>
          </li>
        ))}
      </ul>
      <div className="kf-actions">
        <button onClick={() => store.appendPathPoint(objectId)}>在末尾加点</button>
        <button className="danger" onClick={() => store.removePathMotion(objectId)}>
          移除路径运动
        </button>
      </div>

      <p className="muted">
        片段内（t≥{fmt(clip.startTime)}s）平移由路径接管，普通平移帧仅起始时刻前生效；
        t≥{fmt(clip.endTime)}s 保持终点。零长段不占时不定向；全路径零长时留起点与原朝向。
        可直接在画布上拖动拐点。
      </p>

      <h4>位置反查（播放/拖动时间轴时）</h4>
      {trace ? (
        <table className="view-table">
          <tbody>
            <tr>
              <th>所用路径版</th>
              <td>v{trace.pathVersion}（索引来源：{INDEX_SOURCE_LABELS[trace.indexSource]}）</td>
            </tr>
            <tr>
              <th>所在段 / 段内参数</th>
              <td>
                {trace.segmentIndex < 0
                  ? '全零长路径（留起点）'
                  : `段 #${trace.segmentIndex} / u=${fmt(trace.u)}`}
              </td>
            </tr>
            <tr>
              <th>运动时间 / 已走弧长</th>
              <td>
                {fmt(trace.motionTime)} s / {fmt(trace.arcLength)}（总长 {fmt(trace.totalLength)}）
              </td>
            </tr>
            <tr>
              <th>后段定位处理范围</th>
              <td>二分定位比较 {trace.locateVisits} 次（无需重查前段累计）</td>
            </tr>
          </tbody>
        </table>
      ) : (
        <p className="muted">拖动时间轴或播放后，此处反查画布位置所用的路径版、段与运动时间。</p>
      )}
      {lastUpdate && lastUpdate.objectId === objectId && (
        <p className="id-line">
          前段编辑处理范围：{lastUpdate.reason} → 重算段 [{lastUpdate.fromSeg}…
          {lastUpdate.toSeg}]（路径版 v{lastUpdate.pathVersion}）
        </p>
      )}
    </section>
  );
}

export function DetailsPanel({ store }: Props) {
  const state = useWorkbenchStore(store);
  const { doc, displayDoc, views, selectedId, playTime } = state;

  if (!selectedId || !doc.objects[selectedId]) {
    return (
      <div className="panel details">
        <h3>详情</h3>
        <p className="muted">未选中对象。在画布上点击部件，或在对象树中选择。</p>
      </div>
    );
  }

  const editObj = doc.objects[selectedId];
  const displayObj = displayDoc.objects[selectedId];
  const view = views[selectedId];
  const M = view.world;

  return (
    <div className="panel details">
      <h3>详情：{editObj.name}</h3>
      <p className="id-line">
        稳定编号 <code>{editObj.id}</code> · 父级{' '}
        <code>{editObj.parentId ?? '场景根'}</code> · 绘制顺序 order={editObj.order}
      </p>

      <section className="coord-convention">
        <h4>画布坐标约定</h4>
        <p>
          屏幕坐标系：原点在画布左上角，<b>x 向右、y 向下</b>；旋转角单位为弧度，
          <b>正值视觉上顺时针</b>。文档坐标与屏幕方向一致，画布缩放/窗口方向变化时文档坐标不变。
          局部矩阵按 <b>T(平移)·R(旋转)·S(缩放)</b> 合成——先缩放、再旋转、后平移；
          世界矩阵由根到当前逐级相乘。
        </p>
      </section>

      <section>
        <h4>局部属性（编辑源值，可设关键帧）</h4>
        <div className="prop-grid">
          {PROPS.map((prop) => (
            <label key={prop} className="prop-row">
              <span>{PROP_LABELS[prop]}</span>
              <NumberInput
                value={Number(editObj.local[prop].toFixed(4))}
                step={prop === 'rotation' ? 0.05 : 0.1}
                onLive={(v) => store.setLocalProp(selectedId, prop, v, false)}
                onCommit={(v) => store.setLocalProp(selectedId, prop, v, true)}
              />
            </label>
          ))}
        </div>
        {state.scrubbing && (
          <p className="warn-line">
            当前为播放/拖动时间轴的采样视图（t={playTime.toFixed(2)}s），修改局部值会回到编辑态。
          </p>
        )}
      </section>

      <PathMotionSection store={store} objectId={selectedId} />

      <section>
        <h4>实际访问对象视图（当前画布真实值）</h4>
        <table className="view-table">
          <tbody>
            <tr>
              <th>世界位置</th>
              <td>({fmt(view.worldPosition.x)}, {fmt(view.worldPosition.y)})</td>
            </tr>
            <tr>
              <th>世界旋转</th>
              <td>{fmt(view.worldRotation)} rad（连续值，不做最短转向）</td>
            </tr>
            <tr>
              <th>世界缩放</th>
              <td>sx={fmt(view.worldScaleX)}，sy={fmt(view.worldScaleY)}</td>
            </tr>
            <tr>
              <th>显示态局部</th>
              <td>
                tx={fmt(displayObj.local.tx)} ty={fmt(displayObj.local.ty)} rot={fmt(displayObj.local.rotation)}
                {' '}sx={fmt(displayObj.local.scaleX)} sy={fmt(displayObj.local.scaleY)}
              </td>
            </tr>
          </tbody>
        </table>
        <h4>世界矩阵（祖先→当前相乘结果）</h4>
        <table className="matrix-table">
          <tbody>
            {[0, 3, 6].map((base) => (
              <tr key={base}>
                {[0, 1, 2].map((off) => (
                  <td key={off}>{fmt(M[base + off])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h4>关键帧（共 {editObj.keyframes.length} 个）</h4>
        <div className="kf-actions">
          <button onClick={() => store.addKeyframeAtCurrentTime(selectedId)}>
            在 t={playTime.toFixed(2)}s 记录/覆盖关键帧
          </button>
          <button
            onClick={() => store.addKeyframe(selectedId, 0)}
            title="用当前局部值在 0 秒写入"
          >
            在 0s 记录
          </button>
        </div>
        {editObj.keyframes.length === 0 ? (
          <p className="muted">
            无关键帧：播放时该对象所有属性取默认值（平移/旋转=0，缩放=1）。
          </p>
        ) : (
          <ul className="kf-list">
            {editObj.keyframes.map((kf) => (
              <li key={kf.time}>
                <span className="kf-time">t={kf.time.toFixed(2)}s</span>
                <span className="kf-props">
                  {PROPS.filter((p) => kf.values[p] !== undefined).map((p) => (
                    <code key={p}>
                      {p}={fmt(kf.values[p] as number)}
                    </code>
                  ))}
                </span>
                <button
                  className="danger small"
                  onClick={() => store.removeKeyframeAt(selectedId, kf.time)}
                >
                  删除
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
