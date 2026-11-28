import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { WorkbenchStore } from './store';
import type { PathMotionClip, SceneDocument, SceneObject } from './types';

function bareObj(id: string, parentId: string | null, order: number): SceneObject {
  return {
    id,
    name: id,
    parentId,
    order,
    local: { tx: 0, ty: 0, rotation: 0, scaleX: 1, scaleY: 1 },
    keyframes: [],
    shape: { kind: 'rect', w: 10, h: 10, fill: '#000' },
  };
}

function clip34(overrides: Partial<PathMotionClip> = {}): PathMotionClip {
  return {
    id: 'path-child',
    points: [
      { x: 0, y: 0 },
      { x: 3, y: 0 },
      { x: 3, y: 4 },
    ],
    startTime: 0,
    endTime: 7,
    orientation: 'follow',
    version: 1,
    ...overrides,
  };
}

/**
 * 父（scaleX=2，位于 (100,50)，以关键帧固定）+ 子（挂 3-4 直角折线路径）。
 * 路径点定义在父局部系，几何长度不计父缩放；父运动最后作用于世界位置。
 * 注意：采样规则是“无关键帧属性一律取默认值”，父的 tx/scaleX 必须打进关键帧
 * 才能在播放/拖动时间轴时保持——这也正是“父运动”的表达方式。
 */
function docWithPath(clipOverrides: Partial<PathMotionClip> = {}): SceneDocument {
  const parent = bareObj('parent', null, 0);
  parent.local = { tx: 100, ty: 50, rotation: 0, scaleX: 2, scaleY: 1 };
  parent.keyframes = [{ time: 0, values: { tx: 100, ty: 50, scaleX: 2 } }];
  const child = bareObj('child', 'parent', 1);
  child.pathMotion = clip34(clipOverrides);
  return {
    docId: 'path-doc',
    name: '路径测试',
    objects: { parent, child },
    rootOrder: ['parent'],
    duration: 10,
    version: 1,
  };
}

describe('父缩放与父运动：几何长度不计父缩放，父运动最后作用于世界位置', () => {
  it('父 scaleX=2 时仍第 3 秒到拐点；世界位置经父矩阵放大', () => {
    const store = new WorkbenchStore(docWithPath());
    // t=1.5：若弧长误计父缩放，此时已走 3 个世界单位；正确行为是按父局部几何，s=1.5
    store.seek(1.5);
    expect(store.getState().displayDoc.objects['child'].local.tx).toBeCloseTo(1.5, 9);
    // t=3：到拐点（局部 (3,0)），与父缩放无关
    store.seek(3);
    const local = store.getState().displayDoc.objects['child'].local;
    expect(local.tx).toBeCloseTo(3, 9);
    expect(local.ty).toBeCloseTo(0, 9);
    // 世界位置 = 父世界矩阵(scaleX=2, 平移(100,50)) × 局部(3,0) = (106, 50)
    const world = store.getViews()['child'].worldPosition;
    expect(world.x).toBeCloseTo(106, 9);
    expect(world.y).toBeCloseTo(50, 9);
  });

  it('父对象关键帧移动：子世界位置随父平移，局部路径采样不变（父运动最后作用）', () => {
    const store = new WorkbenchStore(docWithPath());
    store.seek(3);
    const before = store.getViews()['child'].worldPosition;
    expect(before.x).toBeCloseTo(106, 9);

    // 给父追加 t=10 的 tx=250 关键帧：父获得向右的平移动画
    store.setLocalProp('parent', 'tx', 250, true);
    store.addKeyframe('parent', 10);
    store.seek(3);
    const after = store.getViews()['child'].worldPosition;
    // t=3 时父 tx 插值 = 100 + 150*0.3 = 145 → 子世界 x = 145 + 2*3 = 151
    expect(after.x).toBeCloseTo(151, 9);
    expect(after.x - before.x).toBeCloseTo(45, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
    // 局部路径采样不受父运动影响
    expect(store.getState().displayDoc.objects['child'].local.tx).toBeCloseTo(3, 9);
  });
});

describe('首段改长：索引增量更新后文距离，后续定位用新长度', () => {
  it('首段 3→6 后第二段同步变为 5（总长 11），t=3 仍在首段；更新范围记录为 [0, 末段]', () => {
    const store = new WorkbenchStore(docWithPath());
    store.seek(0); // 建立缓存索引（v1）
    store.setPathPoint('child', 1, { x: 6, y: 0 }, true);

    const clip = store.getDoc().objects['child'].pathMotion!;
    expect(clip.version).toBe(2);
    // 前段编辑处理范围：段 [0, 1] 全部重算（第二段长度 4→5 也被更新）
    const upd = store.getState().lastPathIndexUpdate!;
    expect(upd.fromSeg).toBe(0);
    expect(upd.toSeg).toBe(1);
    expect(upd.pathVersion).toBe(2);
    // 缓存索引同步到新几何：段长 [6, 5]，总长 11
    const index = store.getPathIndex('child')!;
    expect(index.segLengths[0]).toBeCloseTo(6, 9);
    expect(index.segLengths[1]).toBeCloseTo(5, 9);
    expect(index.total).toBeCloseTo(11, 9);

    // 新速度 11/7：t=3 时 s=33/7≈4.71 < 6，仍在首段
    store.seek(3);
    const local = store.getState().displayDoc.objects['child'].local;
    expect(local.tx).toBeCloseTo(33 / 7, 9);
    expect(local.ty).toBeCloseTo(0, 9);
    expect(store.getState().pathTraces['child'].segmentIndex).toBe(0);
    // t=7 到终点 (3,4)
    store.seek(7);
    const end = store.getState().displayDoc.objects['child'].local;
    expect(end.tx).toBeCloseTo(3, 9);
    expect(end.ty).toBeCloseTo(4, 9);
  });
});

describe('暂停后拖到时间轴末端：保持终点', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('播放→暂停→seek 到 duration（> endTime），位置钳制在终点', () => {
    const store = new WorkbenchStore(docWithPath());
    store.play();
    vi.advanceTimersByTime(500);
    store.pause();
    // 拖到时间轴末端（10s > 片段结束 7s）
    store.seek(10);
    const local = store.getState().displayDoc.objects['child'].local;
    expect(local.tx).toBeCloseTo(3, 9);
    expect(local.ty).toBeCloseTo(4, 9);
    const trace = store.getState().pathTraces['child'];
    expect(trace.motionTime).toBe(7);
    expect(trace.arcLength).toBe(7);
    expect(trace.u).toBe(1);
  });
});

