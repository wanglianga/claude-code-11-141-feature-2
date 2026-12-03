import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectStore } from './store';
import { PathEngine } from './pathEngine';
import { LabelEngine } from './labelEngine';
import { createFixedMeasurementSource } from '../geometry/labelMetrics';
import { docGeometryKey } from './docUtils';
import { pathSignature } from '../geometry/labelLayout';

/**
 * 标签引擎全链路：路径先行确认 → 标签自动排版 → 点击/锁点/改优先级 →
 * 拖动节点使旧候选失效 → 字体晚就绪后重新测量并重排（旧尺寸不得覆盖新文字）。
 */
async function bootEngine(): Promise<{
  store: ProjectStore;
  pathEngine: PathEngine;
  labelEngine: LabelEngine;
  measurement: ReturnType<typeof createFixedMeasurementSource>;
}> {
  const store = new ProjectStore();
  await store.init(async () => null); // 测试环境无 IndexedDB，直接使用种子工程
  const pathEngine = new PathEngine(store);
  pathEngine.start();
  const measurement = createFixedMeasurementSource();
  const labelEngine = new LabelEngine(store, measurement, { maxNodes: 200000, maxMs: 500 });
  labelEngine.start();
  return { store, pathEngine, labelEngine, measurement };
}

describe('标签排版引擎', () => {
  let cleanup: Array<() => void> = [];
  afterEach(() => {
    cleanup.forEach((fn) => fn());
    cleanup = [];
  });

  it('种子工程的“通过”标签被自动放好，评分可复算且标记最优', async () => {
    const { store, pathEngine, labelEngine } = await bootEngine();
    cleanup.push(() => pathEngine.dispose(), () => labelEngine.dispose());

    await vi.waitFor(
      () => {
        const rt = store.labelRuntime;
        expect(rt?.result?.kind).toBe('layout');
        expect(rt?.result?.placements.length).toBe(1);
        expect(rt?.stale).toBe(false);
      },
      { timeout: 8000, interval: 20 },
    );
    const result = store.labelRuntime!.result!;
    const placement = result.placements[0];
    expect(placement.relationId).toBe('r1');
    expect(placement.locked).toBe(false);
    // 评分 = priority × 曼哈顿距离
    const label = store.labelOf('r1');
    const dist = Math.abs(placement.candidate.center.x - label.anchor.x) + Math.abs(placement.candidate.center.y - label.anchor.y);
    expect(result.score).toBe(label.priority * dist);
    expect(result.optimalProven).toBe(true);
    expect(result.work.method).toBe('conflict-bitset');
  });

  it('锁定候选后重排恰用该候选；优先级改变会复用候选几何重新评分', async () => {
    const { store, pathEngine, labelEngine } = await bootEngine();
    cleanup.push(() => pathEngine.dispose(), () => labelEngine.dispose());

    await vi.waitFor(
      () => expect(store.labelRuntime?.result?.kind).toBe('layout'),
      { timeout: 8000, interval: 20 },
    );
    const before = store.labelRuntime!.result!;
    const cand = before.candidateSets['r1'].candidates[0];
    const rt = store.runtimes['r1'];
    expect(rt?.path).toBeDefined();
    expect(store.lockLabelTo('r1', cand.segIndex, cand.side)).toBe(true);

    await vi.waitFor(
      () => {
        const result = store.labelRuntime?.result;
        expect(result?.placements[0]?.candidate.segIndex).toBe(cand.segIndex);
        expect(result?.placements[0]?.candidate.side).toBe(cand.side);
        expect(result?.placements[0]?.locked).toBe(true);
        expect(store.labelRuntime?.stale).toBe(false);
      },
      { timeout: 8000, interval: 20 },
    );
    const geoKeyBefore = store.labelRuntime!.result!.geometry.geometryKey;

    // 改优先级（锚点不变）：候选几何键应保持不变并被复用
    store.commitLabel('r1', { priority: 4 });
    await vi.waitFor(
      () => {
        const result = store.labelRuntime?.result;
        expect(result?.geometry.geometryKey).toBe(geoKeyBefore);
        expect(result?.placements[0]?.locked).toBe(true);
      },
      { timeout: 8000, interval: 20 },
    );
    expect(store.labelRuntime!.result!.work.reusedGeometry).toBe(true);
  });

  it('拖动节点使路径版本变化：旧标签候选与锁定失效，重算后重新落位', async () => {
    const { store, pathEngine, labelEngine } = await bootEngine();
    cleanup.push(() => pathEngine.dispose(), () => labelEngine.dispose());

    await vi.waitFor(
      () => expect(store.labelRuntime?.result?.kind).toBe('layout'),
      { timeout: 8000, interval: 20 },
    );
    const oldPlacement = store.labelRuntime!.result!.placements[0];
    const oldPathSig = pathSignature(store.runtimes['r1']!.path!.points);
    // 锁定旧候选
    store.lockLabelTo('r1', oldPlacement.candidate.segIndex, oldPlacement.candidate.side);

    // 拖动中间挡板 n4
    store.beginDrag('node', 'n4');
    expect(store.dragNodeTo('n4', 42, 12)).toBe(true);
    store.endDrag();

    await vi.waitFor(
      () => {
        const rt = store.runtimes['r1'];
        expect(rt?.settledKey).toBe(docGeometryKey(store.doc));
        expect(rt?.stale).toBe(false);
      },
      { timeout: 8000, interval: 20 },
    );
    // 路径已变化 → 旧锁签名失效，被引擎放弃（不会把旧候选编号套到新线）
    await vi.waitFor(
      () => {
        const result = store.labelRuntime?.result;
        expect(result?.kind).toBe('layout');
        expect(store.labelRuntime?.stale).toBe(false);
      },
      { timeout: 8000, interval: 20 },
    );
    const notes = store.labelRuntime!.result!.lockNotes;
    expect(notes.some((n) => n.includes('已过期'))).toBe(true);
    const newPathSig = pathSignature(store.runtimes['r1']!.path!.points);
    expect(newPathSig).not.toBe(oldPathSig);
    // 旧锁记录的路径签名已不等于当前路径 → 引擎拒绝沿用该候选（不会套用旧编号）；
    // 若拖动涉及该关系端点节点，锁还会在文档层被直接清除
    const lock = store.labelOf('r1').lock;
    if (lock) {
      expect(lock.pathSig).toBe(oldPathSig); // 仍是旧锁，但签名证明它不能用于新路径
      expect(store.labelRuntime!.result!.placements[0].locked).toBe(false);
    }
    // 重排后选择的候选属于新路径（候选 id 内嵌新签名）
    expect(store.labelRuntime!.result!.placements[0].candidate.id).toContain(newPathSig);
  });

  it('取消标签搜索：被取消轮次结果作废；取消后可显式重新排版', async () => {
    const store = new ProjectStore();
    await store.init(async () => null);
    const pathEngine = new PathEngine(store);
    pathEngine.start();
    const labelEngine = new LabelEngine(store, createFixedMeasurementSource());
    cleanup.push(() => pathEngine.dispose(), () => labelEngine.dispose());
    labelEngine.start();
    // 等首轮完整排版提交
    await vi.waitFor(
      () => {
        expect(store.labelRuntime?.phase).toBe('confirmed');
        expect(store.labelRuntime?.result?.kind).toBe('layout');
      },
      { timeout: 8000, interval: 20 },
    );
    // 取消：在途/已提交的结论一律作废，回到求解中，导出被拦截
    labelEngine.cancel();
    expect(store.labelRuntime?.phase).toBe('solving');
    expect(store.exportSvg()).toBe(false);

    // 显式重新排版 → 新一轮完整排版（新输入键），而不是沿用被取消结论
    labelEngine.requestLayout();
    await vi.waitFor(
      () => {
        const result = store.labelRuntime?.result;
        expect(result?.kind).toBe('layout');
        expect(store.labelRuntime?.phase).toBe('confirmed');
        expect(store.labelRuntime?.stale).toBe(false);
      },
      { timeout: 8000, interval: 20 },
    );
    expect(store.labelRuntime!.result!.placements[0].relationId).toBe('r1');
    // 取消不会清除文档中的标签模型；重新排版使用同一输入集合重新计算
    expect(store.labelRuntime!.result!.kind).toBe('layout');
  });

  it('字体晚就绪：未就绪期间不给结论，就绪后重新测量并重排', async () => {
    const store = new ProjectStore();
    await store.init(async () => null);
    const measurement = createFixedMeasurementSource({ ready: false });
    const pathEngine = new PathEngine(store);
    pathEngine.start();
    const labelEngine = new LabelEngine(store, measurement, { maxNodes: 200000, maxMs: 500 });
    cleanup.push(() => pathEngine.dispose(), () => labelEngine.dispose());
    labelEngine.start();

    // 路径很快确认，但字体未就绪 → 标签不得给出排版结论
    await vi.waitFor(
      () => expect(store.runtimes['r1']?.phase).toBe('confirmed'),
      { timeout: 8000, interval: 20 },
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(store.labelRuntime?.phase).toBe('solving');
    expect(store.labelRuntime?.result).toBeUndefined();

    // 字体就绪 → 重新测量并排版
    measurement.setReady(true);
    await vi.waitFor(
      () => {
        expect(store.labelRuntime?.result?.kind).toBe('layout');
        expect(store.labelRuntime?.stale).toBe(false);
      },
      { timeout: 8000, interval: 20 },
    );
    expect(store.labelRuntime!.result!.placements).toHaveLength(1);
  });

  it('旧异步尺寸不得覆盖新文字：改字/换代期间晚到的旧结果被丢弃，最终按最新文字重新测量', async () => {
    const { store, pathEngine, labelEngine, measurement } = await bootEngine();
    cleanup.push(() => pathEngine.dispose(), () => labelEngine.dispose());

    await vi.waitFor(
      () => expect(store.labelRuntime?.result?.kind).toBe('layout'),
      { timeout: 8000, interval: 20 },
    );
    // 连续快速改文字 → 字体换代 → 改字体，制造多轮在途排版
    store.commitLabel('r1', { text: '通过并通过并通过' });
    measurement.bumpEpoch();
    store.commitLabel('r1', { text: '退回' });
    measurement.bumpEpoch();

    await vi.waitFor(
      () => {
        const result = store.labelRuntime?.result;
        expect(result?.kind).toBe('layout');
        expect(store.labelRuntime?.stale).toBe(false);
        expect(result?.candidateSets['r1'].measured).not.toBeNull();
      },
      { timeout: 8000, interval: 20 },
    );
    const final = store.labelRuntime!.result!;
    const finalVersion = final.fontVersion;
    // 最终字体版本必须是当前快照版本（旧轮次版本不得胜出）
    expect(finalVersion).toBe(measurement.currentVersion(store.doc.labelFont));
    // 最终的字宽必须对应“退回”（而更长的旧文字“通过并通过并通过”若被晚到覆盖会明显更宽）
    const widthOf = (t: string) => {
      const s = measurement.snapshot('sans');
      return s.measure(t, store.labelOf('r1').fontSize)!.width;
    };
    expect(final.candidateSets['r1'].measured!.width).toBeLessThan(widthOf('通过并通过并通过'));
    expect(final.candidateSets['r1'].measured!.width).toBeCloseTo(widthOf('退回'), 5);
  });

  it('换字体改变度量：旧排版结果不沿用，新结果使用新字体版本', async () => {
    const { store, pathEngine, labelEngine, measurement } = await bootEngine();
    cleanup.push(() => pathEngine.dispose(), () => labelEngine.dispose());

    await vi.waitFor(
      () => expect(store.labelRuntime?.result?.kind).toBe('layout'),
      { timeout: 8000, interval: 20 },
    );
    const beforeFont = store.labelRuntime!.result!.fontVersion;
    const beforeWidth = store.labelRuntime!.result!.candidateSets['r1'].measured!.width;
    store.setLabelFont('mono');
    await vi.waitFor(
      () => {
        const result = store.labelRuntime?.result;
        expect(result?.fontVersion?.startsWith('fixed:mono:')).toBe(true);
        expect(store.labelRuntime?.stale).toBe(false);
      },
      { timeout: 8000, interval: 20 },
    );
    expect(store.labelRuntime!.result!.fontVersion).not.toBe(beforeFont);
    // 等宽字体更宽 → 实测量必须变化
    const afterWidth = store.labelRuntime!.result!.candidateSets['r1'].measured!.width;
    expect(afterWidth).toBeGreaterThan(beforeWidth);
    void measurement;
  });
});
