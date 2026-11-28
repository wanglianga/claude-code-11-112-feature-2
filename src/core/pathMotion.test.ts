import { describe, expect, it } from 'vitest';
import {
  buildPathIndex,
  locateAtArcLength,
  resolvePathIndex,
  samplePathMotion,
  updatePathIndexFromSegment,
  type PathIndex,
} from './pathMotion';
import { sampleDocument, sampleObject, upsertKeyframe } from './animation';
import type { PathMotionClip, SceneObject } from './types';
import type { Vec2 } from './math2d';

/** 长 3 和 4 的直角折线，7 秒走完（速度 1 单位/秒） */
function clip34(orientation: 'keep' | 'follow' = 'follow'): PathMotionClip {
  return {
    id: 'clip-34',
    points: [
      { x: 0, y: 0 },
      { x: 3, y: 0 },
      { x: 3, y: 4 },
    ],
    startTime: 0,
    endTime: 7,
    orientation,
    version: 1,
  };
}

function objWithClip(clip: PathMotionClip): SceneObject {
  return {
    id: 'walker',
    name: '走路者',
    parentId: null,
    order: 0,
    local: { tx: 0, ty: 0, rotation: 0, scaleX: 1, scaleY: 1 },
    keyframes: [],
    shape: { kind: 'rect', w: 10, h: 10, fill: '#000' },
    pathMotion: clip,
  };
}

describe('3-4 直角折线 7 秒匀速（题目基准用例）', () => {
  const clip = clip34();
  const index = buildPathIndex(clip.points, clip.version);

  it('总弧长 7，第 3 秒到拐点，第 7 秒到终点', () => {
    expect(index.total).toBe(7);
    expect(index.segLengths).toEqual([3, 4]);
    expect(index.cumulative).toEqual([0, 3, 7]);

    expect(samplePathMotion(clip, index, 0).tx).toBe(0);
    const at3 = samplePathMotion(clip, index, 3);
    expect(at3.tx).toBeCloseTo(3, 9);
    expect(at3.ty).toBeCloseTo(0, 9);
    const at7 = samplePathMotion(clip, index, 7);
    expect(at7.tx).toBeCloseTo(3, 9);
    expect(at7.ty).toBeCloseTo(4, 9);
  });

  it('全程匀速：相同时间间隔走相同弧长，拐弯处不忽快忽慢', () => {
    // 每 0.5 秒走 0.5 单位，无论在第几段
    const a = samplePathMotion(clip, index, 2.5);
    expect(a.tx).toBeCloseTo(2.5, 9);
    expect(a.ty).toBeCloseTo(0, 9);
    const b = samplePathMotion(clip, index, 3.5);
    expect(b.tx).toBeCloseTo(3, 9);
    expect(b.ty).toBeCloseTo(0.5, 9);
    const c = samplePathMotion(clip, index, 5);
    expect(c.tx).toBeCloseTo(3, 9);
    expect(c.ty).toBeCloseTo(2, 9);
  });

  it('段边界归后段：s=3 落在段 #1，朝向取后段方向（尖角瞬变）', () => {
    const loc = locateAtArcLength(index, 3);
    expect(loc.segmentIndex).toBe(1);
    expect(loc.u).toBeCloseTo(0, 9);
    // 后段方向 (0,+1)：屏幕坐标下 rotation = π/2
    const at3 = samplePathMotion(clip, index, 3);
    expect(at3.trace.segmentIndex).toBe(1);
    expect(at3.rotation).toBeCloseTo(Math.PI / 2, 9);
    // 边界前一点点仍属段 #0，朝向 +x
    const before = samplePathMotion(clip, index, 2.999);
    expect(before.trace.segmentIndex).toBe(0);
    expect(before.rotation).toBeCloseTo(0, 9);
  });

  it('最后保持终点：t >= endTime 位置钳制在终点，方向保持最后非零段', () => {
    for (const t of [7, 7.5, 10, 999]) {
      const s = samplePathMotion(clip, index, t);
      expect(s.tx).toBeCloseTo(3, 9);
      expect(s.ty).toBeCloseTo(4, 9);
      expect(s.rotation).toBeCloseTo(Math.PI / 2, 9);
      expect(s.trace.arcLength).toBe(7);
      expect(s.trace.motionTime).toBe(7);
    }
  });

  it('keep 姿态模式：旋转不被路径接管（保持原朝向来源）', () => {
    const keep = clip34('keep');
    const idx = buildPathIndex(keep.points, keep.version);
    expect(samplePathMotion(keep, idx, 1).rotation).toBeNull();
    expect(samplePathMotion(keep, idx, 3).rotation).toBeNull();
    expect(samplePathMotion(keep, idx, 6).rotation).toBeNull();
  });
});

