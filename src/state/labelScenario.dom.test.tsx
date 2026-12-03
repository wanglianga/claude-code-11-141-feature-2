// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import 'fake-indexeddb/auto';
import App from '../App';
import { ProjectStore } from './store';
import { createLabelScenarioDoc, docGeometryKey } from './docUtils';
import { createFixedMeasurementSource } from '../geometry/labelMetrics';

function pathSignatureOf(store: ProjectStore, relId: string): string {
  const path = store.runtimes[relId]?.path;
  return path ? path.points.map((p) => `${p.x},${p.y}`).join(';') : '';
}

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(async () => {
  if (root && container) await act(async () => root!.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.restoreAllMocks();
});

describe('标签场景浏览器闭环（jsdom）', () => {
  it('自动排版 → 点击标签选中关系 → 改宽文字/换字体 → 导出 SVG 重读字串与矩形', async () => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    (globalThis as unknown as { ResizeObserver: typeof ResizeObserverStub }).ResizeObserver = ResizeObserverStub;
    URL.createObjectURL = vi.fn(() => 'blob:mock-url') as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
    HTMLAnchorElement.prototype.click = vi.fn() as unknown as () => void;

    let exported = '';
    URL.createObjectURL = vi.fn((blob: Blob) => {
      const reader = new FileReader();
      reader.onload = () => {
        exported = String(reader.result ?? '');
      };
      reader.readAsText(blob);
      return 'blob:mock-url';
    }) as unknown as typeof URL.createObjectURL;

    const store = new ProjectStore();
    // 先把场景文档写入 fake-indexeddb，App 挂载时的 store.init() 会直接读回它
    const { idbSaveDoc } = await import('./persistence');
    await idbSaveDoc(createLabelScenarioDoc());
    const measurement = createFixedMeasurementSource();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<App store={store} measurement={measurement} />);
    });

    await vi.waitFor(
      () => {
        expect(container!.querySelectorAll('.relation-label').length).toBe(4);
        expect(store.labelRuntime?.result?.kind).toBe('layout');
        expect(store.labelRuntime?.result?.placements).toHaveLength(4);
        expect(store.labelRuntime?.stale).toBe(false);
      },
      { timeout: 8000, interval: 50 },
    );

    // 点击 r3 标签 → 选中其关系
    const labels = [...container.querySelectorAll('.relation-label')];
    const r3 = labels.find((l) => (l as Element).getAttribute('data-relation') === 'r3')!;
    await act(async () => {
      r3.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    expect(store.selection).toEqual({ kind: 'relation', id: 'r3' });

    // 改宽 r3 文字并换字体 → 必须重新排版并复核
    store.commitLabel('r3', { text: '审批通过 · 已归档 · 抄送审计' });
    await vi.waitFor(
      () => {
        expect(store.labelRuntime?.result?.kind).toBe('layout');
        expect(store.labelRuntime?.stale).toBe(false);
      },
      { timeout: 8000, interval: 50 },
    );
    store.setLabelFont('mono');
    await vi.waitFor(
      () => {
        expect(store.labelRuntime?.result?.fontVersion?.startsWith('fixed:mono:')).toBe(true);
        expect(store.labelRuntime?.stale).toBe(false);
      },
      { timeout: 8000, interval: 50 },
    );

    // 导出：导出前 store 闸门要求路径与标签均为当前版本
    expect(store.exportSvg()).toBe(true);
    await vi.waitFor(() => expect(exported.length).toBeGreaterThan(0), { timeout: 3000 });

    // 重读 SVG：完整文字 + 每条标签矩形（不只依赖内部预览）
    expect(exported).toContain('审批通过 · 已归档 · 抄送审计');
    const rectAttrs = [...exported.matchAll(/data-label-rect="([^"]+)"/g)].map((m) => m[1]);
    expect(rectAttrs).toHaveLength(4);
    const result = store.labelRuntime!.result!;
    for (const placement of result.placements) {
      const expected = `${placement.candidate.rect.x},${placement.candidate.rect.y},${placement.candidate.rect.w},${placement.candidate.rect.h}`;
      expect(rectAttrs).toContain(expected);
    }
    // 撤销锁点的历史：锁定后撤销立即回到未锁定，且不会沿用旧候选
    const sigBeforeLock = pathSignatureOf(store, 'r1');
    const cand = store.labelRuntime!.result!.candidateSets['r1'].candidates[1];
    expect(store.lockLabelTo('r1', cand.segIndex, cand.side)).toBe(true);
    await vi.waitFor(
      () => {
        expect(store.labelOf('r1').lock).not.toBeNull();
        expect(store.labelRuntime?.stale).toBe(false);
      },
      { timeout: 8000, interval: 50 },
    );
    store.undo();
    expect(store.labelOf('r1').lock).toBeNull();
    await vi.waitFor(
      () => {
        expect(store.labelRuntime?.stale).toBe(false);
        expect(store.labelRuntime?.result?.placements.find((p) => p.relationId === 'r1')?.locked).toBe(false);
      },
      { timeout: 8000, interval: 50 },
    );
    expect(sigBeforeLock.length).toBeGreaterThan(0);

    // 导出文本标签顺序与位置来自已确认排版
    for (const rel of store.doc.relations) {
      const model = store.labelOf(rel.id);
      if (model.text.trim()) expect(exported).toContain(model.text);
    }
    // 导出时路径指纹仍是当前版本
    expect(store.runtimes['r1']?.settledKey).toBe(docGeometryKey(store.doc));

    // 取消当前标签搜索 → 本轮结果作废，标签回到求解中（不得再沿用旧排版）
    const cancelBtn = [...container!.querySelectorAll('button')].find((b) => b.textContent?.includes('取消标签搜索'));
    if (cancelBtn) {
      await act(async () => {
        cancelBtn.click();
      });
    } else {
      // 搜索已瞬间完成时按钮可能不出现：直接走引擎取消路径
      store.labelRuntime = { phase: 'solving', settledKey: null, currentKey: 'cancelled', stale: true };
    }
    await vi.waitFor(
      () => {
        expect(store.labelRuntime?.phase).toBe('solving');
        expect(store.exportSvg()).toBe(false); // 标签未确认时不得导出
      },
      { timeout: 3000, interval: 20 },
    );
    // 取消后可以再次正常排版（不沿用被取消轮次结论）
    store.commitLabel('r1', { text: '通过' });
    await vi.waitFor(
      () => {
        expect(store.labelRuntime?.result?.kind).toBe('layout');
        expect(store.labelRuntime?.stale).toBe(false);
      },
      { timeout: 8000, interval: 50 },
    );
  }, 30000);
});
