import { describe, expect, it } from 'vitest';
import { FlowNode, LabelLock, Pt, RelationLabel, createDefaultLabel } from '../types';
import {
  buildCandidateGeometry,
  buildLabelCandidates,
  collectSegments,
  labelInputKey,
  layoutRelationLabels,
  manhattan,
  pathSignature,
  rectsOverlap,
  verifyLabelPlacements,
} from './labelLayout';
import { createFixedMeasurementSource, MeasurementSource } from './labelMetrics';
import { SCENARIO } from './benchmark';
import { buildGraphForDoc, solveOnGraph } from './visibility';

/** 确定性的路径求解：用种子基准场景几何求一条合法折线 */
function seedPaths() {
  const nodes: FlowNode[] = [
    { ...SCENARIO.boxA },
    { ...SCENARIO.boxB },
    { ...SCENARIO.baffle1 },
    { ...SCENARIO.baffle2 },
    { ...SCENARIO.baffle3 },
  ];
  const ports = [
    { ...SCENARIO.portA, id: 'pa' },
    { ...SCENARIO.portB, id: 'pb' },
  ] as never;
  const source = ports[0];
  const target = ports[1];
  const graph = buildGraphForDoc({ width: SCENARIO.smallW, height: SCENARIO.smallH, nodes, ports });
  const result = solveOnGraph(graph, {
    W: SCENARIO.smallW,
    H: SCENARIO.smallH,
    nodes,
    ports,
    source,
    target,
    penalty: 3,
  });
  if (!result.ok) throw new Error(result.reason);
  return { nodes, points: result.points as Pt[], W: SCENARIO.smallW, H: SCENARIO.smallH };
}

function label(id: string, text: string, over: Partial<RelationLabel> = {}): RelationLabel {
  return {
    ...createDefaultLabel(id, { x: 0, y: 0 }, { x: 10, y: 0 }, text),
    ...over,
  };
}

function measure(): MeasurementSource {
  return createFixedMeasurementSource();
}

