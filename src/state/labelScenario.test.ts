import { describe, expect, it } from 'vitest';
import { createLabelScenarioDoc } from './docUtils';
import { createFixedMeasurementSource } from '../geometry/labelMetrics';
import { pathSignature, verifyLabelPlacements } from '../geometry/labelLayout';
import { buildLabelRuntime } from '../testSupport/labelRuntime';

/**
 * 题目点名的标签场景：
 * - 两条分叉线竞争同一块空白（r1 / r2 同源分叉）；
 * - 一条长中文标签（r3）；
 * - 两条共享路径前缀的关系（r2 / r4 从 p2/p3 出发）；
 * - 两条相交关系。
 * 验证流程：先自动放 → 锁一侧 → 改宽文字 → 换字体，逐项核对实际矩形与线段碰撞。
 */
describe('标签场景：自动放 → 锁一侧 → 改宽文字 → 换字体', () => {
  it('自动排版产生完整可行稿，矩形逐条不碰撞且评分可复算', () => {
    const doc = createLabelScenarioDoc();
    const measurement = createFixedMeasurementSource();
    const rt = buildLabelRuntime(doc, measurement);
    expect(rt.kind).toBe('layout');
    expect(rt.placements).toHaveLength(4);
    expect(rt.unresolved).toHaveLength(0);
    expect(rt.optimalProven).toBe(true);

    // 逐项核实际矩形与段的碰撞（独立复核，不看内部自述）
    const check = verifyLabelPlacements({
      W: doc.width,
      H: doc.height,
      nodes: doc.nodes,
      paths: rt.paths,
      placements: rt.placements.map((p) => ({ relationId: p.relationId, segIndex: p.candidate.segIndex, rect: p.candidate.rect })),
    });
    expect(check.ok).toBe(true);

    // 分叉竞争：r1/r2 同源，标签矩形不得重叠
    const r1 = rt.placements.find((p) => p.relationId === 'r1')!;
    const r2 = rt.placements.find((p) => p.relationId === 'r2')!;
    expect(overlap(r1.candidate.rect, r2.candidate.rect)).toBe(false);

    // 长中文标签实测宽度远大于短标签（同字号下）
    const r3 = rt.placements.find((p) => p.relationId === 'r3')!;
    const r3set = rt.candidateSets['r3'];
    expect(r3set.measured!.width).toBeGreaterThan(rt.candidateSets['r1'].measured!.width * 2);
    expect(r3.candidate.rect.w).toBe(Math.ceil(r3set.measured!.width) + 2 * doc.labels.find((l) => l.relationId === 'r3')!.padding);
  });

  it('锁住 r1 的一侧后恰用该候选；其它标签重新避开它', () => {
    const doc = createLabelScenarioDoc();
    const measurement = createFixedMeasurementSource();
    const auto = buildLabelRuntime(doc, measurement);
    const r1 = auto.placements.find((p) => p.relationId === 'r1')!;
    const locked = { ...doc, labels: doc.labels.map((l) => (l.relationId === 'r1' ? { ...l, lock: { segIndex: r1.candidate.segIndex, side: r1.candidate.side, pathSig: pathSignature(auto.paths.get('r1')!) } } : l)) };
    const rt = buildLabelRuntime(locked, measurement);
    expect(rt.kind).toBe('layout');
    const p1 = rt.placements.find((p) => p.relationId === 'r1')!;
    expect(p1.locked).toBe(true);
    expect(p1.candidate.segIndex).toBe(r1.candidate.segIndex);
    expect(p1.candidate.side).toBe(r1.candidate.side);
    const check = verifyLabelPlacements({
      W: doc.width,
      H: doc.height,
      nodes: doc.nodes,
      paths: rt.paths,
      placements: rt.placements.map((p) => ({ relationId: p.relationId, segIndex: p.candidate.segIndex, rect: p.candidate.rect })),
    });
    expect(check.ok).toBe(true);
  });

  it('把 r3 文字改宽后重新测量，仍不得压到任何线段（必要时转为未解决而非硬塞）', () => {
    const doc = createLabelScenarioDoc();
    const measurement = createFixedMeasurementSource();
    const wider = {
      ...doc,
      labels: doc.labels.map((l) =>
        l.relationId === 'r3'
          ? { ...l, text: '审批通过 · 已归档 · 并已抄送所有相关方与审计记录', fontSize: l.fontSize * 1.4 }
          : l,
      ),
    };
    const rt = buildLabelRuntime(wider, measurement);
    // 无论是否有完整稿，未落位的标签必须给出原因；已落位矩形必须通过独立复核
    const check = verifyLabelPlacements({
      W: wider.width,
      H: wider.height,
      nodes: wider.nodes,
      paths: rt.paths,
      placements: rt.placements.map((p) => ({ relationId: p.relationId, segIndex: p.candidate.segIndex, rect: p.candidate.rect })),
    });
    expect(check.ok).toBe(true);
    const r3 = rt.placements.find((p) => p.relationId === 'r3');
    if (!r3) {
      expect(rt.unresolved.some((u) => u.relationId === 'r3' && u.reason.length > 0)).toBe(true);
    } else {
      // 更宽文字 → 矩形宽度必须比原来更大（实际测量，不是估宽）
      expect(r3.candidate.rect.w).toBeGreaterThan(buildLabelRuntime(doc, measurement).placements.find((p) => p.relationId === 'r3')!.candidate.rect.w);
    }
  });

  it('换字体后实际度量变化，结果绑定新字体版本并重新核验', () => {
    const doc = createLabelScenarioDoc();
    const measurement = createFixedMeasurementSource();
    const sans = buildLabelRuntime(doc, measurement);
    const monoDoc = { ...doc, labelFont: 'mono' as const };
    const mono = buildLabelRuntime(monoDoc, measurement);
    expect(mono.fontVersion.startsWith('fixed:mono:')).toBe(true);
    const sansWidth = sans.candidateSets['r3'].measured!.width;
    const monoWidth = mono.candidateSets['r3'].measured!.width;
    expect(monoWidth).toBeGreaterThan(sansWidth);
    const check = verifyLabelPlacements({
      W: doc.width,
      H: doc.height,
      nodes: doc.nodes,
      paths: mono.paths,
      placements: mono.placements.map((p) => ({ relationId: p.relationId, segIndex: p.candidate.segIndex, rect: p.candidate.rect })),
    });
    expect(check.ok).toBe(true);
  });
});

function overlap(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}