describe('重复点与删唯一非零段', () => {
  it('删除唯一非零段后全路径零长：留新起点与原朝向', () => {
    // 段 0 (0,0)→(3,0) 是唯一非零段；段 1 是重复点零长段
    const store = new WorkbenchStore(
      docWithPath({
        points: [
          { x: 0, y: 0 },
          { x: 3, y: 0 },
          { x: 3, y: 0 },
        ],
      }),
    );
    // 删除前：总长 3、7 秒走完（速度 3/7），t=1 时 s=3/7
    store.seek(1);
    expect(store.getState().displayDoc.objects['child'].local.tx).toBeCloseTo(3 / 7, 9);

    // 删除点 0：段 (0,0)→(3,0) 消失，只剩零长段 (3,0)→(3,0)
    store.removePathPoint('child', 0);
    const clip = store.getDoc().objects['child'].pathMotion!;
    expect(clip.points).toHaveLength(2);
    expect(store.getPathIndex('child')!.total).toBe(0);

    store.seek(1);
    const local = store.getState().displayDoc.objects['child'].local;
    // 留起点（删除后的新起点 (3,0)）
    expect(local.tx).toBeCloseTo(3, 9);
    expect(local.ty).toBeCloseTo(0, 9);
    // 原朝向：rotation 不被路径接管，保持默认值 0
    expect(local.rotation).toBe(0);
    expect(store.getState().pathTraces['child'].segmentIndex).toBe(-1);
  });
});

describe('旧索引迟到核对（撤销后缓存过期）', () => {
  it('undo 使文档回退到旧路径版，采样时拒绝过期索引并按当前几何重建', () => {
    const store = new WorkbenchStore(docWithPath());
    store.seek(1); // 缓存 v1 索引
    // 编辑路径：首段改长 → v2，缓存同步到 v2
    store.setPathPoint('child', 1, { x: 6, y: 0 }, true);
    expect(store.getPathIndex('child')!.version).toBe(2);
    // 撤销：文档回退到 v1，但缓存里还是 v2（旧索引迟到场景）
    store.undo();
    expect(store.getDoc().objects['child'].pathMotion!.version).toBe(1);

    store.seek(3);
    const trace = store.getState().pathTraces['child'];
    // 旧索引被拒绝并重建；位置按恢复后的 v1 几何（t=3 恰在拐点）
    expect(trace.indexSource).toBe('stale-rebuilt');
    expect(trace.pathVersion).toBe(1);
    const local = store.getState().displayDoc.objects['child'].local;
    expect(local.tx).toBeCloseTo(3, 9);
    expect(local.ty).toBeCloseTo(0, 9);
    // 缓存已修复为 v1
    expect(store.getPathIndex('child')!.version).toBe(1);
  });
});

