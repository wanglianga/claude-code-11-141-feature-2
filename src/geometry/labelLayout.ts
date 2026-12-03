/**
 * 整图连线标签排版（离散候选 + 冲突位集 + 分支定界）。
 *
 * 题目约束在此模块内逐条落地：
 * - 每条关系至多一条文字；文字始终水平。
 * - 候选只取“基础已确认路径”的每个非零直段中点两侧：水平段上/下、竖直段左/右；
 *   中心离线为对应半宽/半高 + 间隙；零长段没有候选。
 * - 标签矩形 = 实际字体测量宽高向上取整 + 四边留白；绝不按字数估宽。
 * - 候选矩形不得越画布、触节点、触其他标签，也不得压到任何不属于自己的路径线段；
 *   自己的路径除被标注的那一段外，其余线段同样不得穿过标签内部。
 * - 用户可锁定候选（段序号 + 侧 + 路径签名）；锁冲突列出具体关系。
 * - 完整方案每条标签恰选一个合法候选；评分 = Σ 优先级 × 候选中心到该关系参考锚点的曼哈顿距离；
 *   最小化的是这组离散候选，不宣称任意平面位置的最优。
 * - 只在搜索穷尽且无未解决标签时标记最优；否则给出最好可行稿并明确“未证明最优”。
 * - 无完整稿或预算中断时保留未解决标签及原因，绝不缩字/删文掩盖无候选。
 *
 * 内部设计（已选定）：候选几何（矩形/冲突位集）与“求解”分离。同一批标签反复改
 * 优先级/锁点时，候选几何键不变 → 复用预建候选矩形与候选冲突位集，只重算评分并重跑
 * 分支定界；搜索过程中另做现场矩形相交复核，两者互为校验。
 */
import { FlowNode, LabelLock, Pt, RelationLabel } from '../types';
import { MeasurementSnapshot } from './labelMetrics';

export interface LabelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LabelCandidate {
  /** 身份包含关系、路径签名、段序号与侧；路径变化后旧编号自然失效 */
  id: string;
  relationId: string;
  segIndex: number;
  side: 0 | 1;
  /** 候选矩形中心 */
  center: Pt;
  /** 标签矩形（闭区间；x/y 为左上角） */
  rect: LabelRect;
  /** priority × 候选中心到参考锚点的曼哈顿距离 */
  cost: number;
}

/** 某个关系标签在某一候选几何版本下的生成结果（含全部拒绝原因） */
export interface LabelCandidateSet {
  relationId: string;
  /** 实际测量的原始宽高（未取整）；字体未就绪时为 null */
  measured: { width: number; height: number } | null;
  /** 取整并加留白后的矩形尺寸 */
  box: { w: number; h: number } | null;
  candidates: LabelCandidate[];
  /** 被静态规则拒绝的候选数量与理由（用于界面解释；不含锚点/优先级） */
  rejected: Array<{ id: string; reason: string }>;
  reason?: string;
}

export interface SegmentRef {
  relationId: string;
  index: number;
  a: Pt;
  b: Pt;
}

/** 候选几何缓存：与优先级/锚点/锁点无关，可跨“改锁点/改优先级”复用 */
export interface LabelCandidateGeometry {
  /** 矩形、文字、字体、路径、节点都参与的几何键 */
  geometryKey: string;
  fontVersion: string;
  candidateSets: Record<string, LabelCandidateSet>;
  /** 预建候选-候选冲突位集：候选 id → 冲突候选 id 集合 */
  conflictSets: Map<string, Set<string>>;
  conflictPairs: number;
  /** 候选几何层面的未解决原因（字体未就绪/关系无路径/无候选） */
  geometryUnresolved: Array<{ relationId: string; reason: string }>;
  /** 参与排版（有文字且有候选）的关系 id */
  activeRelationIds: string[];
  totalCandidates: number;
  rejectedCandidates: number;
}

export interface BuildCandidatesArgs {
  relationId: string;
  /** 该关系当前版本已确认路径（基础路径，不由本模块求解） */
  points: readonly Pt[];
  /** 路径签名：进入候选编号，路径变化后锁定候选失效 */
  pathSig: string;
  label: Pick<RelationLabel, 'text' | 'fontSize' | 'padding' | 'gap' | 'priority' | 'anchor'>;
  measure: MeasurementSnapshot;
  W: number;
  H: number;
  nodes: readonly FlowNode[];
  /** 其它关系的全部路径段（不得被本标签压到） */
  otherSegments: readonly SegmentRef[];
}

