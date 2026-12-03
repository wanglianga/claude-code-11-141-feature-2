import { ProjectStore } from '../state/store';
import { useStore } from '../state/useStore';

export default function StatusBar({ store }: { store: ProjectStore }) {
  useStore(store);
  const { doc, view, cursorModel } = store;
  const summary = store.pathSummary();
  const labels = store.labelSummary();
  const lrt = store.labelRuntime;
  return (
    <footer className="statusbar">
      <span className="stat">
        画布 <b>{doc.width}×{doc.height}</b>
      </span>
      <span className="stat">
        节点 <b>{doc.nodes.length}</b> · 端口 <b>{doc.ports.length}</b> · 关系 <b>{doc.relations.length}</b>
      </span>
      <span className="stat path-summary">
        {summary.total === 0 ? (
          <span className="muted">暂无关系</span>
        ) : (
          <>
            <span className="dot ok" title="当前版本已确认">{summary.confirmed} 已确认</span>
            {summary.solving > 0 && <span className="dot warn">{summary.solving} 求解中</span>}
            {summary.stale > 0 && <span className="dot warn">{summary.stale} 待重算</span>}
            {summary.blocked > 0 && <span className="dot err">{summary.blocked} 阻断</span>}
          </>
        )}
      </span>
      <span className="stat label-summary">
        {labels.withText === 0 ? (
          <span className="muted">无文字标签</span>
        ) : labels.stale ? (
          <span className="muted">标签重排中…</span>
        ) : lrt?.result ? (
          <>
            <span className={labels.unresolved > 0 ? 'dot err' : 'dot ok'}>
              标签 {labels.placed}/{labels.withText}
            </span>
            {labels.unresolved > 0 && <span className="dot err">{labels.unresolved} 未解决</span>}
            {lrt.result.score !== null && (
              <span className="muted" title={lrt.result.optimalProven ? '搜索穷尽，可证明为离散候选最优' : '预算内最好可行稿，未证明最优'}>
                评分 <b>{lrt.result.score}</b>{lrt.result.optimalProven ? '·最优' : '·未证明'}
              </span>
            )}
          </>
        ) : (
          <span className="muted">标签排版待命</span>
        )}
      </span>
      <span className="spacer" />
      <span className="stat">缩放 <b>{Math.round(view.zoom * 100)}%</b></span>
      <span className="stat mono">坐标 {cursorModel ? `${cursorModel.x}, ${cursorModel.y}` : '—'}</span>
    </footer>
  );
}
