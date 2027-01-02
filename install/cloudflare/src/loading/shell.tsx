import type { LoadPhase } from "./phase";

function bonesVisible(phase: LoadPhase): boolean {
  return phase === "skeleton" || phase === "slow";
}

function delayedCopy(step: string): string {
  if (step === "boot") return "Still checking your session";
  if (step === "workspace") return "Still loading your workspace";
  if (step === "page") return "Still opening this page";
  if (step === "editor") return "Still opening the editor";
  if (step === "pages") return "Still loading pages";
  return "Still loading";
}

function Bone(props: { className: string }) {
  return <span className={`boot-bone ${props.className}`} />;
}

function BrandLogo() {
  return (
    <>
      <img className="brand-logo brand-logo-light" src="/logo-light.svg" alt="" width={28} height={28} />
      <img className="brand-logo brand-logo-dark" src="/logo-dark.svg" alt="" width={28} height={28} />
    </>
  );
}

export function SidebarSkeleton(props: { bones: boolean }) {
  return (
    <>
      <div className="sidebar-brand">
        <BrandLogo />
        <strong>Lattice Ledger</strong>
      </div>
      <div className="sidebar-actions" aria-hidden="true">
        {props.bones ? (
          <>
            <Bone className="boot-bone-action" />
            <Bone className="boot-bone-action" />
            <Bone className="boot-bone-action" />
            <Bone className="boot-bone-action" />
          </>
        ) : null}
      </div>
      <div className="tree" aria-hidden="true">
        {props.bones ? (
          <>
            <Bone className="boot-bone-row" />
            <Bone className="boot-bone-row boot-bone-row-short" />
            <Bone className="boot-bone-row" />
            <Bone className="boot-bone-row boot-bone-row-mid" />
            <Bone className="boot-bone-row boot-bone-row-short" />
          </>
        ) : null}
      </div>
    </>
  );
}

export function PageSkeleton(props: { bones: boolean; phase: LoadPhase; step: string }) {
  return (
    <>
      <header className="topbar">
        <span className="boot-toggle" aria-hidden="true" />
        <div className="title-wrap" aria-hidden="true">
          {props.bones ? <Bone className="boot-bone-title" /> : null}
        </div>
        <span className="boot-folder" aria-hidden="true" />
      </header>
      <div className="page-chrome">
        <div className="page-toolbar" aria-hidden="true">
          {props.bones ? (
            <>
              <Bone className="boot-bone-icon" />
              <Bone className="boot-bone-icon" />
              {/* <Bone className="boot-bone-ai" /> */}
              <span />
              <Bone className="boot-bone-icon" />
              <Bone className="boot-bone-icon" />
            </>
          ) : null}
        </div>
      </div>
      <div className="editor-shell">
        <div className="boot-stage">
          {props.bones ? (
            <div className="boot-page" aria-hidden="true">
              <Bone className="boot-bone-line" />
              <Bone className="boot-bone-line boot-bone-line-mid" />
              <Bone className="boot-bone-line" />
              <Bone className="boot-bone-line boot-bone-line-short" />
            </div>
          ) : null}
          <LoadHint phase={props.phase} step={props.step} />
        </div>
      </div>
    </>
  );
}

export function LoadHint(props: { phase: LoadPhase; step: string; inline?: boolean }) {
  const status = props.phase === "slow" ? delayedCopy(props.step) : "";
  const slowClass = props.inline ? "muted" : "boot-status";
  return (
    <p
      className={props.phase === "slow" ? slowClass : "visually-hidden"}
      role="status"
      aria-live="polite"
    >
      {status}
    </p>
  );
}

export function EditorBones(props: { bones: boolean }) {
  if (!props.bones) return null;
  return (
    <div className="boot-page" aria-hidden="true">
      <Bone className="boot-bone-line" />
      <Bone className="boot-bone-line boot-bone-line-mid" />
      <Bone className="boot-bone-line" />
      <Bone className="boot-bone-line boot-bone-line-short" />
    </div>
  );
}

export function SidebarBones(props: { phase: LoadPhase }) {
  const bones = bonesVisible(props.phase);
  return (
    <div className="sidebar-status" aria-busy={props.phase !== "idle"}>
      {bones ? (
        <div aria-hidden="true">
          <Bone className="boot-bone-row" />
          <Bone className="boot-bone-row boot-bone-row-short" />
          <Bone className="boot-bone-row" />
          <Bone className="boot-bone-row boot-bone-row-mid" />
          <Bone className="boot-bone-row boot-bone-row-short" />
        </div>
      ) : null}
      <LoadHint phase={props.phase} step="pages" inline />
    </div>
  );
}

export function BootShell(props: { phase: LoadPhase; step: string; sidebarOpen?: boolean }) {
  const sidebarOpen = props.sidebarOpen ?? (typeof window !== "undefined" && window.innerWidth >= 900);
  const bones = bonesVisible(props.phase);

  return (
    <div
      className={`app-shell boot-shell${sidebarOpen ? " sidebar-open" : ""}`}
      aria-busy={props.phase !== "idle"}
    >
      {sidebarOpen ? (
        <aside className="sidebar" aria-hidden="true">
          <SidebarSkeleton bones={bones} />
        </aside>
      ) : null}
      <main className="main-pane">
        <h1 className="visually-hidden">Lattice Ledger</h1>
        <PageSkeleton bones={bones} phase={props.phase} step={props.step} />
      </main>
    </div>
  );
}