/** 两个闭矩形是否相交/相触 */
export function rectsOverlap(a: LabelRect, b: LabelRect): boolean {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}

/** 轴对齐线段是否与闭矩形相交/相触（端点计入） */
export function segmentHitsRectClosed(a: Pt, b: Pt, r: LabelRect): boolean {
  if (a.x === b.x) {
    const yLo = Math.min(a.y, b.y);
    const yHi = Math.max(a.y, b.y);
    return a.x >= r.x && a.x <= r.x + r.w && yHi >= r.y && yLo <= r.y + r.h;
  }
  if (a.y === b.y) {
    const xLo = Math.min(a.x, b.x);
    const xHi = Math.max(a.x, b.x);
    return a.y >= r.y && a.y <= r.y + r.h && xHi >= r.x && xLo <= r.x + r.w;
  }
  throw new Error('segmentHitsRectClosed 仅支持轴对齐线段');
}

export function labelRectFromCenter(center: Pt, w: number, h: number): LabelRect {
  return { x: center.x - w / 2, y: center.y - h / 2, w, h };
}

export function manhattan(a: Pt, b: Pt): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

/**
 * 构建一条关系的全部候选（只做单候选静态合法性）。
 * 其它关系的线段在此一并检查：候选不得压到任何不属于自己的关系线段。
 */
export function buildLabelCandidates(args: BuildCandidatesArgs): LabelCandidateSet {
  const { relationId, points, pathSig, label, measure, W, H, nodes, otherSegments } = args;
  const text = label.text;
  const measured = measure.ready ? measure.measure(text, label.fontSize) : null;
  if (!measured) {
    return {
      relationId,
      measured: null,
      box: null,
      candidates: [],
      rejected: [],
      reason: `字体未就绪（快照版本 ${measure.version}），拒绝使用任何近似尺寸；就绪后重新测量并重排`,
    };
  }
  // 宽高向上取整后再加两侧留白
  const boxW = Math.ceil(measured.width) + 2 * label.padding;
  const boxH = Math.ceil(measured.height) + 2 * label.padding;
  const candidates: LabelCandidate[] = [];
  const rejected: Array<{ id: string; reason: string }> = [];

  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i];
    const b = points[i + 1];
    const horizontal = a.y === b.y;
    const length = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    if (length === 0) continue; // 零长段无候选
    if (!horizontal && a.x !== b.x) continue; // 非轴对齐段（正常不会出现）
    const mid: Pt = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    for (const side of [0, 1] as const) {
      // 水平段：0 = 上，1 = 下；竖直段：0 = 左，1 = 右；文字始终水平
      const center: Pt = horizontal
        ? { x: mid.x, y: mid.y + (side === 0 ? -(boxH / 2 + label.gap) : boxH / 2 + label.gap) }
        : { x: mid.x + (side === 0 ? -(boxW / 2 + label.gap) : boxW / 2 + label.gap), y: mid.y };
      const id = `${relationId}#${pathSig}#${i}:${side}`;
      const rect = labelRectFromCenter(center, boxW, boxH);

      const staticReason = staticCandidateReason({
        rect,
        W,
        H,
        nodes,
        ownRelationId: relationId,
        ownPoints: points,
        ownAnchorIndex: i,
        otherSegments,
      });
      if (staticReason) {
        rejected.push({ id, reason: staticReason });
        continue;
      }

      candidates.push({
        id,
        relationId,
        segIndex: i,
        side,
        center,
        rect,
        // 占位；评分由 solve 阶段按当前 priority/anchor 重算
        cost: 0,
      });
    }
  }

  return {
    relationId,
    measured: { width: measured.width, height: measured.height },
    box: { w: boxW, h: boxH },
    candidates,
    rejected,
    reason: candidates.length === 0 ? (points.length < 2 ? '路径点不足' : '没有任何合法候选（越画布/触节点/触线段）') : undefined,
  };
}

/**
 * 单候选静态合法性：
 * 1. 矩形不越画布；
 * 2. 不触任何节点闭矩形；
 * 3. 不压任何不属于自己的关系线段；
 * 4. 自己的路径（除被标注的那一段）也不得穿过标签内部。
 *    （被标注段与矩形之间已保留 gap，故不构成碰撞。）
 */
