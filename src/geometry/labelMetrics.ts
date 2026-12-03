/**
 * 关系标签的实际字体测量。
 *
 * 标签矩形绝不按“字数 × 估算字宽”推导，而是把完整文字交给浏览器实际字体
 * （Canvas 2D measureText）测量原始墨迹宽高；排版层再把宽高向上取整并加
 * 两侧留白。字体未就绪时快照标记 ready=false，调用方不得使用任何近似尺寸，
 * 必须等字体 ready 后重新测量、重新生成候选并重新核验。
 *
 * `version` 在“字体族 / 就绪状态 / 测量世代”任一变化时改变，排版结果绑定该版本，
 * 旧异步测量结果不得覆盖新版本。
 */
import { LABEL_FONT_STACKS, LabelFontFamily } from '../types';

/** 单段文字在某字号下的原始墨迹尺寸（模型单位） */
export interface TextExtent {
  width: number;
  height: number;
  ascent: number;
  descent: number;
}

/** 某一字体族在某一时刻的测量快照（不可变） */
export interface MeasurementSnapshot {
  family: LabelFontFamily;
  /** 字体族 + 就绪状态 + 世代；任一变化都必须重新排版 */
  version: string;
  ready: boolean;
  /** 字体未就绪时返回 null，禁止调用方使用估算值 */
  measure(text: string, fontSize: number): TextExtent | null;
}

export interface MeasurementSource {
  /** 获取当前字体族的测量快照（字体就绪状态变化时 version 变化） */
  snapshot(family: LabelFontFamily): MeasurementSnapshot;
  /** 字体就绪/测量世代变化时通知（换字体晚就绪、webfont 加载完成等） */
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

/** 当前环境无法做真实字体测量时的快照：永远不 ready，且 measure 返回 null */
export class UnavailableMeasurementSource implements MeasurementSource {
  snapshot(family: LabelFontFamily): MeasurementSnapshot {
    const version = `unavailable:${family}`;
    return {
      family,
      version,
      ready: false,
      measure: () => null,
    };
  }
  subscribe(): () => void {
    return () => {};
  }
  dispose(): void {}
}

/**
 * 浏览器字体测量：用隐藏 Canvas 2D 实际测量声明字体栈下的文字。
 * 首次构造时异步加载各字体族；加载完成后世代 +1 并通知订阅者。
 */
export class BrowserMeasurementSource implements MeasurementSource {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private ready = false;
  private epoch = 0;
  private listeners = new Set<() => void>();
  private cache = new Map<string, TextExtent>();
  private loadedFamilies = new Set<LabelFontFamily>();
  private fontsListener: (() => void) | null = null;
  private disposed = false;

  constructor(private readonly families: LabelFontFamily[] = ['sans', 'serif', 'mono']) {
    if (typeof document !== 'undefined') {
      try {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (ctx) {
          this.canvas = canvas;
          this.ctx = ctx;
          this.canvas.width = 8;
          this.canvas.height = 8;
        }
      } catch {
        this.ctx = null;
      }
    }
    void this.init();
  }

  private get fonts(): FontFaceSet | null {
    if (typeof document === 'undefined' || !('fonts' in document)) return null;
    return (document as Document & { fonts?: FontFaceSet }).fonts ?? null;
  }

  private async init(): Promise<void> {
    const fonts = this.fonts;
    if (!fonts || this.disposed) {
      // 无 FontFaceSet（如 jsdom）时保持未就绪，由调用方决定注入测量来源
      return;
    }
    try {
      const specs = this.families.map((f) => `16px ${LABEL_FONT_STACKS[f]}`);
      await Promise.all(specs.map((s) => fonts.load(s)));
      if (this.disposed) return;
      this.families.forEach((f) => this.loadedFamilies.add(f));
      this.ready = this.ctx !== null;
      this.bumpEpoch();
      const listener = () => {
        if (this.disposed) return;
        // 新字体加载完成：旧测量全部作废，世代 +1 并通知重新核验
        this.ready = this.ctx !== null && fonts.check(`16px ${LABEL_FONT_STACKS.sans}`);
        this.bumpEpoch();
      };
      this.fontsListener = listener;
      fonts.addEventListener?.('loadingdone', listener);
    } catch {
      this.ready = false;
    }
  }

  private bumpEpoch(): void {
    this.epoch += 1;
    this.cache.clear();
    for (const fn of this.listeners) fn();
  }

  snapshot(family: LabelFontFamily): MeasurementSnapshot {
    const version = `${family}|${this.ready ? 'ready' : 'pending'}|${this.epoch}`;
    if (!this.ready || !this.ctx) {
      return { family, version, ready: false, measure: () => null };
    }
    return {
      family,
      version,
      ready: true,
      measure: (text: string, fontSize: number) => this.measure(family, text, fontSize, version),
    };
  }