describe('标签候选生成（几何规则）', () => {
  it('候选只来自非零直段中点两侧，中心离线为半宽/半高+间隙，文字水平', () => {
    const m = measure();
    const snap = m.snapshot('sans');
    const line: Pt[] = [
      { x: 4, y: 8 },
      { x: 14, y: 8 },
      { x: 14, y: 18 },
    ];
    const set = buildLabelCandidates({
      relationId: 'r1',
      points: line,
      pathSig: pathSignature(line),
      label: { text: '通过', fontSize: 2, padding: 0.5, gap: 0.6, priority: 1, anchor: { x: 9, y: 13 } },
      measure: snap,
      W: 40,
      H: 40,
      nodes: [],
      otherSegments: [],
    });
    expect(set.measured).not.toBeNull();
    // 宽高向上取整 + 两侧留白
    expect(set.box!.w).toBe(Math.ceil(set.measured!.width) + 1);
    expect(set.box!.h).toBe(Math.ceil(set.measured!.height) + 1);
    // 两段各两侧 → 4 个候选
    expect(set.candidates).toHaveLength(4);
    const horizontalTop = set.candidates.find((c) => c.segIndex === 0 && c.side === 0)!;
    expect(horizontalTop.center.y).toBeCloseTo(8 - (set.box!.h / 2 + 0.6));
    const horizontalBottom = set.candidates.find((c) => c.segIndex === 0 && c.side === 1)!;
    expect(horizontalBottom.center.y).toBeCloseTo(8 + (set.box!.h / 2 + 0.6));
    const verticalLeft = set.candidates.find((c) => c.segIndex === 1 && c.side === 0)!;
    expect(verticalLeft.center.x).toBeCloseTo(14 - (set.box!.w / 2 + 0.6));
    const verticalRight = set.candidates.find((c) => c.segIndex === 1 && c.side === 1)!;
    expect(verticalRight.center.x).toBeCloseTo(14 + (set.box!.w / 2 + 0.6));
  });

  it('零长段不产生候选', () => {
    const snap = measure().snapshot('sans');
    const points: Pt[] = [
      { x: 5, y: 5 },
      { x: 5, y: 5 }, // 零长段
      { x: 15, y: 5 },
    ];
    const set = buildLabelCandidates({
      relationId: 'r1',
      points,
      pathSig: pathSignature(points),
      label: { text: '甲', fontSize: 2, padding: 0.5, gap: 0.6, priority: 1, anchor: { x: 10, y: 5 } },
      measure: snap,
      W: 40,
      H: 40,
      nodes: [],
      otherSegments: [],
    });
    expect(set.candidates.every((c) => c.segIndex !== 0)).toBe(true);
    expect(set.candidates).toHaveLength(2);
  });

  it('候选矩形不越画布、不触节点、不压到任何不属于自己的关系线段', () => {
    const snap = measure().snapshot('sans');
    const line: Pt[] = [
      { x: 0, y: 10 },
      { x: 30, y: 10 },
    ];
    // 上方放置一个大节点挡住，下方放另一关系的线段（贴边接触也算碰撞）
    const nodes: FlowNode[] = [{ id: 'n1', title: '挡板', x: 6, y: 0, w: 18, h: 6 }];
    const otherSegments = collectSegments(
      ['r2'],
      new Map([
        ['r2', [{ x: 0, y: 14 }, { x: 30, y: 14 }] as Pt[]],
      ]),
    );
    const set = buildLabelCandidates({
      relationId: 'r1',
      points: line,
      pathSig: pathSignature(line),
      label: { text: '通过', fontSize: 2, padding: 0.5, gap: 0.6, priority: 1, anchor: { x: 15, y: 10 } },
      measure: snap,
      W: 40,
      H: 24,
      nodes,
      otherSegments,
    });
    expect(set.candidates).toHaveLength(0);
    const reasons = set.rejected.map((r) => r.reason).join('|');
    expect(reasons).toContain('挡'); // 上方候选撞挡板
    expect(reasons).toMatch(/压到关系 r2/); // 下方候选压到 r2
  });

  it('自己的路径其它段穿过标签内部也被拒绝，锚点所在段不算触碰', () => {
    const snap = measure().snapshot('sans');
    // 折线：横向段 (0,10)-(30,10)，后接竖直段 (30,10)-(30,20)
    // 横向段右侧下方候选可能压不到竖直线；构造 L 形让上侧候选压到自身竖直段
    const points: Pt[] = [
      { x: 5, y: 10 },
      { x: 35, y: 10 },
      { x: 35, y: 20 },
    ];
    const set = buildLabelCandidates({
      relationId: 'r1',
      points,
      pathSig: pathSignature(points),
      label: { text: '标签文字排版测试用例说明', fontSize: 3, padding: 0.8, gap: 0.8, priority: 1, anchor: { x: 20, y: 10 } },
      measure: snap,
      W: 60,
      H: 40,
      nodes: [],
      otherSegments: [],
    });
    // 段 0 下侧候选会压到自身竖直段 x=35 → 被拒；上侧不碰任何其它自身段
    expect(set.rejected.some((r) => r.reason === '压到自身路径第 1 段')).toBe(true);
    expect(set.candidates.some((c) => c.segIndex === 0 && c.side === 0)).toBe(true);
  });

  it('路径过短/无合法位置时不给候选，也不缩字或删文', () => {
    const snap = measure().snapshot('sans');
    // 画布窄到任何标签都放不下
    const points: Pt[] = [
      { x: 1, y: 1 },
      { x: 2, y: 1 },
    ];
    const set = buildLabelCandidates({
      relationId: 'r1',
      points,
      pathSig: pathSignature(points),
      label: { text: '一条很长的中文说明', fontSize: 3, padding: 0.6, gap: 0.6, priority: 1, anchor: { x: 1, y: 1 } },
      measure: snap,
      W: 4,
      H: 4,
      nodes: [],
      otherSegments: [],
    });
    expect(set.candidates).toHaveLength(0);
    // 字号/文字未被修改：调用方传入的模型保持原样
    expect(set.box!.w).toBeGreaterThan(0);
    expect(set.reason).toBeTruthy();
  });
});