export function staticCandidateReason(args: {
  rect: LabelRect;
  W: number;
  H: number;
  nodes: readonly FlowNode[];
  ownRelationId: string;
  ownPoints: readonly Pt[];
  ownAnchorIndex: number;
  otherSegments: readonly SegmentRef[];
}): string | null {
  const { rect, W, H, nodes, ownRelationId, ownPoints, ownAnchorIndex, otherSegments } = args;
  if (rect.x < 0 || rect.y < 0 || rect.x + rect.w > W || rect.y + rect.h > H) {
    return '越出画布';
  }
  for (const n of nodes) {
    if (rectsOverlap(rect, { x: n.x, y: n.y, w: n.w, h: n.h })) {
      return `触碰节点「${n.title || n.id}」`;
    }
  }
  for (let i = 0; i + 1 < ownPoints.length; i++) {
    if (i === ownAnchorIndex) continue;
    if (segmentHitsRectClosed(ownPoints[i], ownPoints[i + 1], rect)) {
      return `压到自身路径第 ${i} 段`;
    }
  }
  for (const seg of otherSegments) {
    if (seg.relationId === ownRelationId) continue;
    if (segmentHitsRectClosed(seg.a, seg.b, rect)) {
      return `压到关系 ${seg.relationId} 的第 ${seg.index} 段`;
    }
  }
  return null;
}

/** 由当前文档构造所有关系的线段引用 */
export function collectSegments(
  relationIds: readonly string[],
  paths: ReadonlyMap<string, readonly Pt[]>,
): SegmentRef[] {
  const out: SegmentRef[] = [];
  for (const relationId of relationIds) {
    const pts = paths.get(relationId);
    if (!pts) continue;
    for (let i = 0; i + 1 < pts.length; i++) {
      out.push({ relationId, index: i, a: pts[i], b: pts[i + 1] });
    }
  }
  return out;
}

/** 判断标签是否有实际文字（空白视为无标签） */
export function labelHasText(label: Pick<RelationLabel, 'text'>): boolean {
  return label.text.trim().length > 0;
}

export interface LayoutInput {
  W: number;
  H: number;
  nodes: readonly FlowNode[];
  labels: readonly RelationLabel[];
  /** 已确认路径（按关系 id）；缺失路径的关系视为未解决 */
  paths: ReadonlyMap<string, readonly Pt[]>;
  /** 每条关系的路径签名（由调用方根据确认路径计算） */
  pathSigs: ReadonlyMap<string, string>;
  measure: MeasurementSnapshot;
  /** 本次排版输入版本（模型 + 几何 + 字体） */
  inputKey: string;
}

/**
 * 构建候选几何与冲突位集。键只包含影响“矩形/合法性”的内容：
 * 画布、节点、路径、字体版本、文字、字号、留白、间隙。
 * 不含 priority / anchor / lock —— 因此反复改锁点、优先级时可复用。
 */
