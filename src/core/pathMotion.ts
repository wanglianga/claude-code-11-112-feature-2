import type { Vec2 } from './math2d';
import type { PathMotionClip } from './types';

/**
 * 折线路径运动：按弧长匀速推进。
 *
 * 定位结构决策（题目要求二选一，此处选定并固化）：
 *   维护「段长 + 累计弧长」索引（PathIndex），随机定位用二分查找，
 *   不再每次从头累计。代价是前端拐点变动时必须更新后文距离——
 *   由 updatePathIndexFromSegment 从受影响的最早一段起增量重算，
 *   前缀（未受编辑影响的段）原样保留。
 *
 *   精度保持不变：增量更新从不变的前缀累计值继续顺序累加，
 *   累加顺序与全量重建完全一致，结果逐位相等（测试逐字段断言）。
 *
 * 采样时按 clip.version 做“旧索引迟到核对”：缓存索引的版本落后于
 * 路径版本一律重建，绝不使用过期几何。
 */

/** 段长 + 累计弧长索引 */
export interface PathIndex {
  /** 构建时对应的 PathMotionClip.version */
  version: number;
  /** 构建时的折线顶点引用（只读使用，保证索引与几何一致） */
  points: Vec2[];
  /** segLengths[i] = |points[i+1] - points[i]|，父局部坐标几何长度（不计父缩放） */
  segLengths: number[];
  /** cumulative[0]=0，cumulative[i+1]=cumulative[i]+segLengths[i]，长度=点数 */
  cumulative: number[];
  /** 总弧长 = cumulative 末项 */
  total: number;
}

/** 弧长定位结果 */
export interface PathLocation {
  /** 所在段索引；-1 表示全路径零长（位置恒为起点） */
  segmentIndex: number;
  /** 段内参数 [0,1] */
  u: number;
  /** 父局部坐标下的位置 */
  position: Vec2;
  /** 非零段的单位方向；全零长路径为 null（不定向，保持原朝向） */
  direction: Vec2 | null;
  /** 二分定位的比较次数（后段定位实际处理范围的度量） */
  visits: number;
}

/** 全量构建段长 + 累计弧长索引 */
export function buildPathIndex(points: Vec2[], version: number): PathIndex {
  const segLengths: number[] = [];
  const cumulative: number[] = [0];
  for (let i = 0; i < points.length - 1; i++) {
    const len = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
    segLengths.push(len);
    cumulative.push(cumulative[i] + len);
  }
  return {
    version,
    points,
    segLengths,
    cumulative,
    total: cumulative[cumulative.length - 1] ?? 0,
  };
}

export interface PathIndexUpdate {
  index: PathIndex;
  /** 本次更新实际处理的段范围 [fromSeg, toSeg]（含端点；无段时为 [0,-1]） */
  range: { fromSeg: number; toSeg: number };
}

/**
 * 拐点变动后的增量更新：只重算 [fromSeg, 末段] 的段长与累计弧长，
 * [0, fromSeg) 的前缀从旧索引原样保留。
 *
 * 调用方保证 fromSeg 之前的段未受本次编辑影响（改点 i → fromSeg=max(0,i-1)；
 * 插入/删除同理）。prev 为 null 或前缀不足时退化为全量重建。
 * 累加顺序与 buildPathIndex 一致，精度保持不变。
 */
export function updatePathIndexFromSegment(
  prev: PathIndex | null,
  points: Vec2[],
  fromSeg: number,
  version: number,
): PathIndexUpdate {
  const segCount = Math.max(0, points.length - 1);
  const start = Math.max(0, Math.min(fromSeg, segCount));
  const prefixOk =
    prev !== null &&
    prev.segLengths.length >= start &&
    prev.cumulative.length >= start + 1;

  const segLengths: number[] = [];
  const cumulative: number[] = [];
  let from = start;
  if (prefixOk && start > 0) {
    for (let i = 0; i < start; i++) segLengths.push(prev!.segLengths[i]);
    for (let i = 0; i <= start; i++) cumulative.push(prev!.cumulative[i]);
  } else {
    // 无前缀可保留：从 0 全量
    from = 0;
    cumulative.push(0);
  }
  for (let i = from; i < segCount; i++) {
    const len = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
    segLengths.push(len);
    cumulative.push(cumulative[cumulative.length - 1] + len);
  }
  if (cumulative.length === 0) cumulative.push(0);
  return {
    index: {
      version,
      points,
      segLengths,
      cumulative,
      total: cumulative[cumulative.length - 1],
    },
    range: { fromSeg: from, toSeg: segCount - 1 },
  };
}

/**
 * 按已走弧长 s 定位段与段内位置。
 *
 * 规则：
 * - 段边界归后段：段 i 的弧长区间为 [cumulative[i], cumulative[i+1])，
 *   s 恰落在边界上时属于后一段（拐点处朝向取后段方向，尖角允许瞬变）。
 * - 零长段区间为空，永远不会被定位到：不占时、不定向。
 * - s >= total 时钳制在终点，方向取最后一个非零段（最后保持终点）。
 * - 全路径零长（或单点）：位置恒为起点，direction=null（保持原朝向）。
 */
