import { LABEL_FONT_LABELS, LABEL_FONT_STACKS, LabelFontFamily } from '../types';
import { ProjectStore } from '../state/store';
import { useStore } from '../state/useStore';
import { DecimalCommit, NumberCommit, TextCommit } from './fields';

const FONTS: LabelFontFamily[] = ['sans', 'serif', 'mono'];

/** 标签排版面板：整图评分、搜索工作量、未解决标签与锁冲突，以及全局字体设置 */
export default function LabelPanel({ store }: { store: ProjectStore }) {
  useStore(store);
  const { doc } = store;
  const rt = store.labelRuntime;
  const result = rt?.result;

  if (doc.relations.length === 0) {
    return (
      <div className="panel-body">
        <p className="hint">还没有关系。建立关系后即可在「属性」页为每条关系填写标签文字、字号、留白、间隙与优先级。</p>
      </div>
    );
  }

  return (
    <div className="panel-body label-panel">
      <h3 className="inspect-heading">标签排版（整图自动）</h3>
      <p className="hint">
        每条关系可有一条文字。候选只取基础已确认路径每个非零直段中点两侧（水平段上/下、竖直段左/右），
        文字始终水平；矩形由实际字体测量宽高向上取整再加两侧留白。评分 = Σ 优先级 × 候选中心到参考锚点的曼哈顿距离。
      </p>

      <div className="label-setting-row">
        <label className="field-label">标签字体（换字体必须重新测量并重新核验）</label>
        <select
          className="field"
          value={doc.labelFont}
          onChange={(e) => store.setLabelFont(e.target.value as LabelFontFamily)}
          aria-label="标签字体"
        >
          {FONTS.map((f) => (
            <option key={f} value={f}>
              {LABEL_FONT_LABELS[f]}
            </option>
          ))}
        </select>
        <p className="hint mono" style={{ wordBreak: 'break-all' }}>{LABEL_FONT_STACKS[doc.labelFont]}</p>
      </div>

      <p className="hint">在画布左上勾选「显示全部标签候选」可查看虚线候选框并点击锁定；选中关系后画布也会显示该关系的候选。</p>

      {!result ? (
        <p className="status-line warn">↻ 标签排版进行中或等待路径确认…</p>
      ) : (
        <>
          <div className={`label-verdict ${result.kind === 'layout' ? 'ok' : 'warn'}`}>
            {result.kind === 'layout' ? (
              <>
                <b>完整可行稿</b>
                <span>评分 <b>{result.score}</b>{result.optimalProven ? ' · 搜索穷尽，可证明为这组离散候选的最优' : ' · 预算内最好可行稿（未证明最优）'}</span>
              </>
            ) : (
              <>
                <b>未取得完整排版</b>
                <span>存在未解决标签，画布不渲染漏掉的标签，也不能据此导出合格图</span>
              </>
            )}
            {rt?.stale && <span className="label-stale">结果已过期（路径/模型/字体变化），正在重排</span>}
          </div>

          <details className="metrics-details" open>
            <summary>搜索工作量与内部设计</summary>
            <ul className="metrics-list">
              <li>设计：<b>候选冲突位集 + 分支定界</b>，搜索时现场矩形相交复核（{result.work.method}）</li>
              <li>关系 {result.work.relationCount} · 有文字 {result.work.activeLabelCount} · 合法候选 {result.work.validCandidates}（拒绝 {result.work.rejectedCandidates}）</li>
              <li>预建冲突对 {result.work.conflictPairs} · 锁定 {result.work.lockedLabels}</li>
              <li>搜索节点 {result.work.nodesExplored}/{result.work.nodeBudget} · 界剪枝 {result.work.prunedByBound} · 冲突剪枝 {result.work.prunedByConflict}</li>
              <li>耗时 {result.work.elapsedMs.toFixed(1)} ms（预算 {result.work.timeBudgetMs} ms）· 穷尽 {result.work.exhausted ? '是' : '否'} · 复用候选几何 {result.work.reusedGeometry ? '是' : '否'}</li>
              <li>字体版本 <code>{result.fontVersion}</code></li>
            </ul>
          </details>

          {result.lockConflicts.length > 0 && (
            <div className="label-problems">
              <b>锁冲突（列出具体关系）</b>
              <ul>
                {result.lockConflicts.map((c, i) => (
                  <li key={i}><code>{c.relationId}</code> ↔ <code>{c.otherRelationId}</code>：{c.reason}</li>
                ))}
              </ul>
            </div>
          )}

          {result.lockNotes.length > 0 && (
            <div className="label-problems note">
              <b>锁点提示</b>
              <ul>
                {result.lockNotes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            </div>
          )}

          {result.unresolved.length > 0 && (
            <div className="label-problems">
              <b>未解决标签（{result.unresolved.length}）</b>
              <ul>
                {result.unresolved.map((u, i) => (
                  <li key={i}><code>{u.relationId}</code>：{u.reason}</li>
                ))}
              </ul>
            </div>
          )}

          <h3 className="inspect-heading">各关系标签</h3>
          <ul className="label-list">
            {doc.relations.map((rel) => {
              const label = store.labelOf(rel.id);
              const placement = result.placements.find((p) => p.relationId === rel.id);
              const set = result.candidateSets[rel.id];
              const unresolved = result.unresolved.find((u) => u.relationId === rel.id);
              return (
                <li key={rel.id} className="label-row">
                  <div className="label-row-head">
                    <code>{rel.id}</code>
                    <span className="label-text-preview">{label.text.trim() || '（无文字）'}</span>
                    {label.lock ? <span className="badge warn">已锁定</span> : <span className="badge muted">自动</span>}
                  </div>
                  {placement ? (
                    <div className="label-meta">
                      段 {placement.candidate.segIndex} / {placement.candidate.side === 0 ? '上·左' : '下·右'} ·
                      矩形 ({placement.candidate.rect.x.toFixed(1)},{placement.candidate.rect.y.toFixed(1)})
                      {placement.candidate.rect.w.toFixed(1)}×{placement.candidate.rect.h.toFixed(1)} · 评分 {placement.candidate.cost}
                    </div>
                  ) : (
                    <div className="label-meta err">{unresolved?.reason ?? '未落位'}</div>
                  )}
                  <div className="label-meta">
                    候选 {set?.candidates.length ?? 0} · 实测宽高 {set?.measured ? `${set.measured.width.toFixed(2)}×${set.measured.height.toFixed(2)}` : '字体未就绪'}
                    {set?.box ? ` → 矩形 ${set.box.w}×${set.box.h}` : ''}
                    {set && set.rejected.length > 0 ? ` · 拒绝 ${set.rejected.length}` : ''}
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="hint">
            在「属性」页选中关系可编辑文字/字号/留白/间隙/优先级/锚点，并锁定或释放候选；
            修改后同一批标签会复用已建好的候选冲突位集重新求解。
          </p>
        </>
      )}
    </div>
  );
}

/** 关系属性页中的标签编辑区（嵌在 RelationInspector） */
export function LabelEditor({ store, relationId }: { store: ProjectStore; relationId: string }) {
  useStore(store);
  const label = store.labelOf(relationId);
  const result = store.labelRuntime?.result;
  const set = result?.candidateSets[relationId];
  const placement = result?.placements.find((p) => p.relationId === relationId);
  const pathSig = (() => {
    const path = store.runtimes[relationId]?.path;
    return path ? path.points.map((p) => `${p.x},${p.y}`).join(';') : '';
  })();

  return (
    <div className="label-editor">
      <h3 className="inspect-heading">关系文字标签</h3>
      <label className="field-label">文字（留空 = 不显示标签；不缩字、不删文规避无候选）</label>
      <TextCommit
        key={`label-text-${relationId}-${label.text}`}
        value={label.text}
        ariaLabel="关系标签文字"
        onCommit={(v) => store.commitLabel(relationId, { text: v })}
      />

      <div className="row-2">
        <div>
          <label className="field-label">字号（&gt;0）</label>
          <DecimalCommit
            key={`label-fs-${relationId}-${label.fontSize}`}
            value={label.fontSize}
            step={0.1}
            min={0.1}
            max={64}
            ariaLabel="标签字号"
            onCommit={(v) => store.commitLabel(relationId, { fontSize: v })}
          />
        </div>
        <div>
          <label className="field-label">留白（四边，≥0）</label>
          <DecimalCommit
            key={`label-pad-${relationId}-${label.padding}`}
            value={label.padding}
            step={0.1}
            min={0}
            max={64}
            ariaLabel="标签留白"
            onCommit={(v) => store.commitLabel(relationId, { padding: v })}
          />
        </div>
      </div>
      <div className="row-2">
        <div>
          <label className="field-label">与线间隙（≥0）</label>
          <DecimalCommit
            key={`label-gap-${relationId}-${label.gap}`}
            value={label.gap}
            step={0.1}
            min={0}
            max={64}
            ariaLabel="标签与线间隙"
            onCommit={(v) => store.commitLabel(relationId, { gap: v })}
          />
        </div>
        <div>
          <label className="field-label">优先级（正整数）</label>
          <NumberCommit
            key={`label-pri-${relationId}-${label.priority}`}
            value={label.priority}
            step={1}
            min={1}
            max={10000}
            ariaLabel="标签优先级"
            onCommit={(v) => store.commitLabel(relationId, { priority: v })}
          />
        </div>
      </div>

      <label className="field-label">参考锚点（评分基准，模型坐标整数）</label>
      <div className="row-2">
        <div>
          <label className="field-label">锚点 X</label>
          <NumberCommit
            key={`label-ax-${relationId}-${label.anchor.x}`}
            value={label.anchor.x}
            step={1}
            ariaLabel="标签锚点 X"
            onCommit={(v) => store.commitLabel(relationId, { anchor: { x: v, y: label.anchor.y } })}
          />
        </div>
        <div>
          <label className="field-label">锚点 Y</label>
          <NumberCommit
            key={`label-ay-${relationId}-${label.anchor.y}`}
            value={label.anchor.y}
            step={1}
            ariaLabel="标签锚点 Y"
            onCommit={(v) => store.commitLabel(relationId, { anchor: { x: label.anchor.x, y: v } })}
          />
        </div>
      </div>

      {placement ? (
        <div className="label-meta">
          当前：段 {placement.candidate.segIndex} / {placement.candidate.side === 0 ? '上·左' : '下·右'}
          · 矩形 ({placement.candidate.rect.x.toFixed(1)},{placement.candidate.rect.y.toFixed(1)})
          {placement.candidate.rect.w.toFixed(1)}×{placement.candidate.rect.h.toFixed(1)} · 评分 {placement.candidate.cost}
          {placement.locked ? ' · 已锁定' : ''}
        </div>
      ) : (
        <div className="label-meta err">当前未落位（见「标签排版」页的未解决原因）</div>
      )}
      {set && (
        <p className="hint">
          合法候选 {set.candidates.length} 个{set.rejected.length > 0 ? `，被拒 ${set.rejected.length} 个` : ''}；
          {set.measured ? `实测 ${set.measured.width.toFixed(2)}×${set.measured.height.toFixed(2)} → 矩形 ${set.box!.w}×${set.box!.h}` : '字体未就绪，暂无候选'}
        </p>
      )}

      <div className="label-candidate-grid">
        {set?.candidates.map((c) => {
          const isCurrent = placement && placement.candidate.segIndex === c.segIndex && placement.candidate.side === c.side;
          return (
            <button
              key={c.id}
              className={`chip-btn small ${isCurrent ? 'active' : ''}`}
              title={`段 ${c.segIndex} / ${c.side === 0 ? '上·左' : '下·右'}，评分 ${c.cost}`}
              onClick={() => store.lockLabelTo(relationId, c.segIndex, c.side)}
            >
              段{c.segIndex} {c.side === 0 ? '上/左' : '下/右'} · {c.cost}
            </button>
          );
        })}
      </div>
      {label.lock ? (
        <button className="btn small block" onClick={() => store.unlockLabel(relationId)}>
          释放锁点（恢复自动排版）
        </button>
      ) : (
        <p className="hint">点击上方候选或画布虚线框即可锁定；路径变化后旧锁自动失效{pathSig ? '' : '（当前无确认路径）'}。</p>
      )}
    </div>
  );
}
