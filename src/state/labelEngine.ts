/**
 * 标签排版引擎：在“基础已确认路径 + 标签模型 + 实际字体测量”之上做整图排版。
 *
 * 版本与过期防护：
 * - 输入版本 = 路径几何（docGeometryKey）+ 已确认路径签名 + 标签模型（文字/字号/
 *   留白/间隙/优先级/锚点/锁点/字体族）+ 字体快照版本；
 * - 文档修订（拖动节点/端口）→ 路径先重解，路径确认后才可能触发标签重排；
 * - 字体晚就绪 → 快照版本改变 → 旧候选/旧结果一律作废，重新测量与重新核验；
 * - 每轮一个 epoch，旧轮结果即使晚到也整体丢弃；提交前再校验当前输入版本与
 *   独立合法性复核（verifyLabelPlacements），绝不把重叠/越界标签写回；
 * - 未解决标签与原因随结果一起保留，界面不把缺标签的图当合格。
 */
import { ProjectStore } from './store';
import { MeasurementSource, MeasurementSnapshot } from '../geometry/labelMetrics';
import {
  LabelLayoutResult,
  labelInputKey,
  layoutRelationLabels,
  pathSignature,
  verifyLabelPlacements,
} from '../geometry/labelLayout';
import { docGeometryKey, labelModelKey } from './docUtils';

export interface LabelEngineOptions {
  maxNodes?: number;
  maxMs?: number;
}

export class LabelEngine {
  private unsubscribe: () => void;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastRevision = -1;
  private disposed = false;
  private epoch = 0;
  private lastCommittedKey: string | null = null;
  /** 用户取消后暂停自动重排，直到显式 requestLayout 或文档/字体变化 */
  private cancelled = false;
  /** 上一轮可选复用的候选几何（改锁点/优先级时命中） */
  private geometryCache = null as ReturnType<typeof layoutRelationLabels>['geometry'] | null;
  private fontUnsub: () => void;

  constructor(
    private readonly store: ProjectStore,
    private readonly measurement: MeasurementSource,
    private readonly options: LabelEngineOptions = {},
  ) {
    this.unsubscribe = store.subscribe(() => {
      const revisionChanged = store.revision !== this.lastRevision;
      if (revisionChanged) {
        this.lastRevision = store.revision;
        // 文档/模型变化应自动重新排版（不因用户取消旧搜索而阻断新输入）
        this.cancelled = false;
        this.schedule();
        return;
      } else if (this.cancelled) {
        return;
      }
      // 去重：同一输入已在求解中，或已排版完成且未过期 → 不再重复调度
      const rt = store.labelRuntime;
      if (rt && rt.phase === 'solving' && rt.currentKey === this.quickKey()) return;
      if (rt && rt.settledKey !== null && !rt.stale && !this.inputChangedSinceSettled(rt.settledKey)) return;
      this.schedule();
    });
    // 字体就绪/世代变化：即使文档没改也必须重新测量并重新核验
    this.fontUnsub = measurement.subscribe(() => {
      this.cancelled = false; // 字体就绪/换代必须重新测量重排，取消不阻断
      this.schedule();
    });
  }

  /** 轻量输入键：与 run() 内计算规则一致，用于去重调度 */
  private quickKey(): string {
    const doc = this.store.doc;
    const measure = this.currentMeasure();
    if (!measure.ready) return `font-pending|${labelModelKey(doc)}`;
    const inputs = this.store.confirmedLabelInputs();
    return labelInputKey({
      W: doc.width,
      H: doc.height,
      nodes: doc.nodes,
      labels: doc.labels,
      pathSigs: inputs.pathSigs,
      fontVersion: measure.version,
      pathsReady: inputs.ready,
    });
  }

  /** 当前“输入是否已变化”的轻量判定：只比较路径就绪与模型/字体版本 */
  private inputChangedSinceSettled(settledKey: string): boolean {
    const store = this.store;
    const doc = store.doc;
    const measure = this.currentMeasure();
    const inputs = store.confirmedLabelInputs();
    const key = labelInputKey({
      W: doc.width,
      H: doc.height,
      nodes: doc.nodes,
      labels: doc.labels,
      pathSigs: inputs.pathSigs,
      fontVersion: measure.version,
      pathsReady: inputs.ready,
    });
    return key !== settledKey;
  }

  start(): void {
    this.lastRevision = this.store.revision;
    this.schedule();
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
    this.fontUnsub();
    if (this.timer) clearTimeout(this.timer);
  }

  /** 供应用/测试强制重排（如换字体后确保立即重核）；解除取消状态 */
  requestLayout(): void {
    this.cancelled = false;
    this.schedule();
  }

