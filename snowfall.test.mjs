import assert from "node:assert/strict";
import test from "node:test";
import { compositeTuiLine, CURSOR_MARKER, stripTerminalSequences, visibleWidth, TuiAltScreen, TuiMainScreen } from "@earendil-works/pi-tui";
import snowfall from "./index.ts";
import { Snowfall } from "./snowfall.ts";

const emptySession = { getBranch: () => [] };
const userMessage = { type: "message", message: { role: "user" } };

for (const hardware of [true, false]) {
	test("regular mode restores cursor before committing snow, hardware=" + hardware, t => {
		const writes = [];
		const terminal = {
			rows: 20, columns: 80,
			write(data) { writes.push(data); },
			hideCursor() { writes.push("hide"); },
			showCursor() { writes.push("show"); },
		};
		const original = { ...terminal };
		const tui = new TuiMainScreen(terminal, hardware);
		const render = tui.doRender;
		const events = {};
		let widget;
		const ctx = { hasUI: true, sessionManager: emptySession, ui: { setWidget(key, factory) {
			widget?.dispose();
			widget = factory?.(tui, { name: "dark" });
		} } };
		snowfall({ on(event, fn) { events[event] = fn; }, registerCommand() {} });
		events.session_start({}, ctx);
		t.after(() => widget?.dispose());
		tui.addChild({
			render: () => ["", "", "", ...widget.render(), "> 中文" + CURSOR_MARKER + " "],
			invalidate() {},
		});
		t.mock.method(performance, "now", () => 10000);
		t.mock.method(Math, "random", () => 0.5);
		tui.renderNow();
		writes.length = 0;
		t.mock.method(performance, "now", () => 10200);
		tui.renderNow();
		assert.equal(writes.length, 1);
		assert.ok(writes[0].startsWith("\x1b[?2026h\x1b[?25l"));
		assert.match(writes[0], /[⠁-⣿]/);
		assert.ok(writes[0].endsWith("\x1b[7G\x1b[?25" + (hardware ? "h" : "l") + "\x1b[?2026l"));
		assert.deepEqual(terminal, original);
		events.session_shutdown({}, ctx);
		assert.equal(tui.doRender, render);
	});
}

