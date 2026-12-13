import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { compositeTuiLine, stripTerminalSequences, visibleWidth, type TUI, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { Snowfall } from "./snowfall.ts";

// A zero-width sequence of foreground resets locates the widget in the final layout.
const ground = "\x1b[39;39;39m";
type Screen = TUI & {
	compositeOverlays?: (lines: string[], width: number, height: number) => string[];
	requestViewRender?: () => void;
	doRender?: () => void;
	hardwareCursorRow?: number;
};

type MouseMode = "hover" | "drag" | "off";

function mouseControl(tui: Screen, snow: Snowfall) {
	let mode: MouseMode = "off";
	let previous = -1;
	let last = 0;
	let groundRow = -1;
	let offset = 0;
	let layout = "";
	let queryRow: number | undefined;
	let unsubscribe: (() => void) | undefined;
	const reset = () => tui.terminal.write("\x1b[?1003l\x1b[?1002l\x1b[?1006l");

	function move(x: number, dragging: boolean) {
		if (mode === "off" || (!dragging && mode === "drag") || tui.hasOverlay()) return;
		const now = performance.now();
		if (now - last > 180) previous = -1;
		last = now;
		if (previous === x) return;
		const direction = previous < 0 ? 0 : Math.sign(x - previous);
		// Interpolate short gaps when the terminal coalesces fast motion.
		const steps = previous < 0 ? 1 : Math.min(12, Math.abs(x - previous));
		for (let i = steps - 1; i >= 0; i--) snow.sweep(x - i * direction, direction, dragging);
		previous = x;
	}

	function stop() {
		if (!unsubscribe) return;
		unsubscribe();
		unsubscribe = undefined;
		process.off("exit", reset);
		reset();
	}

	return {
		set(next: MouseMode) {
			stop();
			mode = next;
			previous = -1;
			if (tui.mode !== "regular" || next === "off") return;
			layout = "";
			unsubscribe = tui.addInputListener(data => {
				const cursor = /^\x1b\[(\d+);(\d+)R$/.exec(data);
				if (cursor && queryRow !== undefined) {
					offset = Number(cursor[1]) - 1 - queryRow;
					queryRow = undefined;
					return { consume: true };
				}
				const event = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(data);
				if (!event) return;
				const button = Number(event[1]);
				const distance = groundRow + offset - (Number(event[3]) - 1);
				if (groundRow >= 0 && distance >= 0 && distance <= 1 && event[4] === "M" &&
					(button === 35 || button === 32 || button === 0)) {
					move(Number(event[2]) - 1, button !== 35);
				}
				return { consume: true };
			});
			process.once("exit", reset);
			tui.terminal.write("\x1b[?1006h" + (next === "hover" ? "\x1b[?1003h" : "\x1b[?1002h"));
			tui.requestRender();
		},
		locate(bottom: number, lines: number, height: number) {
			groundRow = bottom;
			if (!unsubscribe || layout === lines + "/" + height) return;
			layout = lines + "/" + height;
			offset = height - lines;
			// Regular mode may start halfway down a shell window. Measure its origin
			// after pi has finished placing the input cursor for this layout.
			if (lines < height) queueMicrotask(() => {
				if (!unsubscribe || tui.hardwareCursorRow === undefined) return;
				queryRow = tui.hardwareCursorRow;
				tui.terminal.write("\x1b[6n");
			});
		},
		handleMouse(event: TuiMouseEvent) {
			if (event.type === "move") move(event.x, false);
			else if (event.button === "left" && (event.type === "drag" || event.type === "press")) move(event.x, true);
			return undefined;
		},
		stop,
	};
}

// In pi 1.10 regular mode the synchronized update ends before the IME
// cursor is repositioned. Hold only the last chunk until the cursor is back.
function syncCursor(tui: Screen) {
	const render = tui.doRender;
	if (!render || tui.mode !== "regular") return () => {};
	const begin = "\x1b[?2026h";
	const end = "\x1b[?2026l";
	const wrapped = () => {
		const terminal = tui.terminal;
		const { write, hideCursor, showCursor } = terminal;
		let pending: string | undefined;
		terminal.write = data => {
			if (pending !== undefined) {
				pending += data;
				return;
			}
			if (data.startsWith(begin)) data = begin + "\x1b[?25l" + data.slice(begin.length);
			if (data.endsWith(end)) pending = data.slice(0, -end.length);
			else write.call(terminal, data);
		};
		terminal.hideCursor = () => {
			if (pending === undefined) hideCursor.call(terminal);
			else pending += "\x1b[?25l";
		};
		terminal.showCursor = () => {
			if (pending === undefined) showCursor.call(terminal);
			else pending += "\x1b[?25h";
		};
		try {
			render.call(tui);
		} finally {
			Object.assign(terminal, { write, hideCursor, showCursor });
			if (pending !== undefined) terminal.write(pending + end);
		}
	};
	tui.doRender = wrapped;
	return () => {
		if (tui.doRender === wrapped) tui.doRender = render;
	};
}

function attach(tui: Screen, snow: Snowfall, mouse: ReturnType<typeof mouseControl>) {
	let active = true;
	let last = performance.now();
	function paint(lines: readonly string[], width: number, height: number) {
		if (!active || width < 3 || height < 4 || tui.hasOverlay()) return lines;
		const top = Math.max(0, lines.length - height);
		let bottom = lines.length - 1;
		while (bottom >= top && !lines[bottom].includes(ground)) bottom--;
		mouse.locate(bottom <= top ? -1 : bottom, lines.length, height);
		if (bottom <= top) return lines;

		const now = performance.now();
		const frame = snow.frame(width - 1, bottom - top + 1, Math.min(0.2, (now - last) / 1000));
		last = now;
		const output = lines.slice();
		for (let i = top; i <= bottom; i++) {
			const line = lines[i];
			// Preserve hyperlinks, images, cursor markers and colored panel backgrounds.
			if (/\x1b(?:[\]_P]|\[(?:\d+;)*(?:4[0-8]|10[0-7])[;m])/.test(line)) continue;
			const content = stripTerminalSequences(line).trimEnd();
			const start = content ? visibleWidth(content) + 2 : 0;
			if (start >= width - 1) continue;
			const tail = frame(i - top, start);
			if (tail) output[i] = compositeTuiLine(line, tail, start, width - start - 1, width);
		}
		return output;
	}

	// Fullscreen lays out the viewport separately from render(). Decorate it
	// before pi's diff so cursor positioning and terminal writes remain pi's.
	let restore: () => void;
	const composite = tui.compositeOverlays;
	if (tui.mode === "fullscreen" && composite) {
		const wrapped: typeof composite = (lines, width, height) =>
			composite.call(tui, paint(lines, width, height) as string[], width, height);
		tui.compositeOverlays = wrapped;
		restore = () => {
			if (tui.compositeOverlays === wrapped) tui.compositeOverlays = composite;
		};
	} else {
		const render = tui.render;
		const wrapped = (width: number) => paint(render.call(tui, width), width, tui.terminal.rows);
		tui.render = wrapped;
		restore = () => {
			if (tui.render === wrapped) tui.render = render;
		};
	}
	const restoreCursor = syncCursor(tui);
	const timer = setInterval(() => {
		if (tui.hasOverlay()) return;
		if (tui.mode === "fullscreen" && tui.requestViewRender) tui.requestViewRender();
		else tui.requestRender();
	}, 80);
	timer.unref();
	return {
		handleMouse: mouse.handleMouse,
		render: () => tui.terminal.rows < 8 ? [] : ["", ground],
		invalidate() {},
		dispose() {
			active = false;
			clearInterval(timer);
			mouse.stop();
			restoreCursor();
			restore();
		},
	};
}

export default function snowfall(pi: ExtensionAPI) {
	let snow: Snowfall | undefined;
	let mouse: ReturnType<typeof mouseControl> | undefined;
	let hasUserMessage = false;
	let mouseMode: MouseMode = "off";
	let backgroundOnly = true;
	function setMouseMode(mode: MouseMode) {
		mouseMode = mode;
		mouse?.set(mode);
	}
	function enable(ctx: ExtensionContext, enabled: boolean) {
		if (!ctx.hasUI) return;
		if (enabled) {
			const field = new Snowfall();
			field.backgroundOnly = backgroundOnly;
			snow = field;
			ctx.ui.setWidget("pi-snowfall", (tui, theme) => {
				field.lightTheme = theme.name === "light";
				mouse = mouseControl(tui, field);
				mouse.set(mouseMode);
				return attach(tui, field, mouse);
			});
		} else {
			snow = undefined;
			mouse = undefined;
			ctx.ui.setWidget("pi-snowfall", undefined);
		}
	}
	pi.on("session_start", (_, ctx) => {
		if (!ctx.hasUI) return;
		hasUserMessage = ctx.sessionManager.getBranch().some(
			entry => entry.type === "message" && entry.message.role === "user",
		);
		mouseMode = hasUserMessage ? "off" : "hover";
		enable(ctx, true);
	});
	pi.on("message_start", ({ message }) => {
		if (hasUserMessage || message.role !== "user") return;
		hasUserMessage = true;
		setMouseMode("off");
	});
	pi.on("session_shutdown", (_, ctx) => enable(ctx, false));
	pi.registerCommand("snow", {
		description: "切换飘雪、清除积雪或设置鼠标扬雪",
		handler: async (args, ctx) => {
			switch (args.trim()) {
				case "": enable(ctx, !snow); break;
				case "on": if (!snow) enable(ctx, true); break;
				case "off": enable(ctx, false); break;
				case "clear": snow?.clear(); break;
				case "safe": case "dual":
					backgroundOnly = args.trim() === "safe";
					if (snow) snow.backgroundOnly = backgroundOnly;
					else enable(ctx, true);
					break;
				case "hover": case "drag":
					setMouseMode(args.trim() === "hover" ? "hover" : "drag");
					if (!snow) enable(ctx, true);
					break;
				case "static": setMouseMode("off"); break;
				default: ctx.ui.notify("用法 /snow [on|off|clear|hover|drag|static|safe|dual]", "info");
			}
		},
	});
}