describe('画布位置反查：路径版、段与运动时间', () => {
  it('seek 后 trace 记录所用路径版/段/运动时间/索引来源与定位比较次数', () => {
    const store = new WorkbenchStore(docWithPath());
    store.seek(5);
    const trace = store.getState().pathTraces['child'];
    expect(trace).toBeDefined();
    expect(trace.pathVersion).toBe(1);
    expect(trace.segmentIndex).toBe(1); // s=5 → 后段
    expect(trace.motionTime).toBe(5);
    expect(trace.arcLength).toBe(5);
    expect(trace.totalLength).toBe(7);
    expect(trace.indexSource).toBe('built');
    expect(trace.locateVisits).toBeLessThanOrEqual(1); // 两段路径一次比较
    // 编辑态（回到源文档）后 trace 清空，不再误报
    store.setLocalProp('parent', 'tx', 101, true);
    expect(store.getState().pathTraces['child']).toBeUndefined();
  });
});

describe('路径编辑操作：增删段、拖拐点、时刻校验', () => {
  it('插入/追加/删除拐点：点数与版本号同步，索引更新范围正确', () => {
    const store = new WorkbenchStore(docWithPath());
    const v0 = store.getDoc().objects['child'].pathMotion!.version;

    store.insertPathPoint('child', 0); // 在点 0 后插入中点 (1.5,0)
    let clip = store.getDoc().objects['child'].pathMotion!;
    expect(clip.points).toHaveLength(4);
    expect(clip.points[1]).toEqual({ x: 1.5, y: 0 });
    expect(clip.version).toBe(v0 + 1);
    expect(store.getState().lastPathIndexUpdate!.fromSeg).toBe(0);

    store.appendPathPoint('child'); // 末尾加点
    clip = store.getDoc().objects['child'].pathMotion!;
    expect(clip.points).toHaveLength(5);
    expect(clip.version).toBe(v0 + 2);
    // 追加只影响新段：fromSeg = 新段索引
    expect(store.getState().lastPathIndexUpdate!.fromSeg).toBe(3);

    store.removePathPoint('child', 1); // 删掉插入的中点
    clip = store.getDoc().objects['child'].pathMotion!;
    expect(clip.points).toHaveLength(4);
    expect(clip.version).toBe(v0 + 3);
    // 索引与全量重建一致
    expect(store.getPathIndex('child')!.total).toBeCloseTo(
      3 + 4 + 60, // 3-4 折线 + 末尾 +60 的段
      9,
    );
  });

  it('拖拐点一次手势一条历史，撤销回原点', () => {
    const store = new WorkbenchStore(docWithPath());
    store.beginDrag('拖动路径拐点 #1');
    for (let i = 1; i <= 5; i++) {
      store.dragPathPoint('child', 1, { x: 3 + i, y: 0 });
    }
    store.endDrag();
    let clip = store.getDoc().objects['child'].pathMotion!;
    expect(clip.points[1]).toEqual({ x: 8, y: 0 });
    expect(store.getPathIndex('child')!.segLengths[0]).toBeCloseTo(8, 9);

    store.undo();
    clip = store.getDoc().objects['child'].pathMotion!;
    expect(clip.points[1]).toEqual({ x: 3, y: 0 });
  });

  it('结束时刻必须大于起始时刻，否则拒绝并保持原值', () => {
    const store = new WorkbenchStore(docWithPath());
    store.setPathClipTimes('child', 5, 5);
    expect(store.getState().lastError).toContain('拒绝');
    let clip = store.getDoc().objects['child'].pathMotion!;
    expect(clip.startTime).toBe(0);
    expect(clip.endTime).toBe(7);

    store.dismissError();
    store.setPathClipTimes('child', 1, 6);
    clip = store.getDoc().objects['child'].pathMotion!;
    expect(clip.startTime).toBe(1);
    expect(clip.endTime).toBe(6);
    // 速度 = 7/5 = 1.4：t=6 走完全程
    store.seek(6);
    const local = store.getState().displayDoc.objects['child'].local;
    expect(local.tx).toBeCloseTo(3, 9);
    expect(local.ty).toBeCloseTo(4, 9);
  });

  it('启用/移除路径运动；复制对象不带走路径', () => {
    const store = new WorkbenchStore();
    store.addPathMotion('pelvis');
    const clip = store.getDoc().objects['pelvis'].pathMotion!;
    expect(clip.points.length).toBeGreaterThanOrEqual(2);
    expect(clip.orientation).toBe('follow');
    expect(store.getPathIndex('pelvis')).toBeDefined();

    store.duplicateObject('pelvis');
    const copy = Object.values(store.getDoc().objects).find(
      (o) => o.name === '髋部（角色根） 副本',
    )!;
    expect(copy.pathMotion).toBeNull();

    store.removePathMotion('pelvis');
    expect(store.getDoc().objects['pelvis'].pathMotion).toBeNull();
    expect(store.getPathIndex('pelvis')).toBeUndefined();
  });
});