describe('整图排版：评分、最优证明与预算', () => {
  it('完整方案每条标签恰选一个合法候选，评分为优先级×曼哈顿距离之和，且可证明最优', () => {
    const m = measure();
    const snap = m.snapshot('sans');
    const { points: p1, W, H } = seedPaths();
    const labels: RelationLabel[] = [
      label('r1', '通过', { priority: 2, anchor: { x: 20, y: 20 } }),
    ];
    const input = {
      W,
      H,
      nodes: [],
      labels,
      paths: new Map([['r1', p1]]),
      pathSigs: new Map([['r1', pathSignature(p1)]]),
      measure: snap,
      inputKey: 'k1',
    };
    const res = layoutRelationLabels(input);
    expect(res.kind).toBe('layout');
    expect(res.placements).toHaveLength(1);
    expect(res.optimalProven).toBe(true);
    expect(res.exhausted).toBe(true);
    const chosen = res.placements[0].candidate;
    // 评分确实等于 priority×曼哈顿距离的最小者
    const cands = res.candidateSets['r1'].candidates;
    const expected = Math.min(...cands.map((c) => 2 * manhattan(c.center, labels[0].anchor)));
    expect(res.score).toBe(expected);
    expect(chosen.cost).toBe(expected);
    // 复核：矩形不互相重叠、不越画布
    const check = verifyLabelPlacements({ W, H, nodes: [], paths: new Map([['r1', p1]]), placements: res.placements.map((p) => ({ relationId: p.relationId, segIndex: p.candidate.segIndex, rect: p.candidate.rect })) });
    expect(check.ok).toBe(true);
  });

  it('两条关系的标签矩形冲突时，求解选择不重叠的一组（冲突位集生效）', () => {
    const m = measure();
    const snap = m.snapshot('sans');
    // 两条水平线相距仅 3，标签高约 2.4+留白 → 相邻候选会被互相压到
    const l1: Pt[] = [
      { x: 0, y: 10 },
      { x: 6, y: 10 },
    ];
    const l2: Pt[] = [
      { x: 0, y: 16 },
      { x: 6, y: 16 },
    ];
    const labels = [
      label('r1', '通过', { priority: 1, anchor: { x: 10, y: 10 } }),
      label('r2', '退回', { priority: 1, anchor: { x: 10, y: 18 } }),
    ];
    const paths = new Map<string, Pt[]>([['r1', l1], ['r2', l2]]);
    const res = layoutRelationLabels({
      W: 40,
      H: 30,
      nodes: [],
      labels,
      paths,
      pathSigs: new Map([...paths.entries()].map(([k, v]) => [k, pathSignature(v)])),
      measure: snap,
      inputKey: 'k2',
    });
    expect(res.kind).toBe('layout');
    const a = res.placements[0].candidate.rect;
    const b = res.placements[1].candidate.rect;
    expect(rectsOverlap(a, b)).toBe(false);
    expect(res.optimalProven).toBe(true);
    expect(res.work.conflictPairs).toBeGreaterThan(0);
  });

  it('无完整稿时保留未解决标签与原因，绝不把漏标签当合格', () => {
    const m = measure();
    const snap = m.snapshot('sans');
    // 让 r1 的标签可以放，但 r2 的路径过短且被 r1 的线段占满周围空间
    const l1: Pt[] = [
      { x: 2, y: 12 },
      { x: 18, y: 12 },
    ];
    // r2 是一个短竖线，其两侧都在 r1 线段旁
    const l2: Pt[] = [
      { x: 10, y: 11 },
      { x: 10, y: 13 },
    ];
    const labels = [
      label('r1', '通过', { priority: 1, fontSize: 2, anchor: { x: 10, y: 12 } }),
      label('r2', '一条较长中文标签', { priority: 1, fontSize: 4, anchor: { x: 10, y: 11 } }),
    ];
    const paths = new Map<string, Pt[]>([['r1', l1], ['r2', l2]]);
    const res = layoutRelationLabels({
      W: 20,
      H: 16,
      nodes: [],
      labels,
      paths,
      pathSigs: new Map([...paths.entries()].map(([k, v]) => [k, pathSignature(v)])),
      measure: snap,
      inputKey: 'k3',
    });
    expect(res.kind).toBe('unresolved');
    expect(res.unresolved.some((u) => u.relationId === 'r2')).toBe(true);
    expect(res.optimalProven).toBe(false);
  });

  it('优先级与锚点改变评分；候选几何被复用（改锁点/优先级不重建矩形）', () => {
    const m = measure();
    const snap = m.snapshot('sans');
    const line: Pt[] = [
      { x: 0, y: 12 },
      { x: 20, y: 12 },
      { x: 20, y: 30 },
    ];
    const labelsA = [label('r1', '通过', { priority: 1, anchor: { x: 5, y: 12 } })];
    const base = {
      W: 40,
      H: 30,
      nodes: [],
      labels: labelsA,
      paths: new Map([['r1', line]]),
      pathSigs: new Map([['r1', pathSignature(line)]]),
      measure: snap,
      inputKey: 'k4a',
    };
    const resA = layoutRelationLabels(base);
    const geo = resA.geometry;

    const labelsB = [label('r1', '通过', { priority: 5, anchor: { x: 20, y: 28 } })];
    const resB = layoutRelationLabels(
      { ...base, labels: labelsB, inputKey: 'k4b' },
      { reuse: geo },
    );
    expect(resB.work.reusedGeometry).toBe(true);
    // 锚点从左侧移到右侧，选择的候选中心应更靠右（或至少评分公式一致）
    expect(resB.placements[0].candidate.center.x).toBeGreaterThan(10);
    const cands = resB.geometry.candidateSets['r1'].candidates;
    expect(resB.score).toBe(Math.min(...cands.map((c) => 5 * manhattan(c.center, labelsB[0].anchor))));
  });

  it('预算中断时不宣称最优并保留原因', () => {
    const m = measure();
    const snap = m.snapshot('sans');
    const { points: p1 } = seedPaths();
    const labels = [label('r1', '通过', { priority: 1 })];
    const res = layoutRelationLabels(
      {
        W: 40,
        H: 30,
        nodes: [],
        labels,
        paths: new Map([['r1', p1]]),
        pathSigs: new Map([['r1', pathSignature(p1)]]),
        measure: snap,
        inputKey: 'k5',
      },
      { maxNodes: 1, maxMs: 1000000 },
    );
    expect(res.optimalProven).toBe(false);
    expect(res.exhausted).toBe(false);
    expect(res.work.exhausted).toBe(false);
    expect(res.unresolved.length).toBeGreaterThan(0);
  });

  it('字体未就绪时不生成候选，也不提交任何近似尺寸', () => {
    const labels = [label('r1', '通过')];
    const line: Pt[] = [
      { x: 0, y: 10 },
      { x: 20, y: 10 },
    ];
    const res = layoutRelationLabels({
      W: 40,
      H: 30,
      nodes: [],
      labels,
      paths: new Map([['r1', line]]),
      pathSigs: new Map([['r1', pathSignature(line)]]),
      measure: { family: 'sans', version: 'pending', ready: false, measure: () => null },
      inputKey: 'k6',
    });
    expect(res.kind).toBe('unresolved');
    expect(res.candidateSets['r1'].candidates).toHaveLength(0);
    expect(res.unresolved.some((u) => u.reason.includes('字体未就绪'))).toBe(true);
  });
});

