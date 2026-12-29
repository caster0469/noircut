import { FilmIcon, PlusIcon, UploadIcon } from './Icons';

export function MediaBin() {
  return (
    <aside className="panel panel-left" aria-label="Media Bin">
      <div className="panel-header">
        <span className="panel-title">Media Bin</span>
        <button
          type="button"
          className="icon-button"
          id="btn-media-import"
          title="Import media"
          aria-label="Import media"
        >
          <PlusIcon size={14} />
        </button>
      </div>

      <div className="panel-body">
        <div className="mediabin-empty">
          <FilmIcon size={20} className="mediabin-empty-icon" />
          <p className="empty-heading">No media assets</p>
          <p className="empty-hint">
            動画・音声・3Dアセットを追加してタイムラインへ配置
          </p>
          <button
            type="button"
            className="ghost-button"
            id="btn-media-dropzone-import"
          >
            <UploadIcon size={13} />
            <span>Import</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