describe('零长段与全零长路径', () => {
  it('重复点的零长段不占时、不定向：总长与定位结果与无重复点一致', () => {
    const clip: PathMotionClip = {
      ...clip34(),
      points: [
        { x: 0, y: 0 },
        { x: 0, y: 0 }, // 重复点 → 零长段 0
        { x: 3, y: 0 },
        { x: 3, y: 0 }, // 重复点 → 零长段 2
        { x: 3, y: 4 },
      ],
    };
    const index = buildPathIndex(clip.points, clip.version);
    expect(index.segLengths).toEqual([0, 3, 0, 4]);
    expect(index.total).toBe(7);

    // 第 3 秒仍到拐点：零长段没有分到任何时间
    const at3 = samplePathMotion(clip, index, 3);
    expect(at3.tx).toBeCloseTo(3, 9);
    expect(at3.ty).toBeCloseTo(0, 9);

    // 任何时刻都不会定位到零长段（段 0、段 2）
    for (let t = 0; t <= 7; t += 0.1) {
      const seg = samplePathMotion(clip, index, t).trace.segmentIndex;
      expect([1, 3]).toContain(seg);
    }
    // 起点处定位到第一个非零段
    expect(locateAtArcLength(index, 0).segmentIndex).toBe(1);
  });

  it('全路径零长：留起点与原朝向（rotation 不接管）', () => {
    const clip: PathMotionClip = {
      ...clip34(),
      points: [
        { x: 2, y: 2 },
        { x: 2, y: 2 },
        { x: 2, y: 2 },
      ],
    };
    const index = buildPathIndex(clip.points, clip.version);
    expect(index.total).toBe(0);
    for (const t of [0, 3, 7, 99]) {
      const s = samplePathMotion(clip, index, t);
      expect(s.tx).toBe(2);
      expect(s.ty).toBe(2);
      expect(s.rotation).toBeNull();
      expect(s.trace.segmentIndex).toBe(-1);
    }
  });

  it('单点路径同样留起点', () => {
    const clip: PathMotionClip = { ...clip34(), points: [{ x: 5, y: 6 }] };
    const index = buildPathIndex(clip.points, clip.version);
    const s = samplePathMotion(clip, index, 4);
    expect(s.tx).toBe(5);
    expect(s.ty).toBe(6);
    expect(s.rotation).toBeNull();
  });
});

describe('定位结构：段长+累计弧长索引（二分定位，编辑后增量更新后文距离）', () => {
  const pts: Vec2[] = [
    { x: 0, y: 0 },
    { x: 3, y: 0 },
    { x: 3, y: 4 },
    { x: 10, y: 4 },
    { x: 10, y: 9 },
  ];

  it('后段定位用二分：比较次数远小于段数，无需重查前段', () => {
    const many: Vec2[] = Array.from({ length: 9 }, (_, i) => ({ x: i * 10, y: 0 }));
    const index = buildPathIndex(many, 1);
    // 定位到最后一段（第 7 段，共 8 段）
    const loc = locateAtArcLength(index, 75);
    expect(loc.segmentIndex).toBe(7);
    // 二分 log2(8)=3 次比较；从头累计需扫描 8 段
    expect(loc.visits).toBeLessThanOrEqual(3);
    expect(loc.visits).toBeLessThan(8);
  });

  it('改首段长度：从段 0 起重算后文距离，结果与全量重建逐位相等', () => {
    const prev = buildPathIndex(pts, 1);
    const edited = [{ x: 0, y: 0 }, { x: 6, y: 0 }, ...pts.slice(2)];
    const { index, range } = updatePathIndexFromSegment(prev, edited, 0, 2);
    const full = buildPathIndex(edited, 2);
    expect(index.segLengths).toEqual(full.segLengths);
    expect(index.cumulative).toEqual(full.cumulative);
    expect(index.total).toBe(full.total);
    expect(range).toEqual({ fromSeg: 0, toSeg: 3 });
  });

  it('改中间拐点：只重算受影响段起的后文距离，前缀保留且精度不变', () => {
    const prev = buildPathIndex(pts, 1);
    const edited = [...pts.slice(0, 2), { x: 5, y: 6 }, ...pts.slice(3)];
    // 改点 2 → 影响段 1 与段 2 → fromSeg = 1
    const { index, range } = updatePathIndexFromSegment(prev, edited, 1, 2);
    const full = buildPathIndex(edited, 2);
    expect(index.segLengths).toEqual(full.segLengths);
    expect(index.cumulative).toEqual(full.cumulative);
    expect(index.total).toBe(full.total);
    expect(range).toEqual({ fromSeg: 1, toSeg: 3 });
    // 前缀（段 0）确实未被重算：与旧索引同引用值
    expect(index.segLengths[0]).toBe(prev.segLengths[0]);
  });

  it('插入与删除拐点：增量更新仍与全量重建逐位相等', () => {
    const prev = buildPathIndex(pts, 1);
    // 在点 1 后插入中点
    const inserted = [...pts.slice(0, 2), { x: 3, y: 2 }, ...pts.slice(2)];
    const ins = updatePathIndexFromSegment(prev, inserted, 1, 2);
    expect(ins.index.segLengths).toEqual(buildPathIndex(inserted, 2).segLengths);
    expect(ins.index.cumulative).toEqual(buildPathIndex(inserted, 2).cumulative);
    // 删除点 2
    const removed = [...inserted.slice(0, 2), ...inserted.slice(3)];
    const del = updatePathIndexFromSegment(ins.index, removed, 1, 3);
    expect(del.index.segLengths).toEqual(buildPathIndex(removed, 3).segLengths);
    expect(del.index.cumulative).toEqual(buildPathIndex(removed, 3).cumulative);
    expect(del.index.total).toBe(buildPathIndex(removed, 3).total);
  });

  it('旧索引迟到核对：version 不匹配一律重建，绝不使用过期几何', () => {
    const clip = clip34();
    const cache = new Map<string, PathIndex>();
    // 首次构建
    const first = resolvePathIndex(clip, cache);
    expect(first.source).toBe('built');
    // 命中缓存
    const hit = resolvePathIndex(clip, cache);
    expect(hit.source).toBe('cache-hit');
    // 路径编辑后 version+1：缓存里的旧索引迟到，必须重建
    const edited: PathMotionClip = {
      ...clip,
      version: 2,
      points: [clip.points[0], { x: 9, y: 0 }, clip.points[2]],
    };
    const stale = resolvePathIndex(edited, cache);
    expect(stale.source).toBe('stale-rebuilt');
    expect(stale.index.total).toBeCloseTo(9 + Math.hypot(9 - 3, 0 - 4), 9);
    expect(stale.index.version).toBe(2);
    // 缓存已更新为新版本
    expect(resolvePathIndex(edited, cache).source).toBe('cache-hit');
  });
});

