/**
 * 独立 SVG 导出：输入为当前文档与“已确认且绑定当前版本”的求解路径。
 * 导出前由 store 保证所有关系都有合法确认路径；本模块再次逐条复核，
 * 绝不把待重算/无解/旧版本路径写入 SVG，也不画任何穿框兜底线。
 * 关系标签同样只导出“已确认排版”的完整文字与矩形，并重新核验矩形合法性。
 */
import { LABEL_FONT_STACKS, ProjectDoc } from '../types';
import { verifyRouteLegality } from '../geometry/grid';
import { fitNodeTitle, titleHaloWidth } from '../geometry/textFit';
import { RouteSolution } from '../geometry/solver-types';
import { LabelRect, verifyLabelPlacements } from '../geometry/labelLayout';

export interface ExportPathEntry {
  relationId: string;
  path: RouteSolution;
}

/** 已确认的标签排版条目（文字、矩形、所属段） */
export interface ExportLabelEntry {
  relationId: string;
  text: string;
  fontSize: number;
  rect: LabelRect;
  segIndex: number;
}

export class ExportBlockedError extends Error {}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function pointsAttr(points: ReadonlyArray<{ x: number; y: number }>): string {
  return points.map((p) => `${p.x},${p.y}`).join(' ');
}

/** 标签矩形的可重读表示（供导出后校验矩形） */
export function rectAttr(rect: LabelRect): string {
  return `${rect.x},${rect.y},${rect.w},${rect.h}`;
}

