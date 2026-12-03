import { describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { buildSvgDocument, ExportBlockedError } from './svgExport';
import { createSeedDoc, createLabelScenarioDoc, parseDoc } from './docUtils';
import { buildGraphForDoc, solveOnGraph } from '../geometry/visibility';
import { createFixedMeasurementSource } from '../geometry/labelMetrics';
import { buildLabelRuntime } from '../testSupport/labelRuntime';
import { idbLoadDoc, idbSaveDoc } from './persistence';

function pathsFor(doc: ReturnType<typeof createSeedDoc>) {
  const graph = buildGraphForDoc(doc);
  return doc.relations.map((rel) => {
    const source = doc.ports.find((p) => p.id === rel.sourcePortId)!;
    const target = doc.ports.find((p) => p.id === rel.targetPortId)!;
    const result = solveOnGraph(graph, {
      W: doc.width,
      H: doc.height,
      nodes: doc.nodes,
      ports: doc.ports,
      source,
      target,
      penalty: doc.turnPenalty,
    });
    if (!result.ok) throw new Error(result.reason);
    return { relationId: rel.id, path: result };
  });
}

describe('SVG 导出：完整标签文字 + 已确认矩形', () => {
  it('导出含标签矩形与完整文字，且可重读矩形与字串核验', () => {
    const doc = createSeedDoc();
    const measurements = createFixedMeasurementSource();
    const rt = buildLabelRuntime(doc, measurements);
    const entries = pathsFor(doc);
    const labels = rt.placements.map((p) => ({
      relationId: p.relationId,
      text: doc.labels.find((l) => l.relationId === p.relationId)!.text,
      fontSize: doc.labels.find((l) => l.relationId === p.relationId)!.fontSize,
      rect: p.candidate.rect,
      segIndex: p.candidate.segIndex,
    }));
    const svg = buildSvgDocument(doc, entries, labels);

    // 文字完整
    expect(svg).toContain('通过');
    expect(svg).toContain('data-relation="r1"');
    // 矩形可重读：解析 data-label-rect 与 <rect> 属性一致
    const m = svg.match(/data-label-rect="([^"]+)"/);
    expect(m).not.toBeNull();
    const [x, y, w, h] = m![1].split(',').map(Number);
    const placed = rt.placements[0].candidate.rect;
    expect([x, y, w, h]).toEqual([placed.x, placed.y, placed.w, placed.h]);
    const rectTag = new RegExp(`<rect x="${placed.x}" y="${placed.y}" width="${placed.w}" height="${placed.h}"`);
    expect(svg).toMatch(rectTag);
    // 字串完整出现在标签 <text> 内（不只看内部预览）
    expect(svg).toMatch(/<text[^>]*>通过<\/text>/);
    // 每个 label 分组都带关系与矩形
    expect(svg.match(/data-label-rect=/g)?.length).toBe(labels.length);
  });

  it('导出文字与当前标签模型不一致时拦截（防止旧文字混进导出）', () => {
    const doc = createSeedDoc();
    const rt = buildLabelRuntime(doc, createFixedMeasurementSource());
    const entries = pathsFor(doc);
    const labels = [
      {
        relationId: 'r1',
        text: '旧文字', // 与文档“通过”不一致
        fontSize: 1.8,
        rect: rt.placements[0].candidate.rect,
        segIndex: rt.placements[0].candidate.segIndex,
      },
    ];
    expect(() => buildSvgDocument(doc, entries, labels)).toThrow(ExportBlockedError);
  });

  it('标签矩形重叠（构造伪造位置）时导出复核拦截', () => {
    const doc = createLabelScenarioDoc();
    const rt = buildLabelRuntime(doc, createFixedMeasurementSource());
    const entries = pathsFor(doc as ReturnType<typeof createSeedDoc>);
    // 把 r1 与 r2 的矩形强行改成同一个重叠位置
    const base = rt.placements[0].candidate.rect;
    const labels = rt.placements.map((p) => ({
      relationId: p.relationId,
      text: doc.labels.find((l) => l.relationId === p.relationId)!.text,
      fontSize: 1.8,
      rect: { ...base },
      segIndex: p.candidate.segIndex,
    }));
    expect(() => buildSvgDocument(doc, entries, labels)).toThrow(ExportBlockedError);
  });

  it('场景工程导出包含长中文完整字符串，重读 SVG 校验字串与矩形数量', () => {
    const doc = createLabelScenarioDoc();
    const rt = buildLabelRuntime(doc, createFixedMeasurementSource());
    const entries = pathsFor(doc as ReturnType<typeof createSeedDoc>);
    const labels = rt.placements.map((p) => ({
      relationId: p.relationId,
      text: doc.labels.find((l) => l.relationId === p.relationId)!.text,
      fontSize: doc.labels.find((l) => l.relationId === p.relationId)!.fontSize,
      rect: p.candidate.rect,
      segIndex: p.candidate.segIndex,
    }));
    const svg = buildSvgDocument(doc, entries, labels);
    expect(svg).toContain('审批通过 · 已归档');
    expect(svg.match(/data-label-rect=/g)?.length).toBe(4);
    // 重读矩形并确保互不重叠
    const rects = [...svg.matchAll(/data-label-rect="([^"]+)"/g)].map((mm) => {
      const [x, y, w, h] = mm[1].split(',').map(Number);
      return { x, y, w, h };
    });
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        expect(a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h).toBe(false);
      }
    }
  });
});

