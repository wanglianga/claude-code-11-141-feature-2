/**
 * 流程图编排应用 —— 领域模型类型
 *
 * 坐标约定：整数网格，y 轴向下（与 SVG 一致）。
 * 画布为有限整数网格 [0, W] × [0, H]，所有模型坐标均为整数。
 * 节点是闭矩形 [x, x+w] × [y, y+h]，其边界同样不可被任何线段触碰。
 */

/** 方向编号：固定次序 E(0, +x) → S(1, +y) → W(2, -x) → N(3, -y) */
export type Dir = 0 | 1 | 2 | 3;

export interface DirVec {
  dx: number;
  dy: number;
  /** 单字母标识，用于固定次序与调试 */
  name: 'E' | 'S' | 'W' | 'N';
  /** 中文方位 */
  label: string;
}

/** 声明的固定搜索/平局次序：东、南、西、北 */
export const DIRS: readonly DirVec[] = [
  { dx: 1, dy: 0, name: 'E', label: '右' },
  { dx: 0, dy: 1, name: 'S', label: '下' },
  { dx: -1, dy: 0, name: 'W', label: '左' },
  { dx: 0, dy: -1, name: 'N', label: '上' },
];

export const DIR_ORDER: readonly Dir[] = [0, 1, 2, 3];

export function dirVec(d: Dir): DirVec {
  return DIRS[d];
}

/** 反方向（路线末端沿目标端口固定短段进入时使用） */
export function oppositeDir(d: Dir): Dir {
  return ((d + 2) % 4) as Dir;
}

export interface Pt {
  x: number;
  y: number;
}

/** 闭矩形节点：包含四条边界 */
export interface FlowNode {
  id: string;
  /** 稳定编号之外的用户标题 */
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 端口：位于某节点某条边的内部整数点（不是角点），
 * dir 为声明的朝外方向；从端口先沿 dir 走一格形成固定出线短段。
 */
export interface FlowPort {
  id: string;
  nodeId: string;
  x: number;
  y: number;
  dir: Dir;
}

/** 有向关系：从 sourcePort 的固定短段出发，到 targetPort 的固定短段进入 */
export interface FlowRelation {
  id: string;
  sourcePortId: string;
  targetPortId: string;
}

/** 标签字体族（实际测量时映射到浏览器的具体字体栈） */
export type LabelFontFamily = 'sans' | 'serif' | 'mono';

export const LABEL_FONT_STACKS: Record<LabelFontFamily, string> = {
  sans: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
  serif: "ui-serif, Georgia, 'Songti SC', 'SimSun', serif",
  mono: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace",
};

export const LABEL_FONT_LABELS: Record<LabelFontFamily, string> = {
  sans: '无衬线（默认）',
  serif: '衬线',
  mono: '等宽',
};

/**
 * 关系标签模型（题目“每条关系可有一条文字”）。
 *
 * 标签矩形由实际字体测量后向上取整并加四边留白得到；矩形中心限定在
 * 基础已确认路径的某个非零直段中点的两侧（水平段上/下、竖直段左/右），
 * 文字始终水平。priority 为正整数；anchor 为用户给的参考锚点。
 */
export interface RelationLabel {
  relationId: string;
  /** 完整文字（可为空：空文字表示该关系不显示标签） */
  text: string;
  /** 字号（模型单位，正数） */
  fontSize: number;
  /** 四边留白（模型单位，非负；矩形宽高向上取整后再加两侧留白） */
  padding: number;
  /** 标签矩形与所属线段的间隙（模型单位，非负） */
  gap: number;
  /** 正整数优先级 */
  priority: number;
  /** 用户给的参考锚点（评分 = priority × 候选中心到锚点的曼哈顿距离） */
  anchor: Pt;
  /** 用户锁定的离散候选；null 表示自动求解 */
  lock: LabelLock | null;
}

/**
 * 锁定的离散候选身份：段序号 + 侧（0 = 上/左，1 = 下/右）。
 * pathSig 记录锁定时该关系已确认路径的指纹，路径变化后锁自动失效，
 * 不会把旧候选编号套到新线上。
 */
export interface LabelLock {
  segIndex: number;
  side: 0 | 1;
  pathSig: string;
}

/** 工程文档（IndexedDB 中持久化的唯一内容；不持久化任何求解路径/标签布局） */
export interface ProjectDoc {
  name: string;
  width: number;
  height: number;
  /** 用户给定的非负整数转向罚值（每个转向附加代价） */
  turnPenalty: number;
  nodes: FlowNode[];
  ports: FlowPort[];
  relations: FlowRelation[];
  /** 关系标签模型；布局结果绝不持久化，重读时从确认路径重新生成候选 */
  labels: RelationLabel[];
  /** 标签全局字体族（换字体后必须重新测量并重新核验候选） */
  labelFont: LabelFontFamily;
}

export type SelectionKind = 'node' | 'port' | 'relation';

export interface Selection {
  kind: SelectionKind;
  id: string;
}

/** 视图变换（只影响屏幕呈现，绝不进入模型坐标与最优代价） */
export interface ViewState {
  zoom: number;
  tx: number;
  ty: number;
}

export const DEFAULT_DOC: ProjectDoc = {
  name: '未命名工程',
  width: 96,
  height: 60,
  turnPenalty: 3,
  nodes: [],
  ports: [],
  relations: [],
  labels: [],
  labelFont: 'sans',
};

/** 标签参数默认值（新建关系/迁移旧工程时使用） */
export const DEFAULT_LABEL_SETTINGS = {
  fontSize: 1.8,
  padding: 0.5,
  gap: 0.6,
  priority: 1,
} as const;

/** 新关系的默认参考锚点：取关系两端端口的中点 */
export function defaultLabelAnchor(source: Pt, target: Pt): Pt {
  return { x: Math.round((source.x + target.x) / 2), y: Math.round((source.y + target.y) / 2) };
}

/** 为一条关系构造默认标签模型 */
export function createDefaultLabel(relationId: string, source: Pt, target: Pt, text = ''): RelationLabel {
  return {
    relationId,
    text,
    fontSize: DEFAULT_LABEL_SETTINGS.fontSize,
    padding: DEFAULT_LABEL_SETTINGS.padding,
    gap: DEFAULT_LABEL_SETTINGS.gap,
    priority: DEFAULT_LABEL_SETTINGS.priority,
    anchor: defaultLabelAnchor(source, target),
    lock: null,
  };
}