export function buildCandidateGeometry(input: LayoutInput): LabelCandidateGeometry {
  const { W, H, nodes, labels, paths, pathSigs, measure } = input;
  const candidateSets: Record<string, LabelCandidateSet> = {};
  const geometryUnresolved: Array<{ relationId: string; reason: string }> = [];
  const activeRelationIds: string[] = [];
  const allRelations = labels.map((l) => l.relationId);
  const segments = collectSegments(allRelations, paths);
  let totalCandidates = 0;
  let rejectedCandidates = 0;

  const activeLabels: RelationLabel[] = [];
  for (const label of labels) {
    if (!labelHasText(label)) continue;
    activeLabels.push(label);
    const pts = paths.get(label.relationId);
    const pathSig = pathSigs.get(label.relationId);
    if (!pts || !pathSig) {
      candidateSets[label.relationId] = {
        relationId: label.relationId,
        measured: null,
        box: null,
        candidates: [],
        rejected: [],
        reason: '关系尚无当前版本的已确认路径，无法生成标签候选',
      };
      geometryUnresolved.push({
        relationId: label.relationId,
        reason: candidateSets[label.relationId].reason!,
      });
      continue;
    }
    const set = buildLabelCandidates({
      relationId: label.relationId,
      points: pts,
      pathSig,
      label,
      measure,
      W,
      H,
      nodes,
      otherSegments: segments,
    });
    candidateSets[label.relationId] = set;
    totalCandidates += set.candidates.length;
    rejectedCandidates += set.rejected.length;
    if (!set.measured) {
      geometryUnresolved.push({ relationId: label.relationId, reason: set.reason! });
      continue;
    }
    if (set.candidates.length === 0) {
      geometryUnresolved.push({
        relationId: label.relationId,
        reason: `${set.reason ?? '无候选'}；不缩小字号、不删除文字（路径过短属真实无候选）`,
      });
      continue;
    }
    activeRelationIds.push(label.relationId);
  }

  // 冲突位集：不同关系的合法候选两两判定矩形重叠；同关系候选互斥备选，不建冲突
  const conflictSets = new Map<string, Set<string>>();
  let conflictPairs = 0;
  for (let i = 0; i < activeRelationIds.length; i++) {
    const setA = candidateSets[activeRelationIds[i]];
    for (let j = i + 1; j < activeRelationIds.length; j++) {
      const setB = candidateSets[activeRelationIds[j]];
      for (const ca of setA.candidates) {
        for (const cb of setB.candidates) {
          if (!rectsOverlap(ca.rect, cb.rect)) continue;
          conflictPairs += 1;
          if (!conflictSets.has(ca.id)) conflictSets.set(ca.id, new Set());
          if (!conflictSets.has(cb.id)) conflictSets.set(cb.id, new Set());
          conflictSets.get(ca.id)!.add(cb.id);
          conflictSets.get(cb.id)!.add(ca.id);
        }
      }
    }
  }

  const geometryKey = candidateGeometryKey({ W, H, nodes, labels: activeLabels, pathSigs, fontVersion: measure.version });
  return {
    geometryKey,
    fontVersion: measure.version,
    candidateSets,
    conflictSets,
    conflictPairs,
    geometryUnresolved,
    activeRelationIds,
    totalCandidates,
    rejectedCandidates,
  };
}

/** 只包含影响候选矩形与合法性的内容的键 */
export function candidateGeometryKey(parts: {
  W: number;
  H: number;
  nodes: readonly FlowNode[];
  labels: ReadonlyArray<Pick<RelationLabel, 'relationId' | 'text' | 'fontSize' | 'padding' | 'gap'>>;
  pathSigs: ReadonlyMap<string, string>;
  fontVersion: string;
}): string {
  return JSON.stringify({
    W: parts.W,
    H: parts.H,
    n: parts.nodes.map((n) => [n.id, n.x, n.y, n.w, n.h]),
    l: parts.labels.map((l) => [l.relationId, l.text, l.fontSize, l.padding, l.gap]),
    p: [...parts.pathSigs.entries()].sort((a, b) => a[0].localeCompare(b[0])),
    f: parts.fontVersion,
  });
}

export interface LabelSolveOptions {
  /** 搜索状态节点预算（默认 400000） */
  maxNodes?: number;
  /** 搜索耗时预算 ms（默认 400） */
  maxMs?: number;
  /** 可复用上一轮的候选几何（键匹配时生效） */
  reuse?: LabelCandidateGeometry | null;
}

export interface LabelPlacement {
  relationId: string;
  candidate: LabelCandidate;
  locked: boolean;
  cost: number;
}

export interface LabelSolveWork {
  relationCount: number;
  activeLabelCount: number;
  totalCandidates: number;
  validCandidates: number;
  rejectedCandidates: number;
  /** 预建候选冲突对数量（冲突位集规模） */
  conflictPairs: number;
  nodesExplored: number;
  prunedByBound: number;
  prunedByConflict: number;
  lockedLabels: number;
  elapsedMs: number;
  nodeBudget: number;
  timeBudgetMs: number;
  /** 搜索是否完整穷尽（未因预算中断） */
  exhausted: boolean;
  /** 是否有完整可行稿（每条有文字的标签都落位） */
  feasible: boolean;
  /** 搜索证据充分（完整穷尽且无未解决）才为 true */
  optimalProven: boolean;
  bestScore: number | null;
  /** 内部设计：候选-候选冲突位集 + 分支定界，搜索时现场相交复核 */
  method: 'conflict-bitset';
  /** 候选几何是否来自复用缓存 */
  reusedGeometry: boolean;
}