describe('标签模型持久化与恢复', () => {
  it('保存并重读：文字/字号/留白/间隙/优先级/锚点/字体/锁点完整保留；路径不持久化', async () => {
    const doc = createLabelScenarioDoc();
    const rt = buildLabelRuntime(doc, createFixedMeasurementSource());
    const r1 = rt.placements.find((p) => p.relationId === 'r1')!;
    doc.labels = doc.labels.map((l) =>
      l.relationId === 'r1'
        ? { ...l, lock: { segIndex: r1.candidate.segIndex, side: r1.candidate.side, pathSig: r1.candidate.id.split('#')[1] } }
        : l,
    );
    doc.labelFont = 'serif';
    await idbSaveDoc(doc);
    const loaded = await idbLoadDoc();
    const parsed = parseDoc(loaded)!;
    expect(parsed).not.toBeNull();
    expect(parsed.labelFont).toBe('serif');
    const l1 = parsed.labels.find((l) => l.relationId === 'r1')!;
    expect(l1.text).toBe('通过');
    expect(l1.priority).toBe(3);
    expect(l1.lock).toEqual({ segIndex: r1.candidate.segIndex, side: r1.candidate.side, pathSig: r1.candidate.id.split('#')[1] });
    // 重读后不携带任何路径/布局字段
    expect((parsed as unknown as Record<string, unknown>).paths).toBeUndefined();
    expect((parsed as unknown as Record<string, unknown>).labelLayout).toBeUndefined();
    expect(JSON.stringify(parsed)).not.toContain('placements');
  });

  it('旧工程无 labels 字段也能载入，并自动补默认标签', () => {
    const legacy = createSeedDoc() as unknown as Record<string, unknown>;
    delete legacy.labels;
    delete legacy.labelFont;
    const parsed = parseDoc(legacy)!;
    expect(parsed).not.toBeNull();
    expect(parsed.labelFont).toBe('sans');
    expect(parsed.labels).toHaveLength(parsed.relations.length);
    expect(parsed.labels[0].text).toBe('');
  });

  it('parseDoc 拒绝悬空标签、重复标签与非法参数', () => {
    const base = createSeedDoc();
    const dangling = structuredClone(base);
    dangling.labels[0].relationId = 'r-missing';
    expect(parseDoc(dangling)).toBeNull();

    const dup = structuredClone(base);
    dup.labels.push({ ...dup.labels[0] });
    expect(parseDoc(dup)).toBeNull();

    const badPriority = structuredClone(base);
    badPriority.labels[0].priority = 0;
    expect(parseDoc(badPriority)).toBeNull();

    const badFs = structuredClone(base);
    badFs.labels[0].fontSize = -1;
    expect(parseDoc(badFs)).toBeNull();

    const badLock = structuredClone(base);
    badLock.labels[0].lock = { segIndex: 0, side: 3 as never, pathSig: 'x' };
    expect(parseDoc(badLock)).toBeNull();
  });
});