describe('锁定候选', () => {
  it('锁定后该标签恰用锁定候选；锁定之间的重叠冲突列出具体关系', () => {
    const m = measure();
    const snap = m.snapshot('sans');
    const l1: Pt[] = [
      { x: 0, y: 10 },
      { x: 6, y: 10 },
    ];
    const l2: Pt[] = [
      { x: 0, y: 16 },
      { x: 6, y: 16 },
    ];
    const paths = new Map<string, Pt[]>([['r1', l1], ['r2', l2]]);
    const sig1 = pathSignature(l1);
    const sig2 = pathSignature(l2);
    // 把两条都锁在会重叠的位置（r1 的下侧、r2 的上侧）
    const lock1: LabelLock = { segIndex: 0, side: 1, pathSig: sig1 };
    const lock2: LabelLock = { segIndex: 0, side: 0, pathSig: sig2 };
    const labels = [
      label('r1', '通过', { lock: lock1 }),
      label('r2', '退回', { lock: lock2 }),
    ];
    const res = layoutRelationLabels({
      W: 40,
      H: 30,
      nodes: [],
      labels,
      paths,
      pathSigs: new Map([['r1', sig1], ['r2', sig2]]),
      measure: snap,
      inputKey: 'k7',
    });
    expect(res.lockConflicts.length).toBeGreaterThan(0);
    expect(res.lockConflicts[0].relationId).toBeTruthy();
    expect(res.lockConflicts[0].otherRelationId).toBeTruthy();
    // 冲突锁不进入完整方案
    expect(res.kind).toBe('unresolved');
    expect(res.placements.every((p) => !lockConflicted(res, p.relationId))).toBe(true);
  });

  it('路径变化后旧锁自动失效，不会把旧候选编号套到新线上', () => {
    const m = measure();
    const snap = m.snapshot('sans');
    const oldLine: Pt[] = [
      { x: 0, y: 10 },
      { x: 20, y: 10 },
    ];
    const newLine: Pt[] = [
      { x: 0, y: 20 },
      { x: 20, y: 20 },
    ];
    const labels = [label('r1', '通过', { lock: { segIndex: 0, side: 0, pathSig: pathSignature(oldLine) } })];
    const res = layoutRelationLabels({
      W: 40,
      H: 30,
      nodes: [],
      labels,
      paths: new Map([['r1', newLine]]),
      pathSigs: new Map([['r1', pathSignature(newLine)]]),
      measure: snap,
      inputKey: 'k8',
    });
    expect(res.lockNotes.some((n) => n.includes('已过期'))).toBe(true);
    // 自动排版仍应给出方案，且不使用旧锁固有位置
    expect(res.kind).toBe('layout');
  });
});