  /**
   * 取消当前在途搜索：使本轮 epoch 失效（晚到的结果整体丢弃），
   * 标签回退为“求解中”并可再次重排。绝不保留被取消轮次的候选/排版结论。
   */
  cancel(): void {
    this.cancelled = true;
    this.epoch += 1;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.store.markLabelRuntimeSolving(`cancelled|${labelModelKey(this.store.doc)}`);
    this.store.emit();
  }

  private schedule(): void {
    if (this.disposed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, 0);
  }

  private currentMeasure(): MeasurementSnapshot {
    return this.measurement.snapshot(this.store.doc.labelFont);
  }

  /** 标签排版输入是否已就绪：所有有文字的关系都必须有当前版本确认路径 */
  private prepare(): {
    inputKey: string;
    pathKey: string;
    pathSigs: Map<string, string>;
    ready: Map<string, boolean>;
    fontVersion: string;
  } | null {
    const store = this.store;
    const doc = store.doc;
    const measure = this.currentMeasure();
    if (!measure.ready) {
      return null; // 字体未就绪：不生成候选、不提交任何近似尺寸
    }
    const inputs = store.confirmedLabelInputs();
    const fontVersion = measure.version;
    const inputKey = labelInputKey({
      W: doc.width,
      H: doc.height,
      nodes: doc.nodes,
      labels: doc.labels,
      pathSigs: inputs.pathSigs,
      fontVersion,
      pathsReady: inputs.ready,
    });
    return {
      inputKey,
      pathKey: docGeometryKey(doc),
      pathSigs: inputs.pathSigs,
      ready: inputs.ready,
      fontVersion,
    };
  }

  private async run(): Promise<void> {
    if (this.disposed) return;
    // 即使字体暂未就绪，也放行“本轮之前已排好的结果”不予清除；prepare() 返回 null 时保持求解中
    const prepared = this.prepare();
    if (!prepared) {
      // 字体未就绪：明确告知，并确保运行时不会沿用旧尺寸宣布“已确认”；就绪后由字体订阅重排
      this.store.markLabelRuntimeSolving(`font-pending|${labelModelKey(this.store.doc)}`);
      return;
    }
    const { inputKey, pathKey, ready, fontVersion } = prepared;
    const doc = this.store.doc;
    const inputs = this.store.confirmedLabelInputs();

    // 有文字但路径未确认 → 先等路径引擎；仅标记求解中，不给出不完整结论
    const pendingPath = doc.labels.some((l) => l.text.trim() && !ready.get(l.relationId));
    this.store.markLabelRuntimeSolving(inputKey);
    if (pendingPath) {
      // 路径确认只是 store.emit()（不改 revision）；订阅回调见输入键变化后重新调度本引擎
      return;
    }

    const startEpoch = ++this.epoch;
    // 让出一个宏任务：这期间拖动/字体就绪可取代本轮回合
    await new Promise((r) => setTimeout(r, 0));
    if (this.disposed || startEpoch !== this.epoch) return;
    // 提交点二次版本守卫
    if (docGeometryKey(this.store.doc) !== pathKey) return;
    const measureNow = this.currentMeasure();
    if (!measureNow.ready || measureNow.version !== fontVersion) {
      // 字体在等待期间就绪/换代：本轮结果作废，重新调度
      this.schedule();
      return;
    }

    const result: LabelLayoutResult = layoutRelationLabels(
      {
        W: doc.width,
        H: doc.height,
        nodes: doc.nodes,
        labels: doc.labels,
        paths: inputs.paths,
        pathSigs: inputs.pathSigs,
        measure: measureNow,
        inputKey,
      },
      { maxNodes: this.options.maxNodes, maxMs: this.options.maxMs, reuse: this.geometryCache },
    );

    // 独立合法性复核：任何已选矩形都必须重新核验，故障则该标签转为未解决
    if (result.placements.length > 0) {
      const check = verifyLabelPlacements({
        W: doc.width,
        H: doc.height,
        nodes: doc.nodes,
        paths: inputs.paths,
        placements: result.placements.map((p) => ({
          relationId: p.relationId,
          segIndex: p.candidate.segIndex,
          rect: p.candidate.rect,
        })),
      });
      if (!check.ok) {
        result.kind = 'unresolved';
        result.optimalProven = false;
        for (const reason of check.reasons) {
          const id = reason.match(/关系 ([^ ]+) 标签/)?.[1];
          if (id && !result.unresolved.some((u) => u.relationId === id)) {
            result.unresolved.push({ relationId: id, reason });
          }
        }
        result.placements = result.placements.filter(
          (p) => !check.reasons.some((r) => r.includes(`关系 ${p.relationId} 标签`)),
        );
      }
    }

    this.geometryCache = result.geometry;
    this.lastCommittedKey = inputKey;
    this.store.commitLabelLayout(inputKey, pathKey, result, fontVersion);
  }

  /** 兼容：记录上一轮提交键（测试可读） */
  get committedKey(): string | null {
    return this.lastCommittedKey;
  }
}

export { pathSignature };
