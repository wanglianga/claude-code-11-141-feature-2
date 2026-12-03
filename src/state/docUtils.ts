/**
 * 工程文档工具：几何指纹（求解输入版本）、稳定编号生成、示例工程、载入校验、端口落点。
 */
import { Dir, FlowNode, FlowPort, ProjectDoc, RelationLabel, createDefaultLabel } from '../types';
import { SCENARIO } from '../geometry/benchmark';

/**
 * 求解输入版本指纹：只要影响几何/代价的内容变化（画布、罚值、节点矩形、
 * 端口坐标/方向/归属、关系端点），指纹就变化。路径结果绑定该指纹，
 * 旧版本结果不得回填到新版本。
 */
export function docGeometryKey(doc: Pick<ProjectDoc, 'width' | 'height' | 'turnPenalty' | 'nodes' | 'ports' | 'relations'>): string {
  const snap = {
    W: doc.width,
    H: doc.height,
    P: doc.turnPenalty,
    n: doc.nodes.map((n) => [n.id, n.x, n.y, n.w, n.h]),
    p: doc.ports.map((p) => [p.id, p.nodeId, p.x, p.y, p.dir]),
    r: doc.relations.map((r) => [r.id, r.sourcePortId, r.targetPortId]),
  };
  return JSON.stringify(snap);
}

/**
 * 标签模型版本指纹：只含标签模型（文字/字号/留白/间隙/优先级/锚点/锁点/字体族）
 * 与关系 id 的对应，不含路径几何 —— 与路径版本共同决定标签排版输入版本。
 */
export function labelModelKey(doc: Pick<ProjectDoc, 'labels' | 'labelFont'>): string {
  return JSON.stringify({
    font: doc.labelFont,
    l: doc.labels.map((l) => [
      l.relationId,
      l.text,
      l.fontSize,
      l.padding,
      l.gap,
      l.priority,
      l.anchor.x,
      l.anchor.y,
      l.lock ? [l.lock.segIndex, l.lock.side, l.lock.pathSig] : null,
    ]),
  });
}

/** 稳定编号生成器：编号在工程内单调递增；从已载入文档恢复序号，避免与既有 id 冲突 */
export class IdGen {
  nodeSeq = 0;
  portSeq = 0;
  relationSeq = 0;

  constructor(doc?: ProjectDoc | null) {
    if (doc) this.sync(doc);
  }

  sync(doc: ProjectDoc): void {
    for (const n of doc.nodes) this.nodeSeq = Math.max(this.nodeSeq, suffixNum(n.id, 'n'));
    for (const p of doc.ports) this.portSeq = Math.max(this.portSeq, suffixNum(p.id, 'p'));
    for (const r of doc.relations) this.relationSeq = Math.max(this.relationSeq, suffixNum(r.id, 'r'));
  }

  nextNodeId(): string {
    return `n${++this.nodeSeq}`;
  }
  nextPortId(): string {
    return `p${++this.portSeq}`;
  }
  nextRelationId(): string {
    return `r${++this.relationSeq}`;
  }

  get nodeNumber(): number {
    return this.nodeSeq;
  }
}

function suffixNum(id: string, prefix: string): number {
  if (!id.startsWith(prefix)) return 0;
  const rest = id.slice(prefix.length);
  return /^\d+$/.test(rest) ? Number(rest) : 0;
}

/** 首次打开的示例工程：题目基准的“双框三挡板”同图（紧凑画布 + 一条有向关系） */
export function createSeedDoc(): ProjectDoc {
  const b2 = { ...SCENARIO.baffle2 };
  return {
    name: '双框三挡板示例',
    width: 88,
    height: 60,
    turnPenalty: 3,
    nodes: [
      { id: 'n1', title: '起始框 A', ...stripScenario(SCENARIO.boxA) },
      { id: 'n2', title: '目标框 B', ...stripScenario(SCENARIO.boxB) },
      { id: 'n3', title: '挡板一', ...stripScenario(SCENARIO.baffle1) },
      { id: 'n4', title: '挡板二（可拖）', ...stripScenario(b2) },
      { id: 'n5', title: '挡板三', ...stripScenario(SCENARIO.baffle3) },
    ],
    ports: [
      { id: 'p1', nodeId: 'n1', x: SCENARIO.portA.x, y: SCENARIO.portA.y, dir: SCENARIO.portA.dir as Dir },
      { id: 'p2', nodeId: 'n2', x: SCENARIO.portB.x, y: SCENARIO.portB.y, dir: SCENARIO.portB.dir as Dir },
    ],
    relations: [{ id: 'r1', sourcePortId: 'p1', targetPortId: 'p2' }],
    labels: [
      {
        ...createDefaultLabel('r1', { x: SCENARIO.portA.x, y: SCENARIO.portA.y }, { x: SCENARIO.portB.x, y: SCENARIO.portB.y }, '通过'),
        priority: 2,
      },
    ],
    labelFont: 'sans',
  };
}

