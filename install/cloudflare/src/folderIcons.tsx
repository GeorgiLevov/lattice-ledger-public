import type { ReactNode } from "react";

export const FOLDER_ICONS = [
  { id: "folder-home", label: "Home" },
  { id: "folder-health", label: "Health" },
  { id: "folder-food", label: "Food" },
  { id: "folder-travel", label: "Travel" },
  { id: "folder-money", label: "Money" },
  { id: "folder-work", label: "Work" },
  { id: "folder-study", label: "Study" },
  { id: "folder-family", label: "Family" },
  { id: "folder-pets", label: "Pets" },
  { id: "folder-garden", label: "Garden" },
  { id: "folder-fitness", label: "Fitness" },
  { id: "folder-music", label: "Music" },
  { id: "folder-art", label: "Art" },
  { id: "folder-reading", label: "Reading" },
  { id: "folder-games", label: "Games" },
  { id: "folder-photos", label: "Photos" },
  { id: "folder-weather", label: "Weather" },
  { id: "folder-shopping", label: "Shopping" },
  { id: "folder-transit", label: "Transit" },
  { id: "folder-ideas", label: "Ideas" },
] as const;

export type FolderIconId = (typeof FOLDER_ICONS)[number]["id"];

const FOLDER_OUTLINE = "M52 102H18a8 8 0 0 1-8-8V28a8 8 0 0 1 8-8h26l10 10h44a8 8 0 0 1 8 8v16";
const FOLDER_FLAP = "M10 42h96";
const DEFAULT_FOLDER_OUTLINE = "M106 94a8 8 0 0 1-8 8H18a8 8 0 0 1-8-8V28a8 8 0 0 1 8-8h26l10 10h44a8 8 0 0 1 8 8Z";

function IconSvg(props: { size: number; children: ReactNode }) {
  return (
    <svg
      className="folder-glyph"
      xmlns="http://www.w3.org/2000/svg"
      width={props.size}
      height={props.size}
      viewBox="0 0 128 128"
      fill="none"
      stroke="currentColor"
      strokeWidth="4.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {props.children}
    </svg>
  );
}

function FolderFrame() {
  return (
    <>
      <path d={FOLDER_OUTLINE} />
      <path d={FOLDER_FLAP} />
    </>
  );
}

