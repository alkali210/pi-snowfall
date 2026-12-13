// Unicode Braille packs two columns of four pixels into a terminal cell.
const bits = [1, 8, 2, 16, 4, 32, 64, 128];
const blocks = " ▁▂▃▄▅▆▇";
// Four flake colors followed by four discrete snowpack colors.
const darkPalette = ["5;110", "5;152", "5;195", "5;231",
	"2;255;255;255", "2;237;247;249", "2;211;235;238", "2;175;215;215"];
const lightPalette = ["5;110", "5;74", "5;68", "5;25",
	"2;48;114;172", "2;62;127;180", "2;80;145;192", "2;102;165;204"];

function snowShade() {
	const roll = Math.random();
	return roll < 0.66 ? 4 : roll < 0.93 ? 5 : roll < 0.99 ? 6 : 7;
}
const meltInterval = 180; // seconds of animation per layer in each dot column
type Flake = { x: number; y: number; speed: number; phase: number };
type Spray = { x: number; altitude: number; vx: number; vy: number };
type Grain = { shade: number; meltAt: number; order: number };

export class Snowfall {
	lightTheme = false;
	backgroundOnly = true;
	private flakes: Flake[] = [];
	private spray: Spray[] = [];
	private piles: Grain[][] = [];
	private order = 0;
	private height = 0;
	private time = 0;

	clear() {
		for (const pile of this.piles) pile.length = 0;
		this.spray.length = 0;
	}

	sweep(column: number, direction: number, dragging: boolean) {
		const radius = dragging ? 5 : 3;
		for (let offset = -radius; offset <= radius && this.spray.length < 240; offset++) {
			const x = column * 2 + offset;
			const altitude = this.piles[x]?.length;
			if (!altitude) continue;
			this.piles[x].pop();
			const lift = 1 - Math.abs(offset) / (radius + 1);
			this.spray.push({
				x, altitude,
				vx: direction * 6 + offset * 2 + Math.random() * 8 - 4,
				vy: (dragging ? 28 : 19) * lift + Math.random() * 9,
			});
		}
	}

	private spawn(width: number, y: number): Flake {
		return { x: Math.random() * width, y, speed: 4 + Math.random() * 8, phase: Math.random() * 6.28 };
	}

	private land(x: number) {
		// Roll down steep edges. A full drift sheds a layer locally.
		for (let i = 0; i < 3; i++) {
			const left = this.piles[x - 1]?.length ?? Infinity;
			const right = this.piles[x + 1]?.length ?? Infinity;
			if (this.piles[x].length <= Math.min(left, right)) break;
			x += left < right ? -1 : 1;
		}
		const pile = this.piles[x];
		if (pile.length < 7) {
			// Share color only with snow at the same height, never the layer below.
			const neighbor = this.piles[x - 1]?.[pile.length] ?? this.piles[x + 1]?.[pile.length];
			const shade = neighbor && Math.random() < 0.45 ? neighbor.shade : snowShade();
			const earliest = this.time + meltInterval + Math.random() * 120;
			const meltAt = Math.max(earliest, (pile.at(-1)?.meltAt ?? 0) + meltInterval);
			pile.push({ shade, meltAt, order: ++this.order });
		} else {
			for (let j = Math.max(0, x - 4); j <= Math.min(x + 4, this.piles.length - 1); j++) {
				this.piles[j].splice(Math.abs(j - x) < 3 ? -2 : -1);
			}
		}
	}