export interface LabelLayoutResult {
  kind: 'layout' | 'unresolved';
  placements: LabelPlacement[];
  score: number | null;
  optimalProven: boolean;
  exhausted: boolean;
  unresolved: Array<{ relationId: string; reason: string }>;
  lockConflicts: Array<{ relationId: string; otherRelationId: string; reason: string }>;
  /** 锁定过期/不合法而被自动放弃的说明（不阻塞排版，但必须告知用户） */
  lockNotes: string[];
  work: LabelSolveWork;
  inputKey: string;
  fontVersion: string;
  /** 本次使用的候选几何（引擎可缓存，用于复用） */
  geometry: LabelCandidateGeometry;
  /** 每条关系的候选集（等价于 geometry.candidateSets，便于界面读取） */
  candidateSets: Record<string, LabelCandidateSet>;
}

/**
 * 主入口：候选几何（可复用）→ 锁定处理 → 评分 → 分支定界。
 */
export function layoutRelationLabels(
  input: LayoutInput,
  options: LabelSolveOptions = {},
): LabelLayoutResult {
  const start = now();
  const maxNodes = options.maxNodes ?? 400_000;
  const maxMs = options.maxMs ?? 400;

  // 先用候选几何键判定能否复用上一轮的候选矩形与冲突位集（改锁点/优先级不重建几何）
  const activeLabelsForKey = input.labels.filter(labelHasText);
  const expectedKey = candidateGeometryKey({
    W: input.W,
    H: input.H,
    nodes: input.nodes,
    labels: activeLabelsForKey,
    pathSigs: input.pathSigs,
    fontVersion: input.measure.version,
  });
  const reuse = options.reuse && options.reuse.geometryKey === expectedKey ? options.reuse : null;
  const geometry = reuse ?? buildCandidateGeometry(input);
  const reusedGeometry = reuse !== null;

  const geometryUnresolved = [...geometry.geometryUnresolved];
  const lockConflicts: Array<{ relationId: string; otherRelationId: string; reason: string }> = [];
  const lockNotes: Array<string> = [];

  // 锁定候选：路径签名不符或候选不存在 → 放弃旧锁并提示；锁定之间互相冲突 → 列出关系对
  const lockById = new Map<string, LabelLock>();
  for (const label of input.labels) {
    if (label.lock && labelHasText(label)) lockById.set(label.relationId, label.lock);
  }
  const lockedSelections: LabelCandidate[] = [];
  const acceptedLocks = new Map<string, LabelCandidate>();
  for (const relationId of geometry.activeRelationIds) {
    const lock = lockById.get(relationId);
    if (!lock) continue;
    const set = geometry.candidateSets[relationId];
    const sig = input.pathSigs.get(relationId);
    if (lock.pathSig !== sig) {
      lockNotes.push(
        `关系 ${relationId} 的锁定候选已过期（锁定路径签名与当前路径不同），已自动放弃旧锁并改由自动排版`,
      );
      continue;
    }
    const candidate = set.candidates.find((c) => c.segIndex === lock.segIndex && c.side === lock.side);
    if (!candidate) {
      lockNotes.push(
        `关系 ${relationId} 的锁定候选（段 ${lock.segIndex} / ${lock.side === 0 ? '上·左' : '下·右'}）在当前版本不合法或不存在，已放弃旧锁并改由自动排版`,
      );
      continue;
    }
    for (const other of lockedSelections) {
      if (rectsOverlap(candidate.rect, other.rect)) {
        lockConflicts.push({
          relationId,
          otherRelationId: other.relationId,
          reason: `两条关系的锁定标签矩形重叠（${relationId} 与 ${other.relationId}）`,
        });
      }
    }
    lockedSelections.push(candidate);
    acceptedLocks.set(relationId, candidate);
  }
  const lockConflictIds = new Set(lockConflicts.flatMap((c) => [c.relationId, c.otherRelationId]));

  // 域：锁定候选的域只剩一个；冲突锁标签不参与本次完整方案，保留为未解决。
  const labelById = new Map(input.labels.filter(labelHasText).map((l) => [l.relationId, l]));
  const ordered: Array<{ relationId: string; label: RelationLabel; candidates: LabelCandidate[] }> = [];
  for (const relationId of geometry.activeRelationIds) {
    const label = labelById.get(relationId);
    if (!label) continue;
    if (acceptedLocks.has(relationId) && lockConflictIds.has(relationId)) continue;
    const set = geometry.candidateSets[relationId];
    const scored = set.candidates.map((c) => ({ ...c, cost: label.priority * manhattan(c.center, label.anchor) }));
    const candidates = acceptedLocks.has(relationId)
      ? scored.filter((c) => {
          const lock = acceptedLocks.get(relationId)!;
          return c.segIndex === lock.segIndex && c.side === lock.side;
        })
      : scored;
    ordered.push({ relationId, label, candidates });
  }
  // 少量候选优先；同规模按高优先级先（大标签先落位更易剪枝）
  ordered.sort(
    (a, b) =>
      a.candidates.length - b.candidates.length ||
      b.label.priority - a.label.priority ||
      a.relationId.localeCompare(b.relationId),
  );
  const domainMinCost = ordered.map((d) => Math.min(...d.candidates.map((c) => c.cost)));
  const suffixMin: number[] = new Array(ordered.length + 1).fill(0);
  for (let i = ordered.length - 1; i >= 0; i--) suffixMin[i] = suffixMin[i + 1] + domainMinCost[i];

  let nodesExplored = 0;
  let prunedByBound = 0;
  let prunedByConflict = 0;
  let exhausted = true;
  let timedOut = false;
  let bestScore: number | null = null;
  let best: Array<LabelCandidate | null> = new Array(ordered.length).fill(null);
  const chosen: LabelCandidate[] = [];

  const go = (idx: number, cost: number): void => {
    if (timedOut) return;
    if (nodesExplored >= maxNodes || now() - start > maxMs) {
      exhausted = false;
      timedOut = true;
      return;
    }
    nodesExplored += 1;
    if (idx === ordered.length) {
      if (cost < (bestScore ?? Infinity)) {
        bestScore = cost;
        best = chosen.slice();
      }
      return;
    }
    if (bestScore !== null && cost + suffixMin[idx] >= bestScore) {
      prunedByBound += 1;
      return;
    }
    const domain = ordered[idx];
    for (const candidate of domain.candidates) {
      // 预建冲突位集检查
      if (
        geometry.conflictSets.has(candidate.id) &&
        chosen.some((c) => geometry.conflictSets.get(candidate.id)!.has(c.id))
      ) {
        prunedByConflict += 1;
        continue;
      }
      // 现场矩形相交复核（独立于位集，防止位集构建遗漏时产生重叠布局）
      if (chosen.some((c) => rectsOverlap(c.rect, candidate.rect))) {
        prunedByConflict += 1;
        continue;
      }
      chosen.push(candidate);
      go(idx + 1, cost + candidate.cost);
      chosen.pop();
      if (timedOut) return;
    }
  };
  go(0, 0);

  const feasible = bestScore !== null;
  const unresolved = [...geometryUnresolved];
  const placements: LabelPlacement[] = [];
  if (feasible) {
    ordered.forEach((domain, i) => {
      const candidate = best[i]!;
      placements.push({
        relationId: domain.relationId,
        candidate,
        locked: acceptedLocks.has(domain.relationId),
        cost: candidate.cost,
      });
    });
    const order = new Map(input.labels.map((l, i) => [l.relationId, i]));
    placements.sort((a, b) => (order.get(a.relationId) ?? 0) - (order.get(b.relationId) ?? 0));
  } else {
    for (const domain of ordered) {
      if (unresolved.some((u) => u.relationId === domain.relationId)) continue;
      unresolved.push({
        relationId: domain.relationId,
        reason: timedOut
          ? '搜索预算中断且尚未找到完整方案；保留为未解决标签'
          : '合法候选之间存在无法同时满足的冲突（完整搜索已穷尽），保留为未解决标签',
      });
    }
  }
  for (const id of lockConflictIds) {
    if (unresolved.some((u) => u.relationId === id)) continue;
    unresolved.push({
      relationId: id,
      reason: '锁定候选与另一关系的锁定标签重叠，见锁冲突列表；请调整或释放其中一条的锁点',
    });
  }

  const complete = feasible && unresolved.length === 0;
  const optimalProven = complete && exhausted;
  const work: LabelSolveWork = {
    relationCount: input.labels.length,
    activeLabelCount: labelById.size,
    totalCandidates: geometry.totalCandidates,
    validCandidates: geometry.totalCandidates,
    rejectedCandidates: geometry.rejectedCandidates,
    conflictPairs: geometry.conflictPairs,
    nodesExplored,
    prunedByBound,
    prunedByConflict,
    lockedLabels: acceptedLocks.size,
    elapsedMs: now() - start,
    nodeBudget: maxNodes,
    timeBudgetMs: maxMs,
    exhausted,
    feasible: complete,
    optimalProven,
    bestScore,
    method: 'conflict-bitset',
    reusedGeometry,
  };

  return {
    kind: complete ? 'layout' : 'unresolved',
    placements,
    score: bestScore,
    optimalProven,
    exhausted,
    unresolved,
    lockConflicts,
    lockNotes,
    work,
    inputKey: input.inputKey,
    fontVersion: input.measure.version,
    geometry,
    candidateSets: geometry.candidateSets,
  };
}