test("landed pixels stay in the bottom two rows, melt and clear", t => {
	t.mock.method(Math, "random", () => 0.5);
	const snow = new Snowfall();
	// A single flake starts halfway down, moving at eight pixels per second.
	snow.frame(4, 6, 0);
	for (let i = 0; i < 1200; i++) {
		const frame = snow.frame(4, 6, 0.125);
		if (i === 11) assert.match(frame(5, 0), /▁/);
		assert.ok(visibleWidth(frame(5, 0)) <= 4);
	}
	const frame = snow.frame(4, 6, 0);
	assert.match(frame(5, 0), /[▁-▇]|\x1b\[48;5;/);
	snow.clear();
	const cleared = snow.frame(4, 6, 0);
	assert.equal(cleared(5, 0), "");
	assert.equal(cleared(4, 0), "");
});

test("snow above the first row always sits on a full background cell", t => {
	t.mock.method(Math, "random", () => 0.5);
	const snow = new Snowfall();
	const levels = new Set();
	for (let i = 0; i < 500; i++) {
		const frame = snow.frame(1, 3, 0.125);
		const upper = stripTerminalSequences(frame(1, 0));
		if (!/[▁-▇]/.test(upper)) continue;
		levels.add(upper);
		const lower = compositeTuiLine("", frame(2, 0), 0, 1, 2);
		assert.match(frame(1, 0), /\x1b\[38;5;231m/);
		const base = "▁▂▃".includes(upper) ? 195 : 152;
		assert.ok(lower.includes("\x1b[48;5;" + base + "m "));
		assert.equal(visibleWidth(lower), 2);
	}
	assert.equal(levels.size, 6);
});

test("adjacent full cells keep distinct, stable shades in both themes", t => {
	t.mock.method(Math, "random", () => 0.1);
	const snow = new Snowfall();
	snow.frame(3, 4, 0);
	snow.depth.fill(4);
	for (const [light, white, ice] of [[false, 231, 195], [true, 25, 68]]) {
		snow.lightTheme = light;
		const row = snow.frame(3, 4, 0)(3, 0);
		assert.ok(row.includes("\x1b[48;5;" + white + "m  "));
		assert.ok(row.includes("\x1b[48;5;" + ice + "m "));
		assert.equal(snow.frame(3, 4, 0)(3, 0), row);
		assert.equal(visibleWidth(row), 3);
	}
});

test("old snow melts gradually without resetting the clock on fresh snowfall", t => {
	t.mock.method(Math, "random", () => 0.5);
	const snow = new Snowfall();
	snow.frame(1, 10, 0);
	// Isolate the snowpack from incoming flakes.
	snow.flakes[0].speed = 0;
	snow.land(0);
	snow.land(1);
	const advance = seconds => {
		for (let i = 0; i < seconds * 8; i++) snow.frame(1, 10, 0.125);
	};
	advance(239);
	snow.land(0);
	assert.deepEqual(snow.depth, [2, 1]);
	advance(1);
	assert.deepEqual(snow.depth, [1, 0]);
	advance(239);
	assert.deepEqual(snow.depth, [0, 0]);
	snow.land(0);
	snow.clear();
	advance(241);
	assert.deepEqual(snow.depth, [0, 0]);
});

test("spray leaving either side or the top disappears without landing", t => {
	t.mock.method(Math, "random", () => 0.5);
	const snow = new Snowfall();
	snow.frame(8, 4, 0);
	snow.spray.push(
		{ x: 0, altitude: 2, vx: -4, vy: 10 },
		{ x: 15, altitude: 2, vx: 12, vy: 10 },
		{ x: 8, altitude: 15, vx: 0, vy: 20 },
	);
	snow.frame(8, 4, 0.1);
	assert.equal(snow.spray.length, 0);
	assert.ok(snow.depth.every(d => d === 0));
});

test("swept snow lifts, falls back and clears", t => {
	t.mock.method(Math, "random", () => 0.5);
	const snow = new Snowfall();
	snow.frame(24, 20, 0);
	snow.depth.fill(2);
	const mass = () => snow.depth.reduce((a, b) => a + b, 0);
	snow.sweep(12, 1, true);
	assert.equal(mass(), 96 - 11);
	for (let i = 0; i < 6; i++) snow.frame(24, 20, 0.1);
	assert.ok(snow.spray.some(p => p.altitude > 10));
	for (let i = 0; i < 14; i++) snow.frame(24, 20, 0.1);
	assert.equal(snow.spray.length, 0);
	assert.equal(mass(), 96);
	snow.sweep(12, -1, false);
	snow.clear();
	assert.equal(snow.spray.length, 0);
	assert.equal(mass(), 0);
});

for (const Renderer of [TuiMainScreen, TuiAltScreen]) {
	test(Renderer.name + " routes motion over the snow only and releases mouse tracking", async t => {
		const writes = [];
		const terminal = { rows: 20, columns: 80, write(s) { writes.push(s); }, hideCursor() {} };
		const tui = new Renderer(terminal);
		const full = tui.mode === "fullscreen";
		if (full) tui.altScreenActive = true;
		const sweep = t.mock.method(Snowfall.prototype, "sweep");
		const events = {};
		let command, widget;
		const ctx = { hasUI: true, sessionManager: emptySession, ui: { setWidget(key, factory) {
			widget?.dispose();
			widget = factory?.(tui, { name: "dark" });
			if (widget) tui.addChild(widget);
		} } };
		snowfall({
			on(name, fn) { events[name] = fn; },
			registerCommand(name, options) { command = options.handler; },
		});
		events.session_start({}, ctx);
		t.after(() => widget?.dispose());
		tui.addChild({ render: () => [CURSOR_MARKER + "> "], invalidate() {} });
		if (!full) assert.ok(writes.some(data => data.includes("\x1b[?1003h")));
		tui.renderNow();
		await Promise.resolve();
		if (!full) {
			assert.ok(writes.includes("\x1b[6n"));
			tui.handleTerminalInput("\x1b[12;1R");
		}
		const y = full ? tui.previousScreen.findIndex(line => line.includes("> ")) : 11;
		assert.ok(y > 0);
		const motion = (button, x, row) => tui.handleTerminalInput("\x1b[<" + button + ";" + x + ";" + row + "M");
		motion(35, 3, y + 1);
		assert.equal(sweep.mock.callCount(), 0);
		motion(35, 4, y);
		assert.deepEqual(sweep.mock.calls[0].arguments, [3, 0, false]);
		events.message_start({ message: { role: "assistant" } }, ctx);
		motion(32, 5, y);
		assert.deepEqual(sweep.mock.calls[1].arguments, [4, 1, true]);
		events.message_start(userMessage, ctx);
		if (!full) assert.ok(writes.at(-1).includes("\x1b[?1006l"));
		widget.handleMouse({ type: "move", x: 7 });
		assert.equal(sweep.mock.callCount(), 2);
		await command("drag", ctx);
		events.message_start(userMessage, ctx);
		motion(35, 5, y);
		assert.equal(sweep.mock.callCount(), 2);
		motion(32, 6, y);
		assert.deepEqual(sweep.mock.calls[2].arguments, [5, 0, true]);
		await command("static", ctx);
		if (!full) assert.ok(writes.at(-1).includes("\x1b[?1006l"));
		events.session_shutdown({}, ctx);
		writes.length = 0;
		ctx.sessionManager = { getBranch: () => [userMessage] };
		events.session_start({}, ctx);
		widget.handleMouse({ type: "move", x: 8 });
		assert.equal(sweep.mock.callCount(), 3);
		assert.equal(writes.length, 0);
	});
}

for (const Renderer of [TuiMainScreen, TuiAltScreen]) {
	test(Renderer.name + " preserves content, handles resize and detaches", async t => {
		t.mock.method(Math, "random", () => 0.5);
		const tui = new Renderer({ rows: 20, columns: 80, write() {} });
		// This fixture draws manually and has no running terminal loop.
		t.mock.method(tui, "requestRender", () => {});
		const render = tui.render;
		const composite = tui.compositeOverlays;
		const events = {};
		let command, widget;
		const ctx = {
			hasUI: true,
			sessionManager: emptySession,
			ui: {
				setWidget(key, factory) {
					widget?.dispose();
					widget = factory?.(tui, { name: "dark" });
				},
			},
		};
		snowfall({
			on(event, fn) { events[event] = fn; },
			registerCommand(name, options) { command = options.handler; },
		});
		const text = "\x1b[32m中文 🌨️\x1b[0m";
		const input = "> 写代码";
		tui.addChild({ render: () => ["", "", "", text, "", ...widget.render(), input], invalidate() {} });
		events.session_start({}, ctx);
		t.after(() => events.session_shutdown({}, ctx));
		function draw(width) {
			const lines = tui.render(width);
			return tui.mode === "fullscreen" ? tui.compositeOverlays(lines, width, 20) : lines;
		}
		const lines = draw(80);
		assert.match(stripTerminalSequences(lines[3]), /^中文 🌨️ +[⠁-⣿]/);
		assert.equal(lines.at(-1), input);
		for (const width of [12, 40, 120]) {
			assert.ok(draw(width).every(line => visibleWidth(line) <= width));
		}
		t.mock.method(tui, "hasOverlay", () => true);
		assert.equal(draw(80)[3], text);
		await command("off", ctx);
		assert.equal(tui.render, render);
		assert.equal(tui.compositeOverlays, composite);
		await command("on", ctx);
		events.session_shutdown({}, ctx);
		assert.equal(tui.render, render);
		assert.equal(tui.compositeOverlays, composite);
	});
}
