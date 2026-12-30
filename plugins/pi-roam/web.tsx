import { Button, Container, CopyButton, Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, mayMake, Translations, uuidv7, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { WidgetKind, WidgetView } from "@earendil-works/pi-roam/v1/html-widgets";
import { mentionPart } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	type AppProps,
	appView,
	CheckRow,
	ErrorLine,
	HostedView,
	NotAvailable,
	plugin,
	Share,
	SheetFrame,
	type ThingViewProps,
	thingPage,
	useAction,
	useHeld,
	useLinks,
	useMakeIn,
	useMe,
	useMessages,
	usePublicHref,
	useSheet,
	useThings,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useChrome } from "@earendil-works/pi-roam/v1/web/chrome";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { mentionType, thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { SessionParts, type SidePartProps, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { createContext, forwardRef, type SVGProps, useContext, useEffect, useRef, useState } from "react";
import { BoardKind, BoardView, CardMention, Library, PMX_SWITCHES, PmxApp, PmxToolsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./navigation.module.css";
import { pmxPlugin } from "./plugin.ts";

const read = ["review"] as const;
const pane = plugin("pskoett.pmx").sidePart<undefined>("canvas");
const Conversation = createContext<SidePartProps<undefined> | undefined>(undefined);
const FullApp = createContext(false);

// docs/design/PluginLogo.svg, sized by Roam on each of its surfaces.
const PmxIcon = forwardRef<SVGSVGElement, SVGProps<SVGSVGElement> & { size?: number | string }>(
	({ size = 20, ...props }, ref) => (
		<svg aria-hidden="true" width={size} height={size} {...props} ref={ref} viewBox="0 0 64 64">
			<rect width="64" height="64" rx="14" fill="#081524" />
			<g fill="none" stroke="#4BBCFF" strokeWidth="2.2">
				<rect x="8" y="8" width="48" height="48" rx="7" opacity="0.35" />
				<rect x="16" y="16" width="32" height="32" rx="5" opacity="0.6" />
				<rect x="24" y="24" width="16" height="16" rx="3" />
			</g>
			<rect x="29" y="29" width="6" height="6" rx="1" fill="#4BBCFF" />
		</svg>
	),
);

export default defineFacet((_host, self) => {
	self.contribute(SessionParts, [
		sidePart({
			token: pane,
			title: messages.message("app"),
			icon: PmxIcon,
			route: { parse: (parts) => (parts.length ? undefined : { value: undefined, inner: [] }), format: () => [] },
			component: SideBoard,
		}),
	]);
	thingMention(self, BoardKind, { title: messages.message("kindTitle"), icon: PmxIcon });
	mentionType(self, CardMention, { title: messages.message("cardTitle"), icon: PmxIcon });
	appView(self, { id: PmxApp, title: messages.message("app"), icon: PmxIcon, chrome: "app", component: Canvas });
	thingPage(self, BoardKind, {
		title: messages.message("kindTitle"),
		icon: PmxIcon,
		views: [{ id: BoardView, title: messages.message("view"), area: "main", component: Board, read }],
	});
	switchesPage(self, PmxToolsKind, {
		title: messages.message("toolsTitle"),
		icon: PmxIcon,
		makeRow: CheckRow,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		switches: PMX_SWITCHES,
		labels: {
			search: { label: messages.message("search") },
			revise: { label: messages.message("revise") },
			arrange: { label: messages.message("arrange") },
			connect: { label: messages.message("connect") },
			group: { label: messages.message("group") },
			intent: { label: messages.message("intent") },
			add: { label: messages.message("toolAdd") },
			pinned: { label: messages.message("toolPinned") },
			selection: { label: messages.message("selection") },
		},
	});
	self.contribute(Translations, messages.translations);
});

function SideBoard(props: SidePartProps<undefined>) {
	return (
		<Conversation.Provider value={props}>
			<Place key={props.session} workspace={props.session} />
		</Conversation.Provider>
	);
}

function Canvas({ focus }: AppProps) {
	const [visible, setVisible] = useState(false);
	useChrome(visible);
	return (
		<div className={styles.app}>
			{!visible && <div className={styles.titlebar} />}
			<button
				type="button"
				className={styles.navigation}
				aria-label={visible ? "Hide Pi navigation" : "Show Pi navigation"}
				aria-expanded={visible}
				onClick={() => setVisible(!visible)}
			>
				<PmxIcon size={28} />
			</button>
			<FullApp.Provider value>
				<CanvasContent focus={focus} />
			</FullApp.Provider>
		</div>
	);
}

function CanvasContent({ focus }: Pick<AppProps, "focus">) {
	const { t } = useMessages(messages);
	if (focus?.kind === "thing")
		return <HostedView key={focus.thing} target={focus} view={BoardView} piece={[]} onPiece={() => {}} />;
	return focus && "workspace" in focus ? (
		<Place key={focus.workspace} workspace={focus.workspace} />
	) : (
		<Container>
			<Text>{t("noPlace")}</Text>
		</Container>
	);
}

function Place({ workspace }: { workspace: WorkspaceId }) {
	const list = useThings(workspace, { kind: BoardKind });
	const place = useWorkspace(workspace, ["makes"]);
	const make = useMakeIn();
	const action = useAction();
	const { t } = useMessages(messages);
	const [id, setId] = useState("");
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const library = useHeld(Library, owner ? {} : undefined, [] as const);
	const api = library.kind === "ready" ? library.held.plain : undefined;
	const [boards, setBoards] = useState<{ id: string; name: string }[]>([]);
	const [name, setName] = useState("");
	const { run } = action;
	useEffect(() => {
		if (api)
			void run((ctx) => api.list({}, ctx)).then((r) => {
				if (r.kind === "done") setBoards(r.value);
			});
	}, [api, run]);
	if (list.kind === "failed") return <ErrorLine text={list.error} />;
	if (list.kind === "unavailable") return <NotAvailable />;
	if (list.kind === "loading") return <Text>{t("loading")}</Text>;
	const row = list.rows.find((r) => r.from === null);
	if (row)
		return (
			<HostedView
				key={row.thing}
				target={{ kind: "thing", workspace, thing: row.thing }}
				view={BoardView}
				piece={[]}
				onPiece={() => {}}
			/>
		);
	if (!owner)
		return (
			<Container>
				<Text>Ask the owner to link a board in this session.</Text>
			</Container>
		);
	return (
		<Container>
			<Stack gap="medium">
				<Text>{t("bind")}</Text>
				<select aria-label="Local board" value={id} onChange={(e) => setId(e.target.value)}>
					<option value="">Choose a local board</option>
					{boards.map((b) => (
						<option key={b.id} value={b.id}>
							{b.name}
						</option>
					))}
				</select>
				<Button
					disabled={!id || place.kind !== "ready" || !mayMake(place.held.data.makes, BoardKind)}
					pending={action.pending}
					onClick={() =>
						action.run((ctx) =>
							make(
								workspace,
								BoardKind,
								{ name: boards.find((b) => b.id === id)?.name ?? id, input: { board: id } },
								ctx,
							),
						)
					}
				>
					{t("bindButton")}
				</Button>
				<input
					aria-label="New board name"
					placeholder="New board name"
					value={name}
					onChange={(e) => setName(e.target.value)}
				/>
				<Button
					disabled={!api || !name.trim() || action.pending}
					onClick={() =>
						api &&
						action.run(async (ctx) => {
							const board = await api.create({ name: name.trim() }, ctx);
							setBoards((old) => [...old, board]);
							setId(board.id);
							setName("");
						})
					}
				>
					Create board
				</Button>
				<ErrorLine text={action.error} />
			</Stack>
		</Container>
	);
}

type BoardProps = ThingViewProps<typeof BoardKind, typeof read>;

// Keep private text in trusted chrome, never in the workbench frame, shared state or comment form.
function PrivateResponse({ held, card }: { held: BoardProps["held"]; card: string }) {
	const action = useAction(held);
	const discuss = held.can.discuss;
	const [saved, setSaved] = useState<string>();
	const [draft, setDraft] = useState("");
	const { run } = action;
	useEffect(() => {
		let active = true;
		if (discuss)
			void run((ctx) => discuss.myResponse({ card }, ctx)).then((result) => {
				if (active && result.kind === "done") {
					setSaved(result.value);
					setDraft(result.value);
				}
			});
		return () => {
			active = false;
		};
	}, [card, discuss, run]);
	if (!discuss) return null;
	return (
		<form
			style={{ display: "flex", gap: 8, marginTop: 8 }}
			onSubmit={(e) => {
				e.preventDefault();
				const text = draft.trim();
				void run((ctx) => discuss.respond({ card, text }, ctx)).then((result) => {
					if (result.kind === "done") setSaved(text);
				});
			}}
		>
			<input
				style={{ flex: 1, minWidth: 0, padding: 8 }}
				aria-label="Private response"
				placeholder="Only you can read this"
				autoComplete="off"
				maxLength={2000}
				disabled={saved === undefined}
				value={draft}
				onChange={(e) => setDraft(e.target.value)}
			/>
			<Button type="submit" disabled={saved === undefined || saved === draft.trim() || action.pending}>
				{!draft.trim() && saved ? "Withdraw" : "Save privately"}
			</Button>
			<ErrorLine text={action.error} />
		</form>
	);
}

function Board({ held, workspace, thing }: BoardProps) {
	const fullApp = useContext(FullApp);
	const conversation = useContext(Conversation);
	const widgets = useThings(workspace, { kind: WidgetKind });
	const feed = useHeld(
		AgentConversation,
		conversation && conversation.session === workspace
			? { session: conversation.session, conversation: conversation.conversation }
			: undefined,
		[] as const,
	);
	const sender = feed.kind === "ready" ? feed.held.can.send : undefined;
	const [draft, setDraft] = useState(() => ({ text: "", requestId: uuidv7() }));
	const [saved, setSaved] = useState<readonly { id: string; name: string }[]>([]);
	const [report, setReport] = useState<{ card: string; text: string; requestId: string }>();
	const sheet = useSheet();
	const links = useLinks();
	const publicHref = usePublicHref();
	const frame = useRef<HTMLIFrameElement>(null);
	const action = useAction(held);
	const view = held.can.view;
	const writer = held.can.write;
	const curate = held.can.curate;
	const discuss = held.can.discuss;
	const me = useMe();
	const review = held.data.review;
	const [ids, setIds] = useState<string[]>([]);
	const [title, setTitle] = useState("");
	const [comment, setComment] = useState<{ card: string; text: string; requestId: string }>();
	const [people, setPeople] = useState(1);
	const [notice, setNotice] = useState("");
	const [proposal, setProposal] = useState<{ card: string; on: boolean }>();
	const [open, setOpen] = useState(false);
	const owner = me?.kind === "person" && me.owner && !!curate;
	const mode = !curate ? "read" : (sender && writer ? "send" : "edit") + (owner ? "-owner" : "");
	const panel = useRef<HTMLElement>(null);
	useEffect(() => {
		if (open) panel.current?.focus();
	}, [open]);
	const card = ids[0];
	const bookmarked = saved.some((b) => b.id === card);
	const { overlap } = action;
	useEffect(() => {
		let active = true;
		if (view && open)
			void overlap((ctx) => view.bookmarks({}, ctx)).then((r) => {
				if (active && r.kind === "done") setSaved(r.value);
			});
		return () => {
			active = false;
		};
	}, [view, overlap, open]);
	const votes = review.votes.filter((v) => v.card === card);
	const voted = votes.some((v) => me?.kind === "person" && v.author === me.person);
	useEffect(() => {
		if (!view) return;
		async function receive(e: MessageEvent) {
			const child = frame.current?.contentWindow;
			if (!child || e.source !== child || e.origin !== "null") return;
			if (e.data?.roamPanel === "review") {
				setOpen((visible) => !visible);
				return;
			}
			if (e.data?.roamPanel === "share" && owner) {
				sheet.open("share");
				return;
			}
			if (e.data?.reviewApp && sender && writer) {
				const { card, revision } = e.data.reviewApp;
				const r = await action.overlap((ctx) =>
					view!.watchApp({ command: JSON.stringify({ card, revision }) }, ctx),
				);
				if (r.kind === "done") {
					const { report } = JSON.parse(r.value);
					if (typeof report === "string") {
						setReport({ card, text: report, requestId: uuidv7() });
						setOpen(true);
					}
				}
				return;
			}
			if (e.data?.vote && discuss) {
				// HTML is authored by other people. Only trusted Roam chrome can cast a vote.
				setProposal(e.data.vote);
				setOpen(true);
				return;
			}
			if (e.data?.point) {
				const r = await action.overlap((ctx) => view!.point(e.data.point, ctx));
				if (r.kind === "done") {
					setPeople(1 + r.value.length);
					const counts: Record<string, number> = Object.create(null);
					const mine = [];
					for (const v of review.votes) {
						counts[v.card] = (counts[v.card] ?? 0) + 1;
						if (me?.kind === "person" && v.author === me.person) mine.push(v.card);
					}
					const responses = Object.fromEntries(review.responses.map(({ card, count }) => [card, count]));
					child.postMessage({ peers: r.value, counts, mine, responses, allowed: !!discuss }, "*");
				}
				return;
			}
			if (e.data?.jsonrpc !== "2.0" || e.data.id === undefined) return;
			const { id, method, params } = e.data;
			const reply = (result: unknown) => child.postMessage({ jsonrpc: "2.0", id, result }, "*");
			if (method === "ui/initialize")
				return reply({
					protocolVersion: params.protocolVersion,
					hostInfo: { name: "Pi Roam", version: "1" },
					hostCapabilities: { serverTools: {}, updateModelContext: {} },
					hostContext: { displayMode: "fullscreen" },
				});
			if (method === "ui/update-model-context") {
				const c = params.structuredContent;
				setIds(c.selectedNodeIds);
				setTitle(c.nodes.find((n: { id: string }) => n.id === c.selectedNodeIds[0])?.title ?? "");
				return reply({});
			}
			if (method !== "tools/call" || params.name !== "pmx_workbench_request") return;
			const args = params.arguments;
			const url = new URL(args.path, location.origin);
			let body = "{}",
				status = 403;
			if (
				args.method === "GET" &&
				(url.pathname === "/api/workbench/poll" || url.pathname === "/api/canvas/boards")
			) {
				const result = await action.overlap((ctx) =>
					view!.poll(
						{ since: url.searchParams.get("since") ?? "", session: url.searchParams.get("session") ?? "" },
						ctx,
					),
				);
				if (result.kind === "done") {
					body =
						url.pathname === "/api/workbench/poll"
							? result.value
							: JSON.stringify(
									JSON.parse(result.value).events.find((f: { event: string }) => f.event === "boards-changed")
										.payload,
								);
					status = 200;
				}
			} else if (
				args.method === "GET" &&
				(url.pathname.startsWith("/api/canvas/surface/") || url.pathname === "/api/canvas/json-render/view")
			) {
				const r = await action.overlap((ctx) => view!.surface({ path: args.path }, ctx));
				if (r.kind === "done") {
					body = r.value;
					status = 200;
				}
			} else if (args.method === "GET" && url.pathname === "/api/canvas/ax/context-status") {
				const result = await action.overlap((ctx) => view!.status({}, ctx));
				if (result.kind === "done") {
					body = result.value;
					status = 200;
				}
			} else if (args.method === "POST" && url.pathname === "/api/canvas/card-app") {
				const { command } = JSON.parse(args.body);
				const input = { command: JSON.stringify(command) };
				if (!command.change || discuss) {
					const r = await action.overlap((ctx) =>
						command.change ? discuss!.changeApp(input, ctx) : view!.watchApp(input, ctx),
					);
					if (r.kind === "done") {
						const result = JSON.parse(r.value);
						body = JSON.stringify({ ...result, writable: Boolean(discuss) && !result.revealed });
						status = 200;
					}
				}
			} else if (args.method === "POST" && url.pathname === "/api/render") {
				const { markdown } = JSON.parse(args.body);
				const result = await action.overlap((ctx) => view!.render({ markdown }, ctx));
				if (result.kind === "done") {
					body = result.value;
					status = 200;
				}
			} else if (
				args.method === "POST" &&
				(url.pathname === "/api/canvas/viewport" || (!curate && url.pathname === "/api/canvas/update"))
			) {
				// The workbench already applied this view. Never move the standalone viewport.
				status = 200;
				body = JSON.stringify({ ok: true });
			} else if (curate && ["POST", "PATCH", "DELETE"].includes(args.method) && args.expectedBoardId) {
				const result = await action.overlap((ctx) =>
					curate.edit(
						{
							method: args.method,
							path: args.path,
							body: args.body ?? "{}",
							expectedBoardId: args.expectedBoardId,
						},
						ctx,
					),
				);
				if (result.kind === "done") {
					({ body, status } = result.value);
				}
				// Preview and interactive card requests handle their errors inline.
				if (status >= 400) {
					setOpen(true);
					setNotice(
						status === 409
							? "Card changed. Reopen it before saving."
							: "Unavailable here. Use standalone Canvas for private files and linked cards.",
					);
				}
			}
			reply({
				content: [],
				_meta: { response: { body, status, contentType: "application/json", encoding: "text" } },
			});
		}
		window.addEventListener("message", receive);
		return () => window.removeEventListener("message", receive);
	}, [action, view, curate, review.votes, review.responses, discuss, me, sender, writer, owner, sheet]);
	const row = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" } as const;
	const section = {
		borderTop: "1px solid color-mix(in srgb,currentColor 15%,transparent)",
		paddingTop: 16,
		marginTop: 16,
	};
	const close = () => {
		setOpen(false);
		frame.current?.focus();
	};
	return view ? (
		<div
			style={{
				position: "relative",
				height: "100%",
				flex: "1 1 0px",
				minHeight: 0,
				display: "flex",
				flexDirection: "column",
			}}
		>
			{owner && sheet.isOpen("share") && (
				<SheetFrame onClose={sheet.close} title="Share board">
					<Text>After joining, guests can open this link to go straight to PMX Canvas. It grants no access.</Text>
					{publicHref && (
						<CopyButton
							value={publicHref(links.href({ kind: "thing", workspace, thing }, { kind: "app", app: PmxApp }))}
						>
							Copy board link
						</CopyButton>
					)}
					<Share inSheet workspace={workspace} thing={thing} />
				</SheetFrame>
			)}
			{open && (
				<aside
					aria-label="Review"
					ref={panel}
					tabIndex={-1}
					onKeyDown={(e) => {
						if (e.key === "Escape" && !e.defaultPrevented) close();
					}}
					style={{
						position: "absolute",
						top: 44,
						bottom: 0,
						right: 0,
						width: "min(360px,100%)",
						boxSizing: "border-box",
						zIndex: 1,
						background: "var(--semantic-color-background-surface)",
						overflow: "auto",
						overflowWrap: "anywhere",
						padding: 18,
						fontSize: 13,
						lineHeight: 1.5,
						boxShadow: "-4px 6px 24px #0002",
						outline: "none",
					}}
				>
					<div style={{ ...row, justifyContent: "space-between" }}>
						<strong style={{ fontSize: 16 }}>Review</strong>
						<Button hierarchy="secondary" onClick={close}>
							Close
						</Button>
					</div>
					<div style={{ opacity: 0.75 }}>
						{curate ? "Editor" : discuss ? "Commenter" : "Viewer"} · {people} online · Shared cards only
					</div>
					<div style={row}>
						{report && sender && writer && (
							<>
								<span style={{ maxHeight: 100, overflow: "auto", overflowWrap: "anywhere" }}>
									Shared snapshot · {report.card}: {report.text}
								</span>
								<Button
									disabled={action.pending}
									onClick={async () => {
										const r = await action.run((ctx) =>
											sender.submit(
												{
													parts: [
														`Review this shared snapshot: ${report.text}`,
														mentionPart(CardMention, { board: thing, card: report.card }, "PMX card"),
													],
													whenBusy: "steer",
													to: "agent",
													requestId: report.requestId,
												},
												ctx,
											),
										);
										if (r.kind === "done") setReport(undefined);
									}}
								>
									Send to Pi
								</Button>
								<Button hierarchy="secondary" onClick={() => setReport(undefined)}>
									Cancel
								</Button>
							</>
						)}
						{proposal && discuss && (
							<>
								<Button
									onClick={() => {
										void action.run((ctx) => discuss.vote(proposal, ctx));
										setProposal(undefined);
									}}
								>
									{proposal.on ? "Confirm vote" : "Confirm removal"} · {proposal.card}
								</Button>
								<Button hierarchy="secondary" onClick={() => setProposal(undefined)}>
									Cancel
								</Button>
							</>
						)}
						{notice && (
							<div role="alert">
								{notice}{" "}
								<Button hierarchy="tertiary" onClick={() => setNotice("")}>
									Dismiss
								</Button>
							</div>
						)}
					</div>
					<ErrorLine text={action.error} />
					<div style={section}>
						<strong>{title || "Select a card to discuss"}</strong>
					</div>
					<div style={{ ...row, marginTop: 8 }}>
						{card && (
							<Button
								hierarchy="secondary"
								onClick={async () => {
									const r = await action.run((ctx) => view.bookmarks({ card, on: !bookmarked }, ctx));
									if (r.kind === "done") setSaved(r.value);
								}}
							>
								{bookmarked ? "Remove personal pin" : "Pin for me"}
							</Button>
						)}
						{card && discuss && (
							<Button
								hierarchy="secondary"
								onClick={() => action.run((ctx) => discuss.vote({ card, on: !voted }, ctx))}
							>
								{voted ? "Remove vote" : "Vote"} · {votes.length}
							</Button>
						)}
					</div>
					{saved.length > 0 && <div>My pins: {saved.map((b) => b.name).join(", ")}</div>}
					{card && (
						<div style={{ marginTop: 16 }}>
							<strong>Private responses · {review.responses.find((r) => r.card === card)?.count ?? 0}</strong>
						</div>
					)}
					{card && discuss && <PrivateResponse key={`${thing}:${card}`} held={held} card={card} />}
					<div style={{ marginTop: 16 }}>
						<strong>Comments</strong>
					</div>
					{review.comments
						.filter((c) => !card || c.card === card)
						.map((c) => (
							<div key={`${c.author}:${c.requestId}`}>
								{c.author.slice(-5)}: {c.text}
							</div>
						))}
					{card && discuss && (
						<form
							style={{ display: "flex", gap: 8, marginTop: 8 }}
							onSubmit={async (e) => {
								e.preventDefault();
								if (comment?.card !== card || !comment.text.trim() || action.pending) return;
								const r = await action.run((ctx) => discuss.comment(comment, ctx));
								if (r.kind === "done") setComment((current) => (current === comment ? undefined : current));
							}}
						>
							<input
								style={{ flex: 1, minWidth: 0, padding: 8 }}
								aria-label="Comment"
								placeholder="Comment on this card"
								value={comment?.card === card ? comment.text : ""}
								maxLength={2000}
								onChange={(e) => setComment({ card, text: e.target.value, requestId: uuidv7() })}
							/>
							<Button type="submit" disabled={comment?.card !== card || !comment.text.trim() || action.pending}>
								Post
							</Button>
						</form>
					)}
					{(curate ||
						review.activity.length > 0 ||
						(conversation && writer) ||
						(widgets.kind === "ready" && widgets.rows.some((row) => row.from === null))) && (
						<div style={section}>
							<strong>Pi</strong>
						</div>
					)}
					<div style={{ ...row, marginTop: 8 }}>
						{widgets.kind === "ready" &&
							widgets.rows
								.filter((row) => row.from === null)
								.map((row) => (
									<span key={row.thing}>
										<Button hierarchy="secondary" onClick={() => sheet.open(row.thing)}>
											Widget · {row.name}
										</Button>
										{sheet.isOpen(row.thing) && (
											<SheetFrame onClose={sheet.close} title={row.name}>
												<div style={{ height: "65vh" }}>
													<HostedView
														target={{ kind: "thing", workspace, thing: row.thing }}
														view={WidgetView}
														piece={[]}
														onPiece={() => {}}
													/>
												</div>
											</SheetFrame>
										)}
									</span>
								))}
					</div>
					{curate && (
						<div style={{ marginBlock: 8 }}>
							<Button
								hierarchy="secondary"
								disabled={!ids.length && !review.selection.length}
								onClick={() => action.run((ctx) => curate.shareSelection({ ids }, ctx))}
							>
								{ids.length ? "Share selection with Pi" : "Clear Pi selection"} ({review.selection.length})
							</Button>
						</div>
					)}
					{conversation && writer && (
						<div style={row}>
							<textarea
								style={{ width: "100%", padding: 8 }}
								aria-label="Conversation excerpt or direction"
								placeholder="Paste a chat excerpt or write a direction"
								value={draft.text}
								onChange={(e) => setDraft({ text: e.target.value, requestId: uuidv7() })}
							/>
							<Button
								disabled={!draft.text.trim() || action.pending}
								onClick={async () => {
									const r = await action.run((ctx) =>
										writer.addCard(
											{
												type: "markdown",
												title: "Conversation excerpt",
												content: draft.text,
												requestId: draft.requestId,
											},
											ctx,
										),
									);
									if (r.kind === "done")
										setDraft((d) => (d === draft ? { text: "", requestId: uuidv7() } : d));
								}}
							>
								Make card
							</Button>
							{sender && card && (
								<Button
									disabled={!draft.text.trim() || action.pending}
									onClick={async () => {
										const r = await action.run((ctx) =>
											sender.submit(
												{
													parts: [
														draft.text,
														mentionPart(
															CardMention,
															{ board: thing, card },
															(title || card).slice(0, 100),
														),
													],
													whenBusy: "steer",
													to: "agent",
													requestId: uuidv7(),
												},
												ctx,
											),
										);
										if (r.kind === "done")
											setDraft((d) => (d === draft ? { text: "", requestId: uuidv7() } : d));
									}}
								>
									Steer Pi with card
								</Button>
							)}
						</div>
					)}
					{review.activity.map(({ author, text }) => (
						<div key={`${author}:${text}`}>
							Pi {author.slice(-6)} · {text}
						</div>
					))}
					{owner && curate && (
						<div style={{ ...section, ...row }}>
							<strong style={{ marginRight: "auto" }}>Board history</strong>
							{(["undo", "redo"] as const).map((direction) => (
								<Button
									hierarchy="secondary"
									key={direction}
									onClick={async () => {
										const r = await action.run((ctx) => curate.history({ direction }, ctx));
										setNotice(
											r.kind !== "done"
												? "Board history unavailable"
												: r.value
													? ""
													: `Nothing to ${direction}`,
										);
									}}
								>
									{direction === "undo" ? "Undo" : "Redo"}
								</Button>
							))}
						</div>
					)}
				</aside>
			)}
			<iframe
				title="PMX Canvas"
				ref={frame}
				sandbox="allow-scripts allow-forms"
				key={mode}
				src={`${pmxPlugin.route("frame")}?theme=daylight${fullApp ? "&app" : ""}#${mode}`}
				style={{ display: "block", width: "100%", flex: 1, minHeight: 0, border: 0 }}
			/>
		</div>
	) : null;
}