/**
 * 独立合法性复核：给定文档、当前确认路径与已选标签矩形，逐条重新核验
 * （画布/节点/自身路径其它段/其它关系线段/标签互相重叠）。
 * 导出前与引擎提交前都调用，不信任求解器自述。
 */
export function verifyLabelPlacements(args: {
  W: number;
  H: number;
  nodes: readonly FlowNode[];
  paths: ReadonlyMap<string, readonly Pt[]>;
  placements: ReadonlyArray<{ relationId: string; segIndex: number; rect: LabelRect }>;
}): { ok: true } | { ok: false; reasons: string[] } {
  const reasons: string[] = [];
  const segments = collectSegments([...args.paths.keys()], args.paths);
  for (const p of args.placements) {
    const pts = args.paths.get(p.relationId);
    if (!pts) {
      reasons.push(`关系 ${p.relationId} 缺少确认路径`);
      continue;
    }
    const reason = staticCandidateReason({
      rect: p.rect,
      W: args.W,
      H: args.H,
      nodes: args.nodes,
      ownRelationId: p.relationId,
      ownPoints: pts,
      ownAnchorIndex: p.segIndex,
      otherSegments: segments,
    });
    if (reason) reasons.push(`关系 ${p.relationId} 标签不合法：${reason}`);
  }
  for (let i = 0; i < args.placements.length; i++) {
    for (let j = i + 1; j < args.placements.length; j++) {
      if (rectsOverlap(args.placements[i].rect, args.placements[j].rect)) {
        reasons.push(
          `标签 ${args.placements[i].relationId} 与 ${args.placements[j].relationId} 矩形重叠`,
        );
      }
    }
  }
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}

