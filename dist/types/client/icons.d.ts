import type { JSX } from 'preact';
interface IconProps {
    size?: number;
    class?: string;
}
export declare function IconClose(p: IconProps): JSX.Element;
export declare function IconPlus(p: IconProps): JSX.Element;
export declare function IconPlusCircle(p: IconProps): JSX.Element;
export declare function IconChevronRight(p: IconProps): JSX.Element;
export declare function IconMore(p: IconProps): JSX.Element;
export declare function IconExternalLink(p: IconProps): JSX.Element;
export declare function IconExpand(p: IconProps): JSX.Element;
export declare function IconArrowLeft(p: IconProps): JSX.Element;
export declare function IconRefresh(p: IconProps): JSX.Element;
export declare function IconUndo(p: IconProps): JSX.Element;
/** Upload into a tray — attach a document. */
export declare function IconUpload(p: IconProps): JSX.Element;
/** Dropdown disclosure, sized like the other toolbar icons. */
export declare function IconChevronDown(p: IconProps): JSX.Element;
/** Expand-arrows — fit all nodes */
export declare function IconFitAll(p: IconProps): JSX.Element;
/** Magnifier with + */
export declare function IconZoomIn(p: IconProps): JSX.Element;
/** Magnifier with - */
export declare function IconZoomOut(p: IconProps): JSX.Element;
/** 2x2 grid with links — auto-arrange */
export declare function IconArrange(p: IconProps): JSX.Element;
/** Frame with focused inner corner — minimap */
export declare function IconMinimap(p: IconProps): JSX.Element;
/** Crescent moon */
export declare function IconMoon(p: IconProps): JSX.Element;
/** Pen stroke — canvas annotation mode */
export declare function IconPen(p: IconProps): JSX.Element;
/** Eraser — remove canvas annotations */
export declare function IconEraser(p: IconProps): JSX.Element;
/** Text cursor — canvas text annotation mode */
export declare function IconTextAnnotation(p: IconProps): JSX.Element;
/** Magnifying glass — search */
export declare function IconSearch(p: IconProps): JSX.Element;
/** Speech bubble — steer the agent (command bar composer). */
export declare function IconSteer(p: IconProps): JSX.Element;
/** Push pin — context pinning (docs/design/Chrome.dc.html). */
export declare function IconPin(p: IconProps): JSX.Element;
/** Focus Field — PMX Canvas brand mark (concentric rounded squares → lit core). */
export declare function IconLogo({ size, class: className }: IconProps): JSX.Element;
/** Framed document with lines — markdown */
export declare function IconCursorTool({ size }: {
    size?: number;
}): JSX.Element;
export declare function IconHandTool({ size }: {
    size?: number;
}): JSX.Element;
export declare function IconNodeHtml({ size }: {
    size?: number;
}): JSX.Element;
export declare function IconNodeMarkdown(p: IconProps): JSX.Element;
/** Framed prompt with chevron and reply tail — prompt */
export declare function IconNodePrompt(p: IconProps): JSX.Element;
/** Framed response with three dots and reply tail — response */
export declare function IconNodeResponse(p: IconProps): JSX.Element;
/** Dog-eared document — file */
export declare function IconNodeFile(p: IconProps): JSX.Element;
/** Framed landscape with sun — image */
export declare function IconNodeImage(p: IconProps): JSX.Element;
/** Browser-chrome frame — webpage */
export declare function IconNodeWebpage(p: IconProps): JSX.Element;
/** Card with a pushpin — context */
export declare function IconNodeContext(p: IconProps): JSX.Element;
/** Dashed frame with three child cards — group */
export declare function IconNodeGroup(p: IconProps): JSX.Element;
/** Framed list with leading dot — status */
export declare function IconNodeStatus(p: IconProps): JSX.Element;
/** Framed spike chart with end dot — trace node */
export declare function IconNodeTrace(p: IconProps): JSX.Element;
/** Ledger book with spine — ledger */
export declare function IconNodeLedger(p: IconProps): JSX.Element;
/** Framed MCP wordmark — mcp-app */
export declare function IconNodeMcpApp(p: IconProps): JSX.Element;
/** Framed arrow-out — ext-app */
export declare function IconNodeExtApp(p: IconProps): JSX.Element;
/** Framed braces — json-render */
export declare function IconNodeJsonRender(p: IconProps): JSX.Element;
/** Framed nodes & edges — graph */
export declare function IconNodeGraph(p: IconProps): JSX.Element;
/** Box in perspective — an attached 3D model */
export declare function IconNodeModel(p: IconProps): JSX.Element;
/** Camera — an attached video */
export declare function IconNodeVideo(p: IconProps): JSX.Element;
/** Sound bars — an attached audio file */
export declare function IconNodeAudio(p: IconProps): JSX.Element;
export declare function IconPlay(p: IconProps): JSX.Element;
export declare function IconPause(p: IconProps): JSX.Element;
export declare function IconSound(p: IconProps): JSX.Element;
export declare function IconSoundOff(p: IconProps): JSX.Element;
/** Map a node type, or the kind of its attached file → its Focus Field icon component. */
export declare function getNodeIcon(type: string): (p: IconProps) => JSX.Element;
export {};
