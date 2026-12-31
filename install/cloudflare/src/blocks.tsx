import { createReactBlockSpec } from "@blocknote/react";
import { closeHistory } from "@tiptap/pm/history";
import { useState } from "react";

import { CALLOUT_COLORS, calloutColor } from "./callout";
import { CalloutIcon, CalloutPicker } from "./CalloutPicker";

export const createCallout = createReactBlockSpec(
  {
    type: "callout",
    propSchema: {
      emoji: { default: "💡" },
      backgroundColor: { default: "default" },
      tone: { default: "tip", values: ["plain", "tip", "info", "warning", "success"] },
    },
    content: "inline",
  },
  {
    render: (props) => {
      const [palette, setPalette] = useState<Record<string, string> | null>(null);
      const color = calloutColor(props.block.props.backgroundColor);
      return (
        <div className="callout" data-tone={props.block.props.tone}
          style={{ backgroundColor: color && "var(--bn-highlight-" + color + "-background)" }}>
          <button type="button" className="callout-emoji" contentEditable={false}
            aria-label="Change callout style" aria-haspopup="dialog"
            onClick={event => {
              // Some browsers leave the editable paragraph focused on a button tap.
              event.currentTarget.focus({ preventScroll: true });
              const css = getComputedStyle(event.currentTarget);
              setPalette(Object.fromEntries(CALLOUT_COLORS.map(name =>
                [name, css.getPropertyValue("--bn-highlight-" + name + "-background")])));
            }}>
            <CalloutIcon value={props.block.props.emoji} />
          </button>
          {palette && <CalloutPicker initial={props.block.props} palette={palette}
            close={() => setPalette(null)}
            apply={style => {
              setPalette(null);
              props.editor.transact(tr => {
                closeHistory(tr);
                props.editor.updateBlock(props.block.id, { type: "callout", props: style });
              });
            }} />}
          <div className="callout-content" ref={props.contentRef} />
        </div>
      );
    },
  },
);

export const createColumnList = createReactBlockSpec(
  {
    type: "columnList",
    propSchema: {},
    content: "none",
    layoutOnly: true,
    children: { allow: ["column"], min: 2, dissolve: true },
  },
  {
    renderFrame: (props) => <div className="column-list" ref={props.slotRef} />,
  },
);

export const createColumn = createReactBlockSpec(
  {
    type: "column",
    propSchema: {},
    content: "none",
    layoutOnly: true,
    placeable: "namedOnly",
    children: { allow: "blocks", exclude: ["columnList"] },
  },
  {
    renderFrame: (props) => <div className="column" ref={props.slotRef} />,
  },
);

export function columnLayout(count: 2 | 3) {
  return {
    type: "columnList" as const,
    children: Array.from({ length: count }, () => ({
      type: "column" as const,
      children: [{ type: "paragraph" as const, content: "" }],
    })),
  };
}
