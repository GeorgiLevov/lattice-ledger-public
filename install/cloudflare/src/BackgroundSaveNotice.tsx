export type RecoveryNoticeRow = {
  key: string;
  message: string;
  primaryLabel: string;
  secondaryLabel?: string;
  className?: string;
  onPrimary: () => void;
  onSecondary?: () => void;
};

const NOTICE_LIMIT = 2;

export function BackgroundSaveNotice(props: { rows: RecoveryNoticeRow[] }) {
  if (!props.rows.length) return null;
  const visible = props.rows.slice(0, NOTICE_LIMIT);
  const extra = props.rows.length - visible.length;
  return (
    <div className="background-save-notice" role="status">
      {visible.map((row) => (
        <div key={row.key} className={"background-save-notice-row" + (row.className ? " " + row.className : "")}>
          <p>{row.message}</p>
          <div className="background-save-notice-actions">
            <button type="button" onClick={row.onPrimary}>{row.primaryLabel}</button>
            {row.secondaryLabel && row.onSecondary ? (
              <button type="button" className="ghost" onClick={row.onSecondary}>{row.secondaryLabel}</button>
            ) : null}
          </div>
        </div>
      ))}
      {extra > 0 ? (
        <p className="background-save-notice-more">
          {extra} more {extra === 1 ? "page needs" : "pages need"} attention.
        </p>
      ) : null}
    </div>
  );
}
