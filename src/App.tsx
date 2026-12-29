import { Inspector } from './components/Inspector';
import { MediaBin } from './components/MediaBin';
import { PreviewMonitor } from './components/PreviewMonitor';
import { Timeline } from './components/Timeline';
import { TopBar } from './components/TopBar';

export function App() {
  return (
    <div className="app-shell">
      <TopBar projectName="Untitled Project" />

      <main className="workspace-upper">
        <MediaBin />
        <PreviewMonitor />
        <Inspector />
      </main>

      <Timeline />
    </div>
  );
}

export default App;
