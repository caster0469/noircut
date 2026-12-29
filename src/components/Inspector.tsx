const INSPECTOR_SECTIONS = ['Transform', 'Text / Transcript', 'Audio', '3D Scene'];

export function Inspector() {
  return (
    <aside className="panel panel-right" aria-label="Inspector">
      <div className="panel-header">
        <span className="panel-title">Inspector</span>
      </div>

      <div className="panel-body">
        <div className="inspector-empty">
          <div className="inspector-placeholder-box">
            <p className="empty-heading">No selection</p>
            <p className="empty-hint">
              クリップを選択するとプロパティを表示
            </p>
          </div>

          <div className="inspector-sections">
            {INSPECTOR_SECTIONS.map((label) => (
              <div className="inspector-section-row" key={label}>
                <span>{label}</span>
                <span className="inspector-section-state">—</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </aside>
  );
}