/**
 * 标签排版演示工程：覆盖题目点名的布局压力场景 —
 * - 两条从同一源端口分叉、竞争中间同一块空白的线（r1 / r2）；
 * - 一条较长的中文标签（r3「审批通过 · 已归档」）；
 * - 两条共享同一段路径前缀的关系（r2 / r4 从 p2 出发）；
 * - 两条相交关系（r1 横向穿过 r4 的纵向段）。
 * 用户可在界面上先自动放，再锁一侧、改宽文字与换字体逐项核对矩形/碰撞。
 */
export function createLabelScenarioDoc(): ProjectDoc {
  return {
    name: '标签排版演示（分叉竞争 / 长中文 / 共享路径 / 相交关系）',
    width: 96,
    height: 60,
    turnPenalty: 3,
    nodes: [
      { id: 'n1', title: '提交', x: 8, y: 18, w: 14, h: 10 },
      { id: 'n2', title: '审批', x: 42, y: 18, w: 14, h: 10 },
      { id: 'n3', title: '归档', x: 76, y: 6, w: 14, h: 10 },
      { id: 'n4', title: '通知', x: 76, y: 40, w: 14, h: 10 },
    ],
    ports: [
      { id: 'p1', nodeId: 'n1', x: 22, y: 23, dir: 0 }, // 右
      { id: 'p2', nodeId: 'n2', x: 56, y: 21, dir: 0 }, // 右
      { id: 'p3', nodeId: 'n2', x: 56, y: 25, dir: 0 }, // 右（与 p2 并列，制造分叉/共享前缀）
      { id: 'p4', nodeId: 'n3', x: 76, y: 11, dir: 2 }, // 左
      { id: 'p5', nodeId: 'n4', x: 76, y: 45, dir: 2 }, // 左
    ],
    relations: [
      { id: 'r1', sourcePortId: 'p1', targetPortId: 'p2' }, // 提交 → 审批
      { id: 'r2', sourcePortId: 'p1', targetPortId: 'p3' }, // 提交 → 审批（与 r1 同源分叉，竞争同一空白）
      { id: 'r3', sourcePortId: 'p2', targetPortId: 'p4' }, // 审批 → 归档（长中文标签）
      { id: 'r4', sourcePortId: 'p3', targetPortId: 'p5' }, // 审批 → 通知（共享前缀，纵向线与 r1 相交）
    ],
    labels: [
      { ...createDefaultLabel('r1', { x: 22, y: 23 }, { x: 56, y: 21 }, '通过'), priority: 3 },
      { ...createDefaultLabel('r2', { x: 22, y: 23 }, { x: 56, y: 25 }, '退回'), priority: 2 },
      { ...createDefaultLabel('r3', { x: 56, y: 21 }, { x: 76, y: 11 }, '审批通过 · 已归档'), priority: 1 },
      { ...createDefaultLabel('r4', { x: 56, y: 25 }, { x: 76, y: 45 }, '待通知'), priority: 2 },
    ],
    labelFont: 'sans',
  };
}

function stripScenario(n: FlowNode): Pick<FlowNode, 'x' | 'y' | 'w' | 'h'> {
  return { x: n.x, y: n.y, w: n.w, h: n.h };
}

export type EdgeKind = 'E' | 'S' | 'W' | 'N';

export const EDGE_DIR: Record<EdgeKind, Dir> = { E: 0, S: 1, W: 2, N: 3 };

/**
 * 在节点指定边上找一个空闲的内部整数点放端口：优先中点，向两侧扩散。
 * 同一边同一位置不重复放置；边内整数点用尽则返回 null。
 */
