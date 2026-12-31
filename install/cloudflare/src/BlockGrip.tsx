import { SideMenuExtension } from "@blocknote/core/extensions";
import {
  BlockColorsItem, DragHandleMenu, RemoveBlockItem, SideMenu,
  TableColumnHeaderItem, TableRowHeaderItem, useComponentsContext,
  useDictionary, useExtensionState,
} from "@blocknote/react";
import { createContext, useContext } from "react";
import { ArrowDown, ArrowUp, Copy, FilePlus, Link2, Zap } from "react-feather";
import { runBlockCommand, type BlockAction } from "./blockCommands";
import type { EditorInstance } from "./EditorView";
import { sectionRange } from "./sections";
import "./blockGrip.css";

export type SectionActions = {
  onCopySection?: (headingId: string) => void;
  onExtractSection?: (headingId: string) => void;
};

export const GripContext = createContext<(SectionActions & { editor: EditorInstance }) | null>(null);

export function BlockGrip() {
  return <SideMenu dragHandleMenu={BlockMenu} />;
}

function BlockMenu() {
  const context = useContext(GripContext);
  const components = useComponentsContext();
  const id = useExtensionState(SideMenuExtension, { selector: state => state?.blockId });
  const labels = useDictionary().drag_handle;
  if (!context || !id || !components) return <DragHandleMenu />;
  const { editor, onCopySection, onExtractSection } = context;
  const block = editor.getBlock(id);
  if (!block) return <DragHandleMenu />;
  const Menu = components.Generic.Menu;
  const section = block.type === "heading" ? sectionRange(editor.document, id) : null;
  const command = (action: BlockAction, asSection = false) => () => runBlockCommand(editor, action, id, asSection);
  return (
    <DragHandleMenu>
      <div className="block-menu-actions">
        {section && <>
          <Menu.Label>Section</Menu.Label>
          <Menu.Item icon={<ArrowUp size={15} />} disabled={section.previous === null} onClick={command("moveUp", true)}>Move section up</Menu.Item>
          <Menu.Item icon={<ArrowDown size={15} />} disabled={section.next === null} onClick={command("moveDown", true)}>Move section down</Menu.Item>
          <Menu.Item icon={<Copy size={15} />} onClick={command("copyDown", true)}>Duplicate section</Menu.Item>
          {onExtractSection && <Menu.Item icon={<FilePlus size={15} />} onClick={() => onExtractSection(id)}>Extract to page</Menu.Item>}
          {onCopySection && <Menu.Item icon={<Link2 size={15} />} onClick={() => onCopySection(id)}>Copy section link</Menu.Item>}
          <Menu.Item icon={<Zap size={15} />} disabled>Ask AI about section</Menu.Item>
          <Menu.Divider />
        </>}
        <Menu.Label>Block</Menu.Label>
        <Menu.Item onClick={command("moveUp")} disabled={!editor.getPrevBlock(id)}>Move block up</Menu.Item>
        <Menu.Item onClick={command("moveDown")} disabled={!editor.getNextBlock(id)}>Move block down</Menu.Item>
        <Menu.Item onClick={command("copyDown")}>Duplicate block</Menu.Item>
        <Menu.Item onClick={command("insertAbove")}>Insert above</Menu.Item>
        <Menu.Item onClick={command("insertBelow")}>Insert below</Menu.Item>
        <RemoveBlockItem>{labels.delete_menuitem}</RemoveBlockItem>
      </div>
      <BlockColorsItem>{labels.colors_menuitem}</BlockColorsItem>
      <TableRowHeaderItem>{labels.header_row_menuitem}</TableRowHeaderItem>
      <TableColumnHeaderItem>{labels.header_column_menuitem}</TableColumnHeaderItem>
    </DragHandleMenu>
  );
}
