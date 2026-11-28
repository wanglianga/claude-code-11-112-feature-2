import { invert, transformPoint, type Mat3, type Vec2 } from './math2d';
import type { HitResult, ObjectView, SceneDocument, ShapeDef } from './types';

/**
 * Canvas 渲染器：所有图形均为内置矢量定义，按对象世界矩阵绘制，
 * 绘制顺序遵循 order（先画的在下层）。
 */

const IDENTITY_MAT: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/**
 * 路径拐点命中的世界坐标换算：路径点定义在父对象局部坐标系，
 * 世界坐标 = 父世界矩阵 × 路径点（父运动最后作用于世界位置）；
 * 根对象的父局部系即画布世界系。
 */
export function pathParentWorld(
  doc: SceneDocument,
  views: Record<string, ObjectView>,
  objectId: string,
): Mat3 {
  const obj = doc.objects[objectId];
  if (!obj || obj.parentId === null) return IDENTITY_MAT;
  return views[obj.parentId]?.world ?? IDENTITY_MAT;
}

/** 选中对象路径折线的世界坐标点列（无路径时返回 null） */
export function pathWorldPoints(
  doc: SceneDocument,
  views: Record<string, ObjectView>,
  objectId: string,
): Vec2[] | null {
  const clip = doc.objects[objectId]?.pathMotion;
  if (!clip || clip.points.length === 0) return null;
  const parentWorld = pathParentWorld(doc, views, objectId);
  return clip.points.map((p) => transformPoint(parentWorld, p));
}

/** 路径拐点命中（世界坐标，固定屏幕半径）；返回命中点索引，未命中为 null */
export function hitPathPoint(
  doc: SceneDocument,
  views: Record<string, ObjectView>,
  objectId: string,
  point: Vec2,
): number | null {
  const worldPoints = pathWorldPoints(doc, views, objectId);
  if (!worldPoints) return null;
  for (let i = 0; i < worldPoints.length; i++) {
    if (Math.hypot(point.x - worldPoints[i].x, point.y - worldPoints[i].y) <= 8) {
      return i;
    }
  }
  return null;
}

interface RenderOptions {
  selectedId: string | null;
  hoverId: string | null;
  /** 时间轴播放态下弱化选中框 */
  playing?: boolean;
}

export function renderScene(
  ctx: CanvasRenderingContext2D,
  doc: SceneDocument,
  views: Record<string, ObjectView>,
  width: number,
  height: number,
  options: RenderOptions,
): void {
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  // 按全局 order 排序，保证父子与同级对象的遮挡关系一致
  const ordered = Object.values(views).sort((a, b) => a.order - b.order);
  for (const view of ordered) {
    const obj = doc.objects[view.id];
    if (!obj) continue;
    ctx.save();
    applyMatrix(ctx, view.world);
    drawShape(ctx, obj.shape);
    ctx.restore();
  }

  // 选中高亮与变换手柄
  if (options.selectedId && views[options.selectedId] && !options.playing) {
    drawPathOverlay(ctx, doc, views, options.selectedId);
    drawSelection(ctx, doc, views[options.selectedId]);
  }
  if (
    options.hoverId &&
    options.hoverId !== options.selectedId &&
    views[options.hoverId] &&
    !options.playing
  ) {
    const v = views[options.hoverId];
    const obj = doc.objects[v.id];
    if (obj) {
      ctx.save();
      applyMatrix(ctx, v.world);
      ctx.strokeStyle = 'rgba(255, 138, 42, 0.9)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      shapePath(ctx, obj.shape);
      ctx.stroke();
      ctx.restore();
    }
  }
}

function applyMatrix(ctx: CanvasRenderingContext2D, M: Mat3): void {
  // Canvas 的 setTransform(a,b,c,d,e,f) 与本项目列布局对应：
  // x' = a*x + c*y + e ; y' = b*x + d*y + f
  ctx.setTransform(M[0], M[3], M[1], M[4], M[2], M[5]);
}