  private measure(
    family: LabelFontFamily,
    text: string,
    fontSize: number,
    version: string,
  ): TextExtent {
    const cacheKey = `${version}|${fontSize}|${text}`;
    const hit = this.cache.get(cacheKey);
    if (hit) return hit;
    const ctx = this.ctx!;
    ctx.font = `${fontSize}px ${LABEL_FONT_STACKS[family]}`;
    const m = ctx.measureText(text);
    const ascent =
      typeof m.actualBoundingBoxAscent === 'number' && m.actualBoundingBoxAscent > 0
        ? m.actualBoundingBoxAscent
        : fontSize * 0.82;
    const descent =
      typeof m.actualBoundingBoxDescent === 'number' && m.actualBoundingBoxDescent > 0
        ? m.actualBoundingBoxDescent
        : fontSize * 0.24;
    const extent: TextExtent = {
      width: Math.max(0, m.width),
      height: ascent + descent,
      ascent,
      descent,
    };
    this.cache.set(cacheKey, extent);
    return extent;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    this.disposed = true;
    if (this.fonts && this.fontsListener) {
      this.fonts.removeEventListener?.('loadingdone', this.fontsListener);
    }
    this.listeners.clear();
    this.cache.clear();
    this.ctx = null;
    this.canvas = null;
  }
}

/**
 * 测试/无浏览器环境用的确定性测量器：宽度由度量函数按字体族给出，
 * 仍走“测量→向上取整→加留白”的完整流程，绝不按字符数跳过取整。
 * 支持 `setReady()` / `bumpEpoch()` 模拟字体晚就绪与换代，验证旧尺寸不得覆盖新文字。
 */
export interface FixedMeasurementOptions {
  /** 初始是否就绪（可模拟“字体晚就绪”） */
  ready?: boolean;
  /** 字体族字宽因子（默认 sans=1 / serif=0.97 / mono=1.12） */
  factors?: Partial<Record<LabelFontFamily, number>>;
}

/**
 * 测试/无浏览器环境用的确定性测量器：宽度由度量函数按字体族给出，
 * 仍走“测量→向上取整→加留白”的完整流程，绝不按字符数跳过取整。
 * 支持 `setReady()` / `bumpEpoch()` 模拟字体晚就绪与换代，验证旧尺寸不得覆盖新文字。
 */
export interface FixedMeasurementSource extends MeasurementSource {
  /** 切换就绪状态（如 webfont 加载完成）；version 变化并通知 */
  setReady(ready: boolean): void;
  /** 模拟字体度量换代（如换字体文件后度量微调）；version 变化并通知 */
  bumpEpoch(): void;
  /** 当前快照版本 */
  currentVersion(family: LabelFontFamily): string;
}

export function createFixedMeasurementSource(
  options: FixedMeasurementOptions = {},
  widthFn?: (text: string, fontSize: number, family: LabelFontFamily) => number,
): FixedMeasurementSource {
  const DEFAULT_FACTORS: Record<LabelFontFamily, number> = { sans: 1, serif: 0.97, mono: 1.12 };
  const factors: Record<LabelFontFamily, number> = { ...DEFAULT_FACTORS, ...options.factors };
  let ready = options.ready ?? true;
  let epoch = 1;
  const listeners = new Set<() => void>();
  const measureFn =
    widthFn ??
    ((text: string, fontSize: number, family: LabelFontFamily) => {
      let units = 0;
      for (const ch of text) {
        const code = ch.codePointAt(0) ?? 0;
        const cjk = code >= 0x2e80 && code <= 0xffef;
        units += cjk ? 1 : 0.58;
      }
      return units * fontSize * factors[family];
    });
  const notify = () => {
    for (const fn of listeners) fn();
  };
  return {
    snapshot(family: LabelFontFamily): MeasurementSnapshot {
      const version = `fixed:${family}:${ready ? 'ready' : 'pending'}:${epoch}`;
      if (!ready) return { family, version, ready: false, measure: () => null };
      return {
        family,
        version,
        ready: true,
        measure: (text: string, fontSize: number) => {
          const width = measureFn(text, fontSize, family);
          return {
            width,
            height: fontSize * 1.06,
            ascent: fontSize * 0.82,
            descent: fontSize * 0.24,
          };
        },
      };
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setReady(next: boolean) {
      ready = next;
      epoch += 1;
      notify();
    },
    bumpEpoch() {
      epoch += 1;
      notify();
    },
    currentVersion(family: LabelFontFamily) {
      return `fixed:${family}:${ready ? 'ready' : 'pending'}:${epoch}`;
    },
    dispose() {
      listeners.clear();
    },
  };
}

/** 兼容旧签名：直接给出字宽函数（默认就绪） */
export function fixedWidthMeasure(
  widthFn: (text: string, fontSize: number, family: LabelFontFamily) => number,
): FixedMeasurementSource {
  return createFixedMeasurementSource({}, widthFn);
}