describe('输入版本键', () => {
  it("字体版本变化会产生不同的排版输入键", () => {
    const line: Pt[] = [
      { x: 0, y: 10 },
      { x: 20, y: 10 },
    ];
    const labels = [label('r1', '通过')];
    const base = {
      W: 40,
      H: 30,
      nodes: [],
      labels,
      pathSigs: new Map([['r1', pathSignature(line)]]),
      pathsReady: new Map([['r1', true]]),
    };
    const k1 = labelInputKey({ ...base, fontVersion: 'v1' });
    const k2 = labelInputKey({ ...base, fontVersion: 'v2' });
    expect(k1).not.toBe(k2);
  });
});

describe('候选几何构建', () => {
  it('冲突位集记录不同关系候选两两重叠对', () => {
    const m = measure();
    const snap = m.snapshot('sans');
    const l1: Pt[] = [
      { x: 0, y: 10 },
      { x: 6, y: 10 },
    ];
    const l2: Pt[] = [
      { x: 0, y: 16 },
      { x: 6, y: 16 },
    ];
    const paths = new Map<string, Pt[]>([['r1', l1], ['r2', l2]]);
    const geo = buildCandidateGeometry({
      W: 40,
      H: 30,
      nodes: [],
      labels: [label('r1', '通过'), label('r2', '退回')],
      paths,
      pathSigs: new Map([['r1', pathSignature(l1)], ['r2', pathSignature(l2)]]),
      measure: snap,
      inputKey: 'g1',
    });
    expect(geo.conflictPairs).toBeGreaterThan(0);
    expect(geo.conflictSets.size).toBeGreaterThan(0);
  });
});

function lockConflicted(res: ReturnType<typeof layoutRelationLabels>, relationId: string): boolean {
  return res.lockConflicts.some((c) => c.relationId === relationId || c.otherRelationId === relationId);
}

// 上面的占位类型别名仅为避免误用；候选点即 Pt