const FOLDER_ICON_MARKS: Record<FolderIconId, (size: number) => ReactNode> = {
  "folder-home": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <path d="M60 85 88 62l28 23" />
      <path d="M68 78v32a3 3 0 0 0 3 3h34a3 3 0 0 0 3-3V78" />
      <path d="M81 113V94h14v19" />
    </IconSvg>
  ),
  "folder-health": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <path d="M80 62h16v17h17v16H96v17H80V95H63V79h17Z" />
    </IconSvg>
  ),
  "folder-food": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <g transform="rotate(45 88 88)">
        <path d="M81 62v15a7 7 0 0 0 14 0V62" />
        <path d="M88 62v52" />
      </g>
      <g transform="rotate(-45 88 88)">
        <path d="M88 114V62c5 0 8 7 8 18v11h-8" />
      </g>
    </IconSvg>
  ),
  "folder-travel": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <g transform="rotate(45 88 88)">
        <path d="M88 60c2.6 0 4 3.5 4 9v13l21 12v5l-21-6v12l7 5v4l-11-3-11 3v-4l7-5V93l-21 6v-5l21-12V69c0-5.5 1.4-9 4-9Z" />
      </g>
    </IconSvg>
  ),
  "folder-money": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <circle cx="88" cy="87" r="25" />
      <path d="M88 71v32" />
      <path d="M96 78c-2-2-4-3-8-3-5 0-8 2.5-8 6s3 5 8 6 8 2.5 8 6-3 6-8 6c-4 0-6.5-1-8.5-3" />
    </IconSvg>
  ),
  "folder-work": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <rect x="60" y="74" width="54" height="38" rx="6" />
      <path d="M77 74v-6a5 5 0 0 1 5-5h10a5 5 0 0 1 5 5v6" />
      <path d="M60 91h21M93 91h21" />
      <rect x="81" y="86" width="12" height="9" rx="2" />
    </IconSvg>
  ),
  "folder-study": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <path d="M58 80 88 65l30 15-30 15Z" />
      <path d="M71 87v16c5 4.5 11 7 17 7s12-2.5 17-7V87" />
      <path d="M114 82v21" />
    </IconSvg>
  ),
  "folder-family": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <circle cx="71" cy="74" r="7" />
      <path d="M59 99a12 12 0 0 1 16-10" />
      <circle cx="105" cy="74" r="7" />
      <path d="M101 89a12 12 0 0 1 16 10" />
      <circle cx="88" cy="83" r="6.5" />
      <path d="M74 112a14 14 0 0 1 28 0" />
    </IconSvg>
  ),
  "folder-pets": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <ellipse cx="64" cy="78" rx="4.5" ry="6.5" transform="rotate(-24 64 78)" />
      <ellipse cx="79" cy="67" rx="4.5" ry="6.5" transform="rotate(-8 79 67)" />
      <ellipse cx="97" cy="67" rx="4.5" ry="6.5" transform="rotate(8 97 67)" />
      <ellipse cx="112" cy="78" rx="4.5" ry="6.5" transform="rotate(24 112 78)" />
      <path d="M88 83c-5.5 0-8.5 5.5-11.5 10.5-2.8 4.6-6.5 7.5-6.5 12.2 0 4.2 3.3 7.3 7.6 7.3 4.1 0 6.8-2.4 10.4-2.4s6.3 2.4 10.4 2.4c4.3 0 7.6-3.1 7.6-7.3 0-4.7-3.7-7.6-6.5-12.2C96.5 88.5 93.5 83 88 83Z" />
    </IconSvg>
  ),
  "folder-garden": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <circle cx="88" cy="77" r="5" />
      <circle cx="88" cy="66" r="5.5" />
      <circle cx="98.5" cy="73.5" r="5.5" />
      <circle cx="94.5" cy="85.5" r="5.5" />
      <circle cx="81.5" cy="85.5" r="5.5" />
      <circle cx="77.5" cy="73.5" r="5.5" />
      <path d="M88 91v22" />
      <path d="M88 109c-9 0-16-5-17-13 9 0 16 5 17 13Z" />
      <path d="M88 109c9 0 16-5 17-13-9 0-16 5-17 13Z" />
    </IconSvg>
  ),
  "folder-fitness": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <path d="M54 88h66" />
      <rect x="59" y="77" width="7" height="22" rx="3" />
      <rect x="69" y="70" width="8" height="36" rx="3.5" />
      <rect x="97" y="70" width="8" height="36" rx="3.5" />
      <rect x="108" y="77" width="7" height="22" rx="3" />
    </IconSvg>
  ),
  "folder-music": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <path d="M78 104V70l32-7v34" />
      <path d="M78 81l32-7" />
      <circle cx="70" cy="104" r="8" />
      <circle cx="102" cy="97" r="8" />
    </IconSvg>
  ),
  "folder-art": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <path d="M88 63a24 24 0 1 0 0 48c4.5 0 7.5-3 7.5-6.5 0-1.8-0.8-3.4-1.8-4.6-1-1.2-1.8-2.6-1.8-4.3 0-3.6 3-6.6 6.8-6.6h3.3A11 11 0 0 0 113 78c0-8.5-11-15-25-15Z" />
      <circle cx="75" cy="84" r="3" />
      <circle cx="84" cy="74" r="3" />
      <circle cx="97" cy="74" r="3" />
    </IconSvg>
  ),
  "folder-reading": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <path d="M62 68l26 6v36l-26-6Z" />
      <path d="M114 68l-26 6v36l26-6Z" />
    </IconSvg>
  ),
  "folder-games": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <path d="M72 70h32a11 11 0 0 1 10.8 8.8l2.8 16.2a8.5 8.5 0 0 1-14.4 7.4L95 95H81l-8.2 7.4a8.5 8.5 0 0 1-14.4-7.4l2.8-16.2A11 11 0 0 1 72 70Z" />
      <path d="M74 79v11M68.5 84.5h11" />
      <circle cx="101" cy="79.5" r="2" fill="currentColor" stroke="none" />
      <circle cx="101" cy="89.5" r="2" fill="currentColor" stroke="none" />
      <circle cx="96" cy="84.5" r="2" fill="currentColor" stroke="none" />
      <circle cx="106" cy="84.5" r="2" fill="currentColor" stroke="none" />
    </IconSvg>
  ),
  "folder-photos": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <path d="M60 76h10l5-7h26l5 7h10v30a5 5 0 0 1-5 5H65a5 5 0 0 1-5-5Z" />
      <circle cx="88" cy="92" r="10.5" />
    </IconSvg>
  ),
  "folder-weather": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <circle cx="88" cy="87" r="12.5" />
      <path d="M88 61v6M88 107v6M62 87h6M108 87h6M69.5 68.5l4.2 4.2M102.3 101.3l4.2 4.2M106.5 68.5l-4.2 4.2M73.7 101.3l-4.2 4.2" />
    </IconSvg>
  ),
  "folder-shopping": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <path d="M68 77h40l4.5 34H63.5Z" />
      <path d="M78 83V72a10 10 0 0 1 20 0v11" />
    </IconSvg>
  ),
  "folder-transit": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <rect x="66" y="64" width="44" height="40" rx="8" />
      <path d="M66 73h44M66 90h44" />
      <circle cx="76" cy="97" r="2.2" fill="currentColor" stroke="none" />
      <circle cx="100" cy="97" r="2.2" fill="currentColor" stroke="none" />
      <path d="M74 104v6a2 2 0 0 0 4 0v-6M98 104v6a2 2 0 0 0 4 0v-6" />
    </IconSvg>
  ),
  "folder-ideas": (size) => (
    <IconSvg size={size}>
      <FolderFrame />
      <path d="M88 62a17.5 17.5 0 0 0-10.5 31.4c1.8 1.5 3 3.5 3 5.8v1.8h15v-1.8c0-2.3 1.2-4.3 3-5.8A17.5 17.5 0 0 0 88 62Z" />
      <path d="M81 107h14M84 113h8" />
    </IconSvg>
  ),
};

export function FolderGlyph(props: { icon?: string | null; size?: number }) {
  const size = props.size ?? 28;
  if (props.icon && props.icon in FOLDER_ICON_MARKS) {
    return FOLDER_ICON_MARKS[props.icon as FolderIconId](size);
  }
  return (
    <IconSvg size={size}>
      <path d={DEFAULT_FOLDER_OUTLINE} />
      <path d={FOLDER_FLAP} />
    </IconSvg>
  );
}

export function FolderIconMark(props: { id: FolderIconId; size?: number }) {
  return FOLDER_ICON_MARKS[props.id](props.size ?? 40);
}
