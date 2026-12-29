import { ExportIcon, LogoMark } from './Icons';

interface TopBarProps {
  projectName: string;
}

export function TopBar({ projectName }: TopBarProps) {
  return (
    <header className="topbar">
      <div className="topbar-left">
        <span className="brand-mark">
          <LogoMark size={16} />
        </span>
        <span className="brand-name">NoirCut</span>
      </div>

      <div className="topbar-center" aria-label="Active project">
        <span className="project-name">{projectName}</span>
        <span className="project-ext">.noircut.json</span>
      </div>

      <div className="topbar-right">
        <button type="button" className="export-button" id="btn-export">
          <ExportIcon size={13} />
          <span>Export</span>
        </button>
      </div>
    </header>
  );
}