	frame(columns: number, rows: number, seconds: number) {
		const width = columns * 2;
		const height = rows * 4;
		this.time += seconds;
		this.piles.length = Math.min(width, this.piles.length);
		while (this.piles.length < width) this.piles.push([]);
		for (const pile of this.piles) {
			if (pile.length && pile[0].meltAt <= this.time) pile.shift();
		}
		const count = Math.ceil(columns * rows / 29);
		this.flakes.length = Math.min(count, this.flakes.length);
		if (height !== this.height) {
			for (const f of this.flakes) f.y *= height / this.height;
			this.height = height;
		}
		while (this.flakes.length < count) this.flakes.push(this.spawn(width, Math.random() * height));

		const pixels = new Uint8Array(columns * rows);
		const light = new Uint8Array(pixels.length);
		function dot(x: number, y: number, shade: number) {
			const cell = (y >> 2) * columns + (x >> 1);
			pixels[cell] |= bits[(y % 4) * 2 + x % 2];
			light[cell] = Math.max(light[cell], shade);
		}
		const wind = 1.6 * Math.sin(this.time * 0.7);
		for (const f of this.flakes) {
			f.x = (f.x + width + seconds * (wind + 2 * Math.sin(this.time * 1.8 + f.phase))) % width;
			f.y += seconds * f.speed;
			const x = Math.floor(f.x);
			const y = Math.floor(f.y);
			if (y >= height - this.piles[x].length) {
				this.land(x);
				Object.assign(f, this.spawn(width, -Math.random() * 4));
			} else if (y >= 0) {
				dot(x, y, Math.floor((f.speed - 4) / 2));
				if (f.speed > 10 && y > 0) dot(x, y - 1, 2);
			}
		}
		for (let i = this.spray.length - 1; i >= 0; i--) {
			const p = this.spray[i];
			p.x += p.vx * seconds;
			p.altitude += (p.vy - 22 * seconds) * seconds;
			p.vy -= 44 * seconds;
			if (p.x < 0 || p.x >= width || p.altitude >= height) {
				this.spray.splice(i, 1);
				continue;
			}
			const x = Math.floor(p.x);
			if (p.vy < 0 && p.altitude <= this.piles[x].length + 0.5) {
				this.land(x);
				this.spray.splice(i, 1);
			} else {
				dot(x, height - 1 - Math.floor(p.altitude), p.vy > 0 ? 3 : 2);
			}
		}
		// Each of the two dot columns contributes 1/8 cell per landed dot.
		// Use a terminal background for full cells so font leading can't split the drift.
		const fill = new Uint8Array(pixels.length);
		const split = new Uint8Array(columns);
		const lower = new Uint8Array(columns);
		const layers = new Uint8Array(14);
		for (let col = 0; col < columns; col++) {
			const left = this.piles[2 * col];
			const right = this.piles[2 * col + 1];
			const depth = left.length + right.length;
			if (!depth) continue;
			const bottom = (rows - 1) * columns + col;
			// Pack both dot piles into eighths of a cell, oldest first at equal height.
			let n = 0;
			for (let level = 0; level < Math.max(left.length, right.length); level++) {
				const a = left[level];
				const b = right[level];
				if (a && b) {
					layers[n++] = a.order < b.order ? a.shade : b.shade;
					layers[n++] = a.order < b.order ? b.shade : a.shade;
				} else {
					layers[n++] = (a ?? b).shade;
				}
			}
			fill[bottom] = Math.min(8, depth);
			light[bottom] = layers[fill[bottom] - 1];
			// A full cell can show two colors. Use its background for the top
			// layer and size the lower block by the amount of its actual color.
			if (depth >= 8 && this.backgroundOnly) {
				// Contrast correction can turn a pale foreground block charcoal.
				// Represent the eight grains with one discrete background shade.
				let total = 0;
				for (let k = 0; k < 8; k++) total += layers[k];
				light[bottom] = Math.round(total / 8);
			} else if (depth >= 8) {
				for (let k = 0; k < 7; k++) {
					if (layers[k] === layers[7]) continue;
					if (!lower[col]) lower[col] = layers[k];
					if (layers[k] === lower[col]) split[col]++;
				}
			}
			if (depth > 8) {
				fill[bottom - columns] = depth - 8;
				light[bottom - columns] = layers[depth - 1];
			}
		}

		const colors = this.lightTheme ? lightPalette : darkPalette;
		return (row: number, start: number) => {
			let text = "";
			let shade = -1;
			for (let i = row * columns + start; i < (row + 1) * columns; i++) {
				if (fill[i] === 8) {
					const col = i % columns;
					let end = i + 1;
					while (end < (row + 1) * columns && fill[end] === 8 && light[end] === light[i] &&
						split[end % columns] === split[col] && lower[end % columns] === lower[col]) end++;
					text += "\x1b[48;" + colors[light[i]] + "m";
					if (split[col] && shade !== lower[col]) {
						shade = lower[col];
						text += "\x1b[38;" + colors[shade] + "m";
					}
					text += blocks[split[col]].repeat(end - i) + "\x1b[49m";
					i = end - 1;
					continue;
				}
				if (!fill[i] && !pixels[i]) {
					text += " ";
					continue;
				}
				const next = light[i];
				if (next !== shade) {
					shade = next;
					text += "\x1b[38;" + colors[shade] + "m";
				}
				text += fill[i] ? blocks[fill[i]] : String.fromCharCode(0x2800 + pixels[i]);
			}
			return text.trimEnd() + (shade < 0 ? "" : "\x1b[39m");
		};
	}
}
