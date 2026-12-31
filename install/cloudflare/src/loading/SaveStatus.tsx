import { useSaveStatus } from "./useSaveStatus";
import type { SaveInput } from "./save";

export function SaveStatus(props: SaveInput) {
  const view = useSaveStatus(props);
  return (
    <span role="status" aria-live="polite" className={`save-pill save-status ${view.state}`}>
      <span className="save-status-label">{view.label}</span>
    </span>
  );
}