/** 计算折线沿程中点（用于关系编号标签） */
function midpointAlong(points: ReadonlyArray<{ x: number; y: number }>): { x: number; y: number } {
  let total = 0;
  const segLens: number[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const len = Math.abs(points[i + 1].x - points[i].x) + Math.abs(points[i + 1].y - points[i].y);
    segLens.push(len);
    total += len;
  }
  let target = total / 2;
  for (let i = 0; i < segLens.length; i++) {
    if (target <= segLens[i] || i === segLens.length - 1) {
      const a = points[i];
      const b = points[i + 1];
      const t = segLens[i] === 0 ? 0 : Math.min(1, target / segLens[i]);
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    target -= segLens[i];
  }
  return points[0];
}

/**
 * 构建完整 SVG 字符串。scale 为导出像素相对模型单位的倍率（保证文字/箭头可读）。
 * 若任一路径未通过合法性复核，抛出 ExportBlockedError。
 * labels 为已确认排版条目；导出前再次核验其矩形合法性。
 */
export function buildSvgDocument(
  doc: ProjectDoc,
  entries: readonly ExportPathEntry[],
  labels: readonly ExportLabelEntry[] = [],
  scale = 4,
): string {
  const entryByRel = new Map(entries.map((e) => [e.relationId, e.path]));

  // 再次复核：文档中的每条关系都必须有与当前端口/节点一致的合法完整路径
  for (const rel of doc.relations) {
    const path = entryByRel.get(rel.id);
    const source = doc.ports.find((p) => p.id === rel.sourcePortId);
    const target = doc.ports.find((p) => p.id === rel.targetPortId);
    if (!path || !source || !target) {
      throw new ExportBlockedError(`关系 ${rel.id} 缺少已确认路径，不能导出`);
    }
    const check = verifyRouteLegality({
      points: path.points,
      source,
      target,
      nodes: doc.nodes,
      W: doc.width,
      H: doc.height,
    });
    if (!check.ok) {
      throw new ExportBlockedError(`关系 ${rel.id} 路径未通过合法性复核：${check.reason}`);
    }
  }

  // 标签复核：矩形必须合法（画布/节点/线段/互相重叠）；文字与文档中的标签模型一致
  if (labels.length > 0) {
    const paths = new Map(entries.map((e) => [e.relationId, e.path.points]));
    const check = verifyLabelPlacements({
      W: doc.width,
      H: doc.height,
      nodes: doc.nodes,
      paths,
      placements: labels.map((l) => ({ relationId: l.relationId, segIndex: l.segIndex, rect: l.rect })),
    });
    if (!check.ok) {
      throw new ExportBlockedError(`标签未通过合法性复核：${check.reasons.join('；')}`);
    }
    for (const l of labels) {
      const model = doc.labels.find((m) => m.relationId === l.relationId);
      if (!model || model.text !== l.text) {
        throw new ExportBlockedError(`关系 ${l.relationId} 的导出文字与当前标签模型不一致，不能导出`);
      }
    }
  }

  const W = doc.width;
  const H = doc.height;
  const out: string[] = [];
  out.push(
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W * scale}" height="${H * scale}" viewBox="0 0 ${W} ${H}" font-family="${escapeXml(LABEL_FONT_STACKS[doc.labelFont])}">`,
    `<title>${escapeXml(doc.name)}</title>`,
    `<defs>`,
    `<marker id="flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="2.6" markerHeight="2.6" orient="auto" markerUnits="userSpaceOnUse">`,
    `<path d="M0,0 L10,5 L0,10 Z" fill="#1d4ed8"/>`,
    `</marker>`,
    `<pattern id="flow-grid-minor" width="1" height="1" patternUnits="userSpaceOnUse">`,
    `<path d="M1 0 H0 V1" fill="none" stroke="#eef2f7" stroke-width="0.08"/>`,
    `</pattern>`,
    `<pattern id="flow-grid-major" width="10" height="10" patternUnits="userSpaceOnUse">`,
    `<rect width="10" height="10" fill="url(#flow-grid-minor)"/>`,
    `<path d="M10 0 H0 V10" fill="none" stroke="#dbe3ee" stroke-width="0.14"/>`,
    `</pattern>`,
    `</defs>`,
    `<rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>`,
    `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#flow-grid-major)"/>`,
    `<rect x="0.15" y="0.15" width="${W - 0.3}" height="${H - 0.3}" fill="none" stroke="#94a3b8" stroke-width="0.3"/>`,
  );

  // 关系路径（先画边，节点后画以盖住箭头尖端与端点）
  for (const rel of doc.relations) {
    const path = entryByRel.get(rel.id)!;
    out.push(
      `<polyline points="${pointsAttr(path.points)}" fill="none" stroke="#1d4ed8" stroke-width="0.5" ` +
        `stroke-linecap="round" stroke-linejoin="round" marker-end="url(#flow-arrow)" opacity="0.92"/>`,
    );
    const mid = midpointAlong(path.points);
    out.push(
      `<text x="${mid.x}" y="${mid.y - 0.9}" font-size="1.7" fill="#1e40af" text-anchor="middle" ` +
        `stroke="#ffffff" stroke-width="0.55" paint-order="stroke">${escapeXml(rel.id)}</text>`,
    );
  }

  // 关系文字标签：只画已确认排版的矩形与完整文字（水平排列）
  for (const l of labels) {
    out.push(
      `<g data-relation="${escapeXml(l.relationId)}" data-label-rect="${rectAttr(l.rect)}">`,
      `<rect x="${l.rect.x}" y="${l.rect.y}" width="${l.rect.w}" height="${l.rect.h}" rx="0.45" ry="0.45" ` +
        `fill="#ffffff" fill-opacity="0.94" stroke="#1d4ed8" stroke-width="0.22"/>`,
      `<text x="${l.rect.x + l.rect.w / 2}" y="${l.rect.y + l.rect.h / 2}" font-size="${l.fontSize}" ` +
        `fill="#1e40af" text-anchor="middle" dominant-baseline="central">${escapeXml(l.text)}</text>`,
      `</g>`,
    );
  }

  // 节点
  for (const n of doc.nodes) {
    const fit = fitNodeTitle(n.title, n.w, n.h);
    const titleTransform = fit.vertical ? ` transform="rotate(-90 ${n.x + n.w / 2} ${n.y + n.h / 2})"` : '';
    out.push(
      `<g>`,
      `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="0.9" ry="0.9" fill="#ffffff" stroke="#334155" stroke-width="0.45"/>`,
      `<text x="${n.x + 0.8}" y="${n.y + 1.9}" font-size="1.35" fill="#94a3b8">${escapeXml(n.id)}</text>`,
      `<text x="${n.x + n.w / 2}" y="${n.y + n.h / 2 + (fit.vertical ? 0 : 0.9)}" font-size="${fit.fontSize.toFixed(2)}" fill="#0f172a" ` +
        `text-anchor="middle" dominant-baseline="central" stroke="#ffffff" stroke-width="${titleHaloWidth(fit.fontSize).toFixed(2)}" paint-order="stroke"${titleTransform}>${escapeXml(n.title)}</text>`,
      `</g>`,
    );
  }

  // 端口（含朝外方向小刻线；已连接端口的固定短段已包含在路径中）
  for (const p of doc.ports) {
    const v = [{ dx: 1, dy: 0 }, { dx: 0, dy: 1 }, { dx: -1, dy: 0 }, { dx: 0, dy: -1 }][p.dir];
    out.push(
      `<line x1="${p.x}" y1="${p.y}" x2="${p.x + v.dx * 1.15}" y2="${p.y + v.dy * 1.15}" ` +
        `stroke="#0f172a" stroke-width="0.28" stroke-linecap="round"/>`,
      `<circle cx="${p.x}" cy="${p.y}" r="0.62" fill="#ffffff" stroke="#0f172a" stroke-width="0.32"/>`,
    );
  }

  out.push(`</svg>`);
  return out.join('\n');
}

/** 触发浏览器下载 */
export function downloadSvg(filename: string, svg: string): void {
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function safeFileName(name: string): string {
  return (
    name
      .trim()
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .slice(0, 40) || 'flow-project'
  );
}