export function locateAtArcLength(index: PathIndex, s: number): PathLocation {
  const { points, segLengths, cumulative, total } = index;
  const n = segLengths.length;
  if (n === 0 || total <= 0) {
    return {
      segmentIndex: -1,
      u: 0,
      position: { ...points[0] },
      direction: null,
      visits: 0,
    };
  }
  const target = Math.min(Math.max(s, 0), total);

  if (target >= total) {
    // 终点保持：回退到最后一个非零段（零长段不定向）
    let seg = n - 1;
    let visits = 0;
    while (seg > 0 && segLengths[seg] <= 0) {
      seg--;
      visits++;
    }
    const a = points[seg];
    const b = points[seg + 1];
    return {
      segmentIndex: seg,
      u: 1,
      position: { ...b },
      direction: unitDirection(a, b),
      visits,
    };
  }

  // 二分：找第一个满足 cumulative[i+1] > target 的段 i。
  // 零长段 cumulative[i+1] === cumulative[i] <= target，天然被跳过。
  let lo = 0;
  let hi = n - 1;
  let visits = 0;
  while (lo < hi) {
    visits++;
    const mid = (lo + hi) >> 1;
    if (cumulative[mid + 1] > target) hi = mid;
    else lo = mid + 1;
  }
  const seg = lo;
  const segLen = segLengths[seg];
  const u = segLen > 0 ? (target - cumulative[seg]) / segLen : 0;
  const a = points[seg];
  const b = points[seg + 1];
  return {
    segmentIndex: seg,
    u,
    position: { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u },
    direction: unitDirection(a, b),
    visits,
  };
}

function unitDirection(a: Vec2, b: Vec2): Vec2 | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len <= 0) return null;
  return { x: dx / len, y: dy / len };
}

/** 索引来源：缓存命中 / 首次构建 / 旧索引迟到后重建 */
export type PathIndexSource = 'cache-hit' | 'built' | 'stale-rebuilt';

export interface ResolvedPathIndex {
  index: PathIndex;
  source: PathIndexSource;
}

/**
 * 解析可用索引：version 匹配才用缓存；
 * 旧索引迟到（version 落后）一律重建并标记 stale-rebuilt。
 */
export function resolvePathIndex(
  clip: PathMotionClip,
  cache?: Map<string, PathIndex>,
): ResolvedPathIndex {
  const cached = cache?.get(clip.id);
  if (cached && cached.version === clip.version) {
    return { index: cached, source: 'cache-hit' };
  }
  const source: PathIndexSource = cached ? 'stale-rebuilt' : 'built';
  const index = buildPathIndex(clip.points, clip.version);
  cache?.set(clip.id, index);
  return { index, source };
}

/** 路径采样反查信息：画布位置可反查所用路径版、段与运动时间 */
export interface PathMotionTrace {
  objectId: string;
  clipId: string;
  /** 采样实际使用的路径几何版本 */
  pathVersion: number;
  /** 定位到的段（-1 = 全零长路径） */
  segmentIndex: number;
  /** 段内参数 */
  u: number;
  /** 片段内运动时间（钳制到 [0, endTime-startTime]） */
  motionTime: number;
  /** 已走弧长（父局部几何长度，不计父缩放） */
  arcLength: number;
  /** 总弧长 */
  totalLength: number;
  /** 二分定位的比较次数（后段定位处理范围的度量） */
  locateVisits: number;
  /** 本次采样使用的索引来源 */
  indexSource: PathIndexSource;
}

export interface PathSample {
  tx: number;
  ty: number;
  /** follow 且当前段可定向时为接管的角度；否则 null（旋转不接管，保持原朝向来源） */
  rotation: number | null;
  trace: Omit<PathMotionTrace, 'objectId' | 'clipId' | 'indexSource'>;
}

/**
 * 采样路径运动：时间 → 已走弧长 → 段与局部位置。
 * 调用条件：time >= clip.startTime。匀速速度 = 总弧长 / (endTime - startTime)，
 * 几何长度一律按父局部坐标，不计父级缩放；t >= endTime 后钳制保持终点。
 */
export function samplePathMotion(
  clip: PathMotionClip,
  index: PathIndex,
  time: number,
): PathSample {
  const clipDuration = Math.max(clip.endTime - clip.startTime, 0);
  const total = index.total;
  const speed = clipDuration > 0 ? total / clipDuration : 0;
  const rawMotionTime = time - clip.startTime;
  const motionTime = Math.min(Math.max(rawMotionTime, 0), clipDuration);
  // 弧长钳制到 [0, total]：endTime 之后保持终点
  const s = Math.min(Math.max(rawMotionTime, 0) * speed, total);
  const loc = locateAtArcLength(index, s);

  let rotation: number | null = null;
  if (clip.orientation === 'follow' && loc.direction) {
    // 对象局部 +x 轴对齐路径方向（屏幕坐标系，y 向下，正值顺时针）
    rotation = Math.atan2(loc.direction.y, loc.direction.x);
  }
  return {
    tx: loc.position.x,
    ty: loc.position.y,
    rotation,
    trace: {
      pathVersion: index.version,
      segmentIndex: loc.segmentIndex,
      u: loc.u,
      motionTime,
      arcLength: s,
      totalLength: total,
      locateVisits: loc.visits,
    },
  };
}