export function findPortPosition(
  node: FlowNode,
  edge: EdgeKind,
  existing: readonly FlowPort[],
): { x: number; y: number; dir: Dir } | null {
  const occupied = new Set(
    existing.filter((p) => p.nodeId === node.id).map((p) => `${p.x},${p.y}`),
  );
  let candidates: Pt2[] = [];
  if (edge === 'E' || edge === 'W') {
    const x = edge === 'E' ? node.x + node.w : node.x;
    const lo = node.y + 1;
    const hi = node.y + node.h - 1;
    if (lo > hi) return null;
    const mid = Math.round((lo + hi) / 2);
    for (let y = mid; y >= lo; y--) candidates.push({ x, y });
    for (let y = mid + 1; y <= hi; y++) candidates.push({ x, y });
  } else {
    const y = edge === 'S' ? node.y + node.h : node.y;
    const lo = node.x + 1;
    const hi = node.x + node.w - 1;
    if (lo > hi) return null;
    const mid = Math.round((lo + hi) / 2);
    for (let x = mid; x >= lo; x--) candidates.push({ x, y });
    for (let x = mid + 1; x <= hi; x++) candidates.push({ x, y });
  }
  for (const c of candidates) {
    if (!occupied.has(`${c.x},${c.y}`)) return { x: c.x, y: c.y, dir: EDGE_DIR[edge] };
  }
  return null;
}

interface Pt2 {
  x: number;
  y: number;
}

/** 为新节点寻找一个满足画布边界与互不相交不变量的默认位置 */
export function findFreeNodeRect(
  nodes: readonly FlowNode[],
  W: number,
  H: number,
  w: number,
  h: number,
): { x: number; y: number } | null {
  const fits = (x: number, y: number) => {
    const candidate: FlowNode = { id: '__candidate__', title: '', x, y, w, h };
    if (x < 0 || y < 0 || x + w > W || y + h > H) return false;
    return nodes.every((n) => {
      // 闭矩形互不相交（边界相触也不允许）
      return (
        candidate.x + candidate.w < n.x ||
        n.x + n.w < candidate.x ||
        candidate.y + candidate.h < n.y ||
        n.y + n.h < candidate.y
      );
    });
  };
  // 级联优先位置
  for (let k = 0; k < 12; k++) {
    const x = 6 + k * 4;
    const y = 6 + k * 3;
    if (fits(x, y)) return { x, y };
  }
  for (let y = 0; y + h <= H; y++) {
    for (let x = 0; x + w <= W; x++) {
      if (fits(x, y)) return { x, y };
    }
  }
  return null;
}

/** 载入数据的结构校验与规整；不可信数据绝不直接进入模型 */
export function parseDoc(raw: unknown): ProjectDoc | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.nodes) || !Array.isArray(r.ports) || !Array.isArray(r.relations)) return null;
  const W = numOr(r.width, 96);
  const H = numOr(r.height, 60);
  const penalty = numOr(r.turnPenalty, 3);
  if (!Number.isInteger(W) || W < 20 || W > 4000) return null;
  if (!Number.isInteger(H) || H < 20 || H > 4000) return null;
  if (!Number.isInteger(penalty) || penalty < 0 || penalty > 100000) return null;

  const nodes: FlowNode[] = [];
  for (const item of r.nodes as unknown[]) {
    const n = item as Record<string, unknown>;
    const x = numOr(n.x, NaN);
    const y = numOr(n.y, NaN);
    const w = numOr(n.w, NaN);
    const h = numOr(n.h, NaN);
    if (typeof n.id !== 'string' || typeof n.title !== 'string') return null;
    if (![x, y, w, h].every(Number.isInteger) || w < 2 || h < 2) return null;
    if (x < 0 || y < 0 || x + w > W || y + h > H) return null;
    nodes.push({ id: n.id, title: n.title, x, y, w, h });
  }
  const nodeIds = new Set(nodes.map((n) => n.id));
  const ports: FlowPort[] = [];
  const portIds = new Set<string>();
  for (const item of r.ports as unknown[]) {
    const p = item as Record<string, unknown>;
    const x = numOr(p.x, NaN);
    const y = numOr(p.y, NaN);
    const dir = numOr(p.dir, NaN);
    if (typeof p.id !== 'string' || typeof p.nodeId !== 'string') return null;
    if (!nodeIds.has(p.nodeId) || portIds.has(p.id)) return null;
    if (![x, y, dir].every(Number.isInteger) || dir < 0 || dir > 3) return null;
    ports.push({ id: p.id, nodeId: p.nodeId, x, y, dir: dir as Dir });
    portIds.add(p.id);
  }
  const relations: ProjectDoc['relations'] = [];
  const relIds = new Set<string>();
  for (const item of r.relations as unknown[]) {
    const rel = item as Record<string, unknown>;
    if (typeof rel.id !== 'string') return null;
    if (typeof rel.sourcePortId !== 'string' || typeof rel.targetPortId !== 'string') return null;
    if (!portIds.has(rel.sourcePortId) || !portIds.has(rel.targetPortId)) return null;
    if (rel.sourcePortId === rel.targetPortId) return null;
    if (relIds.has(rel.id)) return null;
    relations.push({ id: rel.id, sourcePortId: rel.sourcePortId, targetPortId: rel.targetPortId });
    relIds.add(rel.id);
  }

  // 标签模型：旧工程可缺省（自动补默认标签，空文字 = 无标签）；
  // 悬空/重复标签条目一律拒绝，参数必须合法
  const labels = parseLabels(r.labels, relations, portIds, ports, nodes);
  if (labels === null) return null;
  const labelFont = parseLabelFont(r.labelFont);

  return {
    name: typeof r.name === 'string' && r.name.trim() ? r.name : '未命名工程',
    width: W,
    height: H,
    turnPenalty: penalty,
    nodes,
    ports,
    relations,
    labels,
    labelFont,
  };
}

