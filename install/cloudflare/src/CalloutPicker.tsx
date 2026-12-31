import { useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { CALLOUT_COLORS } from "./callout";
import { trapTabKey, useDialogFocus } from "./dialog";
import { FOLDER_ICONS, FolderIconMark } from "./folderIcons";
import { PAGE_ICONS } from "./pageIcons";

type Style = { tone: "plain" | "tip" | "info" | "warning" | "success"; emoji: string; backgroundColor: string };
const backgrounds = ["default", ...CALLOUT_COLORS];

// Existing documents can contain folder glyphs or custom emoji.
export function CalloutIcon({ value }: { value: string }) {
  const icon = FOLDER_ICONS.find(i => i.id === value);
  return icon ? <FolderIconMark id={icon.id} size={21} /> : <>{value}</>;
}

// Both grids resize with the dialog. Move focus only, leaving selection to Enter or Space.
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || !(event.target instanceof HTMLButtonElement)) return;
  const grid = event.currentTarget;
  const buttons = Array.from(grid.querySelectorAll("button"));
  const index = buttons.indexOf(event.target);
  const columns = () => getComputedStyle(grid).gridTemplateColumns.split(" ").length;
  let next: number;
  switch (event.key) {
    case "ArrowLeft": next = index - 1; break;
    case "ArrowRight": next = index + 1; break;
    case "ArrowUp": next = index - columns(); break;
    case "ArrowDown": next = index + columns(); break;
    case "Home": next = 0; break;
    case "End": next = buttons.length - 1; break;
    default: return;
  }
  event.preventDefault();
  event.stopPropagation();
  buttons[next]?.focus();
}

export function CalloutPicker({ initial, palette, close, apply }: {
  initial: Style;
  palette: Record<string, string>;
  close: () => void;
  apply: (style: Style) => void;
}) {
  useDialogFocus(close);
  const [style, setStyle] = useState(initial);
  const [iconIndex, setIconIndex] = useState(() => Math.max(0, PAGE_ICONS.indexOf(initial.emoji)));
  const [colorIndex, setColorIndex] = useState(() => Math.max(0, backgrounds.indexOf(initial.backgroundColor)));
  const { tone, emoji, backgroundColor } = style;
  const background = palette[backgroundColor] || (tone === "tip" || tone === "plain" ? "var(--callout)" : "var(--callout-" + tone + ")");
  return createPortal(
    <div className="modal-backdrop callout-backdrop" onClick={close}>
      <form className="modal callout-picker" role="dialog" aria-modal="true" aria-label="Callout style"
        onClick={e => e.stopPropagation()} onKeyDown={e => trapTabKey(e, e.currentTarget)}
        onSubmit={e => {
          e.preventDefault();
          if (emoji === initial.emoji && backgroundColor === initial.backgroundColor) close();
          else apply(style);
        }}>
        <header>
          <span aria-hidden="true" style={{ background }}><CalloutIcon value={emoji} /></span>
          <h2>Callout style</h2>
        </header>
        <div className="callout-swatches" role="group" aria-label="Background" onKeyDown={moveFocus}>
          {backgrounds.map((color, index) =>
            <button type="button" key={color} aria-label={color + " background"} title={color}
              tabIndex={index === colorIndex ? 0 : -1} onFocus={() => setColorIndex(index)}
              aria-pressed={color === backgroundColor} className="ghost"
              style={{ backgroundColor: palette[color] }} onClick={() => setStyle({ ...style, backgroundColor: color })}>
              {color === "default" ? "↺" : ""}
            </button>)}
        </div>
        <div className="callout-icons" role="group" aria-label="Page icons" onKeyDown={moveFocus}>
          {PAGE_ICONS.map((icon, index) => <button key={icon} className="ghost" type="button"
            aria-label={`Use icon ${icon}`} aria-pressed={emoji === icon}
            autoFocus={index === iconIndex} tabIndex={index === iconIndex ? 0 : -1} onFocus={() => setIconIndex(index)}
            onClick={() => setStyle({ ...style, emoji: icon })}>{icon}</button>)}
        </div>
        <footer>
          <button type="button" className="ghost" onClick={close}>Cancel</button>
          <button type="submit">Apply</button>
        </footer>
      </form>
    </div>, document.body
  );
}