describe('写入来源互斥：路径与关键帧不争写', () => {
  it('片段内平移由路径接管，普通平移帧仅起始时刻前生效', () => {
    const clip: PathMotionClip = { ...clip34(), startTime: 2, endTime: 9 };
    let obj = objWithClip(clip);
    obj = upsertKeyframe(obj, 0, { tx: 100, ty: 50 });
    // t=1 < startTime：普通平移帧生效
    const before = sampleObject(obj, 1);
    expect(before.tx).toBe(100);
    expect(before.ty).toBe(50);
    // t=5 >= startTime：路径接管（关键帧 tx=100 被忽略）；s=(5-2)*1=3 → 拐点
    const during = sampleObject(obj, 5);
    expect(during.tx).toBeCloseTo(3, 9);
    expect(during.ty).toBeCloseTo(0, 9);
  });

  it('旋转按姿态模式接管：follow 写方向角，keep 留给关键帧', () => {
    const follow = objWithClip(clip34('follow'));
    const followRot = sampleObject(follow, 5).rotation;
    expect(followRot).toBeCloseTo(Math.PI / 2, 9);

    let keep = objWithClip(clip34('keep'));
    keep = upsertKeyframe(keep, 0, { rotation: 0.7 });
    // keep 模式：rotation 仍由关键帧决定，路径不写
    expect(sampleObject(keep, 5).rotation).toBeCloseTo(0.7, 9);
  });

  it('缩放永不被路径接管', () => {
    let obj = objWithClip(clip34());
    obj = upsertKeyframe(obj, 0, { scaleX: 2, scaleY: 0.5 });
    const s = sampleObject(obj, 4);
    expect(s.scaleX).toBe(2);
    expect(s.scaleY).toBe(0.5);
  });

  it('sampleDocument 经 sink 产出反查 trace：路径版、段、运动时间齐全', () => {
    const obj = objWithClip(clip34());
    const doc = {
      docId: 'd',
      name: 'd',
      objects: { walker: obj },
      rootOrder: ['walker'],
      duration: 10,
      version: 1,
    };
    const traces: unknown[] = [];
    const cache = new Map<string, PathIndex>();
    const sampled = sampleDocument(doc, 3, { cache, sink: (t) => traces.push(t) });
    expect(sampled.objects['walker'].local.tx).toBeCloseTo(3, 9);
    expect(traces).toHaveLength(1);
    const trace = traces[0] as Record<string, unknown>;
    expect(trace.objectId).toBe('walker');
    expect(trace.pathVersion).toBe(1);
    expect(trace.segmentIndex).toBe(1); // 段边界归后段
    expect(trace.motionTime).toBe(3);
    expect(trace.arcLength).toBe(3);
    expect(trace.totalLength).toBe(7);
    expect(trace.indexSource).toBe('built');
    // 第二次采样命中缓存
    sampleDocument(doc, 4, { cache, sink: (t) => traces.push(t) });
    expect((traces[1] as Record<string, unknown>).indexSource).toBe('cache-hit');
  });

  it('无 pathCtx 时路径依然生效（向后兼容的纯函数调用）', () => {
    const obj = objWithClip(clip34());
    const s = sampleObject(obj, 3);
    expect(s.tx).toBeCloseTo(3, 9);
    expect(s.rotation).toBeCloseTo(Math.PI / 2, 9);
  });
});