function drawShape(ctx: CanvasRenderingContext2D, shape: ShapeDef): void {
  switch (shape.kind) {
    case 'ellipse':
      ctx.beginPath();
      ctx.ellipse(0, 0, shape.rx, shape.ry, 0, 0, Math.PI * 2);
      fillAndStroke(ctx, shape.fill, shape.stroke, shape.lineWidth ?? 0);
      break;
    case 'rect': {
      const r = Math.min(shape.radius ?? 0, shape.w / 2, shape.h / 2);
      ctx.beginPath();
      roundedRectPath(ctx, -shape.w / 2, -shape.h / 2, shape.w, shape.h, r);
      fillAndStroke(ctx, shape.fill, shape.stroke, shape.lineWidth ?? 0);
      break;
    }
    case 'capsule': {
      // pivot=top 时图形从原点向 +y 生长（四肢关节用）；center 时以原点为中心
      const top = shape.pivot === 'top' ? 0 : -shape.h / 2;
      const r = shape.w / 2;
      ctx.beginPath();
      roundedRectPath(ctx, -shape.w / 2, top, shape.w, shape.h, r);
      fillAndStroke(ctx, shape.fill, shape.stroke, shape.lineWidth ?? 2);
      break;
    }
    case 'polygon':
      ctx.beginPath();
      shape.points.forEach((p, i) => {
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.closePath();
      fillAndStroke(ctx, shape.fill, shape.stroke, shape.lineWidth ?? 0);
      break;
    case 'group': {
      for (const child of shape.children) {
        ctx.save();
        if ('shape' in child) {
          if (child.offset) ctx.translate(child.offset.x, child.offset.y);
          drawShape(ctx, child.shape);
        } else {
          if (child.offset) ctx.translate(child.offset.x, child.offset.y);
          ctx.beginPath();
          child.path.forEach((p, i) => {
            if (i === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          });
          if (child.closed) ctx.closePath();
          fillAndStroke(
            ctx,
            child.fill ?? 'transparent',
            child.stroke,
            child.lineWidth ?? 0,
          );
        }
        ctx.restore();
      }
      break;
    }
  }
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

function fillAndStroke(
  ctx: CanvasRenderingContext2D,
  fill: string,
  stroke?: string,
  lineWidth = 0,
): void {
  if (fill && fill !== 'transparent') {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke && lineWidth > 0) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }
}

function shapePath(ctx: CanvasRenderingContext2D, shape: ShapeDef): void {
  switch (shape.kind) {
    case 'ellipse':
      ctx.beginPath();
      ctx.ellipse(0, 0, shape.rx, shape.ry, 0, 0, Math.PI * 2);
      break;
    case 'rect':
      ctx.beginPath();
      roundedRectPath(ctx, -shape.w / 2, -shape.h / 2, shape.w, shape.h, shape.radius ?? 0);
      break;
    case 'capsule': {
      const top = shape.pivot === 'top' ? 0 : -shape.h / 2;
      ctx.beginPath();
      roundedRectPath(ctx, -shape.w / 2, top, shape.w, shape.h, shape.w / 2);
      break;
    }
    case 'polygon':
      ctx.beginPath();
      shape.points.forEach((p, i) => {
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.closePath();
      break;
    case 'group': {
      // 组合体命中测试用各子图形分别判断（见 pointInShape）
      ctx.beginPath();
      for (const child of shape.children) {
        if ('shape' in child) {
          const off = child.offset ?? { x: 0, y: 0 };
          ctx.save();
          ctx.translate(off.x, off.y);
          shapePath(ctx, child.shape);
          ctx.restore();
        }
      }
      break;
    }
  }
}

/**
 * 路径运动叠加层：折线（虚线）+ 拐点手柄（起点绿、终点红、中间蓝）。
 * 路径点定义在父局部系，经父世界矩阵换算到画布；零长段画为普通线段（长度 0 不可见），
 * 其端点仍可作为拐点拖出。
 */
function drawPathOverlay(
  ctx: CanvasRenderingContext2D,
  doc: SceneDocument,
  views: Record<string, ObjectView>,
  objectId: string,
): void {
  const clip = doc.objects[objectId]?.pathMotion;
  if (!clip) return;
  const worldPoints = pathWorldPoints(doc, views, objectId);
  if (!worldPoints || worldPoints.length === 0) return;

  ctx.save();
  // 折线
  ctx.strokeStyle = '#0d9e8a';
  ctx.lineWidth = 2;
  ctx.setLineDash([7, 5]);
  ctx.beginPath();
  worldPoints.forEach((p, i) => {
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  });
  ctx.stroke();
  ctx.setLineDash([]);

  // 段方向小箭头（仅非零段，提示 follow 朝向来源）
  for (let i = 0; i < worldPoints.length - 1; i++) {
    const a = worldPoints[i];
    const b = worldPoints[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 24) continue;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    ctx.beginPath();
    ctx.moveTo(mx + ux * 7, my + uy * 7);
    ctx.lineTo(mx - ux * 4 - uy * 4, my - uy * 4 + ux * 4);
    ctx.lineTo(mx - ux * 4 + uy * 4, my - uy * 4 - ux * 4);
    ctx.closePath();
    ctx.fillStyle = '#0d9e8a';
    ctx.fill();
  }

  // 拐点手柄
  worldPoints.forEach((p, i) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
    ctx.fillStyle =
      i === 0 ? '#2fae5f' : i === worldPoints.length - 1 ? '#d95555' : '#2f7cf6';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  });
  ctx.restore();
}

/** 选中框 + 旋转手柄 + 缩放手柄（世界坐标下绘制，但线宽做屏幕补偿） */
function drawSelection(
  ctx: CanvasRenderingContext2D,
  doc: SceneDocument,
  view: ObjectView,
): void {
  const obj = doc.objects[view.id];
  if (!obj) return;

  ctx.save();
  applyMatrix(ctx, view.world);
  ctx.strokeStyle = '#2f7cf6';
  ctx.lineWidth = 1.5 / Math.max(Math.hypot(view.world[0], view.world[3]), 1e-6);
  ctx.setLineDash([6, 4]);
  shapePath(ctx, obj.shape);
  ctx.stroke();
  ctx.setLineDash([]);

  // 局部原点（变换中心）
  ctx.beginPath();
  ctx.arc(0, 0, 4 / Math.max(Math.hypot(view.world[0], view.world[3]), 1e-6), 0, Math.PI * 2);
  ctx.fillStyle = '#2f7cf6';
  ctx.fill();
  ctx.restore();

  // 旋转手柄：世界坐标下位于对象局部“上方” R(θ)·(0,-1) = (sinθ, -cosθ)，距离 46px
  const origin = view.worldPosition;
  const angle = view.worldRotation;
  const handleDist = 46;
  const hx = origin.x + Math.sin(angle) * handleDist;
  const hy = origin.y - Math.cos(angle) * handleDist;
  ctx.save();
  ctx.strokeStyle = '#2f7cf6';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(origin.x, origin.y);
  ctx.lineTo(hx, hy);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(hx, hy, 6, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/**
 * 命中测试：从最上层（order 最大）向最下层找第一个包含该点的对象。
 * 背景默认不参与拖拽命中（可用图层树显式选中），避免“拖手掌把背景拖走”。
 */
export function hitTest(
  doc: SceneDocument,
  views: Record<string, ObjectView>,
  point: Vec2,
  includeBackground = false,
): HitResult | null {
  const ordered = Object.values(views)
    .filter((v) => includeBackground || !v.isBackground)
    .sort((a, b) => b.order - a.order);

  for (const view of ordered) {
    const obj = doc.objects[view.id];
    if (!obj) continue;
    let localPoint: Vec2;
    try {
      localPoint = transformPoint(invert(view.world), point);
    } catch {
      // 零缩放对象不可逆，无法命中（它在屏幕上也不可见面积）
      continue;
    }
    if (pointInShape(obj.shape, localPoint)) {
      return { id: view.id, localPoint, worldPoint: point };
    }
  }
  return null;
}

function pointInShape(shape: ShapeDef, p: Vec2): boolean {
  switch (shape.kind) {
    case 'ellipse':
      return (p.x * p.x) / (shape.rx * shape.rx) + (p.y * p.y) / (shape.ry * shape.ry) <= 1;
    case 'rect':
      return Math.abs(p.x) <= shape.w / 2 && Math.abs(p.y) <= shape.h / 2;
    case 'capsule': {
      const top = shape.pivot === 'top' ? 0 : -shape.h / 2;
      const bottom = top + shape.h;
      const r = shape.w / 2;
      const cy = Math.min(Math.max(p.y, top + r), bottom - r);
      const cx = 0;
      return (p.x - cx) ** 2 + (p.y - cy) ** 2 <= r * r;
    }
    case 'polygon':
      return pointInPolygon(shape.points, p);
    case 'group':
      return shape.children.some((child) => {
        const off = child.offset ?? { x: 0, y: 0 };
        const lp = { x: p.x - off.x, y: p.y - off.y };
        if ('shape' in child) return pointInShape(child.shape, lp);
        return child.closed ? pointInPolygon(child.path, lp) : false;
      });
  }
}

function pointInPolygon(points: Vec2[], p: Vec2): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const xi = points[i].x;
    const yi = points[i].y;
    const xj = points[j].x;
    const yj = points[j].y;
    const intersect =
      yi > p.y !== yj > p.y &&
      p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** 旋转手柄命中（屏幕坐标，固定半径） */
export function hitRotateHandle(view: ObjectView, point: Vec2): boolean {
  const angle = view.worldRotation;
  const hx = view.worldPosition.x + Math.sin(angle) * 46;
  const hy = view.worldPosition.y - Math.cos(angle) * 46;
  return Math.hypot(point.x - hx, point.y - hy) <= 9;
}
