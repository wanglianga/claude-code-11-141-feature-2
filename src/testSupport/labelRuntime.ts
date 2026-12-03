/**
 * 测试工具：不依赖 React/store，基于文档几何直接求解全部路径并跑一次标签排版。
 * 仅用于测试；生产路径由 PathEngine + LabelEngine 驱动。
 */
import { ProjectDoc } from '../types';
import { buildGraphForDoc, solveOnGraph } from '../geometry/visibility';
import { layoutRelationLabels, pathSignature } from '../geometry/labelLayout';
import { MeasurementSource } from '../geometry/labelMetrics';

export interface LabelRuntimeResult {
  paths: Map<string, readonly { x: number; y: number }[]>;
  kind: string;
  placements: ReturnType<typeof layoutRelationLabels>['placements'];
  unresolved: ReturnType<typeof layoutRelationLabels>['unresolved'];
  lockConflicts: ReturnType<typeof layoutRelationLabels>['lockConflicts'];
  candidateSets: ReturnType<typeof layoutRelationLabels>['candidateSets'];
  optimalProven: boolean;
  score: number | null;
  fontVersion: string;
  work: ReturnType<typeof layoutRelationLabels>['work'];
  lockNotes: string[];
}

export function buildLabelRuntime(doc: ProjectDoc, measurement: MeasurementSource): LabelRuntimeResult {
  const graph = buildGraphForDoc(doc);
  const paths = new Map<string, readonly { x: number; y: number }[]>();
  const pathSigs = new Map<string, string>();
  const ready = new Map<string, boolean>();
  for (const rel of doc.relations) {
    const source = doc.ports.find((p) => p.id === rel.sourcePortId);
    const target = doc.ports.find((p) => p.id === rel.targetPortId);
    if (!source || !target) {
      ready.set(rel.id, false);
      continue;
    }
    const result = solveOnGraph(graph, {
      W: doc.width,
      H: doc.height,
      nodes: doc.nodes,
      ports: doc.ports,
      source,
      target,
      penalty: doc.turnPenalty,
    });
    if (!result.ok) {
      ready.set(rel.id, false);
      continue;
    }
    paths.set(rel.id, result.points);
    pathSigs.set(rel.id, pathSignature(result.points));
    ready.set(rel.id, true);
  }
  const measure = measurement.snapshot(doc.labelFont);
  const result = layoutRelationLabels(
    {
      W: doc.width,
      H: doc.height,
      nodes: doc.nodes,
      labels: doc.labels,
      paths,
      pathSigs,
      measure,
      inputKey: 'scenario',
    },
    { maxNodes: 400000, maxMs: 2000 },
  );
  return {
    paths,
    kind: result.kind,
    placements: result.placements,
    unresolved: result.unresolved,
    lockConflicts: result.lockConflicts,
    candidateSets: result.candidateSets,
    optimalProven: result.optimalProven,
    score: result.score,
    fontVersion: result.fontVersion,
    work: result.work,
    lockNotes: result.lockNotes,
  };
}