const FONT_FAMILIES: ReadonlyArray<ProjectDoc['labelFont']> = ['sans', 'serif', 'mono'];

function parseLabelFont(raw: unknown): ProjectDoc['labelFont'] {
  return typeof raw === 'string' && (FONT_FAMILIES as readonly string[]).includes(raw)
    ? (raw as ProjectDoc['labelFont'])
    : 'sans';
}

function parseLabels(
  raw: unknown,
  relations: readonly ProjectDoc['relations'][number][],
  portIds: ReadonlySet<string>,
  ports: readonly FlowPort[],
  nodes: readonly FlowNode[],
): RelationLabel[] | null {
  const relById = new Map(relations.map((r) => [r.id, r]));
  const portById = new Map(ports.map((p) => [p.id, p]));
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  const out: RelationLabel[] = [];
  const items = Array.isArray(raw) ? (raw as unknown[]) : [];
  for (const item of items) {
    const l = item as Record<string, unknown>;
    if (typeof l.relationId !== 'string' || !relById.has(l.relationId)) return null;
    if (seen.has(l.relationId)) return null;
    seen.add(l.relationId);
    const rel = relById.get(l.relationId)!;
    const source = portById.get(rel.sourcePortId);
    const target = portById.get(rel.targetPortId);
    if (!source || !target || !nodeById.has(source.nodeId) || !nodeById.has(target.nodeId)) return null;
    if (typeof l.text !== 'string') return null;
    const fontSize = numOr(l.fontSize, NaN);
    const padding = numOr(l.padding, NaN);
    const gap = numOr(l.gap, NaN);
    const priority = numOr(l.priority, NaN);
    if (!Number.isFinite(fontSize) || fontSize <= 0 || fontSize > 64) return null;
    if (!Number.isFinite(padding) || padding < 0 || padding > 64) return null;
    if (!Number.isFinite(gap) || gap < 0 || gap > 64) return null;
    if (!Number.isInteger(priority) || priority < 1 || priority > 10000) return null;
    const ax = numOr((l.anchor as Record<string, unknown> | undefined)?.x, NaN);
    const ay = numOr((l.anchor as Record<string, unknown> | undefined)?.y, NaN);
    if (!Number.isFinite(ax) || !Number.isFinite(ay)) return null;
    const anchor = {
      x: Math.max(-1e6, Math.min(1e6, Math.round(ax))),
      y: Math.max(-1e6, Math.min(1e6, Math.round(ay))),
    };
    let lock: RelationLabel['lock'] = null;
    if (l.lock !== null && l.lock !== undefined) {
      const lk = l.lock as Record<string, unknown>;
      const segIndex = numOr(lk.segIndex, NaN);
      const side = numOr(lk.side, NaN);
      if (!Number.isInteger(segIndex) || segIndex < 0) return null;
      if (side !== 0 && side !== 1) return null;
      if (typeof lk.pathSig !== 'string') return null;
      lock = { segIndex, side, pathSig: lk.pathSig };
    }
    out.push({
      relationId: l.relationId,
      text: l.text,
      fontSize,
      padding,
      gap,
      priority,
      anchor,
      lock,
    });
  }
  // 未出现在标签数组中的关系自动获得默认标签（空文字）
  for (const rel of relations) {
    if (seen.has(rel.id)) continue;
    const source = portById.get(rel.sourcePortId)!;
    const target = portById.get(rel.targetPortId)!;
    out.push(createDefaultLabel(rel.id, { x: source.x, y: source.y }, { x: target.x, y: target.y }));
  }
  void portIds;
  return out;
}

function numOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** 深拷贝文档（历史快照使用） */
export function cloneDoc(doc: ProjectDoc): ProjectDoc {
  return structuredClone(doc);
}