/** 计算排版输入版本：模型 + 已确认路径签名 + 节点/画布 + 字体快照版本 + 路径就绪状态 */
export function labelInputKey(parts: {
  W: number;
  H: number;
  nodes: readonly FlowNode[];
  labels: readonly RelationLabel[];
  pathSigs: ReadonlyMap<string, string>;
  fontVersion: string;
  pathsReady: ReadonlyMap<string, boolean>;
}): string {
  const labelSnap = parts.labels.map((l) => [
    l.relationId,
    l.text,
    l.fontSize,
    l.padding,
    l.gap,
    l.priority,
    l.anchor.x,
    l.anchor.y,
    l.lock ? [l.lock.segIndex, l.lock.side, l.lock.pathSig] : null,
  ]);
  return JSON.stringify({
    W: parts.W,
    H: parts.H,
    n: parts.nodes.map((n) => [n.id, n.x, n.y, n.w, n.h]),
    l: labelSnap,
    p: [...parts.pathSigs.entries()].sort((a, b) => a[0].localeCompare(b[0])),
    ready: [...parts.pathsReady.entries()].sort((a, b) => a[0].localeCompare(b[0])),
    f: parts.fontVersion,
  });
}

/** 由确认路径计算签名（点坐标） */
export function pathSignature(points: readonly Pt[]): string {
  return points.map((p) => `${p.x},${p.y}`).join(';');
}

/** 默认锁点身份：将候选转为可持久化的离散锁 */
export function lockFromCandidate(candidate: LabelCandidate, pathSig: string): LabelLock {
  return { segIndex: candidate.segIndex, side: candidate.side, pathSig };
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
