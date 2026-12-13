// Unicode Braille packs two columns of four pixels into a terminal cell.
const bits = [1, 8, 2, 16, 4, 32, 64, 128];
const darkPalette = [110, 152, 195, 231];
const lightPalette = [110, 74, 68, 25];
const meltInterval = 180; // seconds of animation per layer in each dot column
type Flake = { x: number; y: number; speed: number; phase: number };
type Spray = { x: number; altitude: number; vx: number; vy: number };

export class Snowfall {
	lightTheme = false;
	private flakes: Flake[] = [];
	private spray: Spray[] = [];
	private depth: number[] = [];
	private meltAt: number[][] = [];
	private height = 0;
	private time = 0;

	clear() {
		this.depth.fill(0);
		for (const times of this.meltAt) times.length = 0;
		this.spray.length = 0;
	}

	sweep(column: number, direction: number, dragging: boolean) {
		const radius = dragging ? 5 : 3;
		for (let offset = -radius; offset <= radius && this.spray.length < 240; offset++) {
			const x = column * 2 + offset;
			if (!this.depth[x]) continue;
			this.meltAt[x].pop();
			const lift = 1 - Math.abs(offset) / (radius + 1);
			this.spray.push({
				x, altitude: this.depth[x]--,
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
			const left = this.depth[x - 1] ?? Infinity;
			const right = this.depth[x + 1] ?? Infinity;
			if (this.depth[x] <= Math.min(left, right)) break;
			x += left < right ? -1 : 1;
		}
		if (this.depth[x] < 7) {
			// Stagger neighboring columns and melt the oldest layer first.
			const times = this.meltAt[x];
			const earliest = this.time + meltInterval + Math.random() * 120;
			times.push(Math.max(earliest, (times.at(-1) ?? 0) + meltInterval));
			this.depth[x]++;
		}
		else {
			for (let j = Math.max(0, x - 4); j <= Math.min(x + 4, this.depth.length - 1); j++) {
				this.depth[j] = Math.max(0, this.depth[j] - (Math.abs(j - x) < 3 ? 2 : 1));
				this.meltAt[j].splice(this.depth[j]);
			}
		}
	}

	frame(columns: number, rows: number, seconds: number) {
		const width = columns * 2;
		const height = rows * 4;
		this.time += seconds;
		this.depth.length = Math.min(width, this.depth.length);
		this.meltAt.length = this.depth.length;
		while (this.depth.length < width) {
			this.depth.push(0);
			this.meltAt.push([]);
		}
		for (let x = 0; x < width; x++) {
			const times = this.meltAt[x];
			if (times.length && times[0] <= this.time) {
				times.shift();
				this.depth[x]--;
			}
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
			if (y >= height - this.depth[x]) {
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
			if (p.vy < 0 && p.altitude <= this.depth[x] + 0.5) {
				this.land(x);
				this.spray.splice(i, 1);
			} else {
				dot(x, height - 1 - Math.floor(p.altitude), p.vy > 0 ? 3 : 2);
			}
		}
		// Each of the two dot columns contributes 1/8 cell per landed dot.
		// Use a terminal background for full cells so font leading can't split the drift.
		const fill = new Uint8Array(pixels.length);
		for (let col = 0; col < columns; col++) {
			const depth = this.depth[2 * col] + this.depth[2 * col + 1];
			const bottom = (rows - 1) * columns + col;
			// Keep patches of ice fixed in space. Only settling or melting changes the shade.
			const cool = Math.sin(col * 0.48) + Math.sin(col * 0.17) > 0.65;
			const surface = cool ? 2 : 3;
			fill[bottom] = Math.min(8, depth);
			fill[bottom - columns] = Math.max(0, depth - 8);
			if (depth > 0) light[bottom] = depth <= 8 ? surface : (depth >= 12 || cool ? 1 : 2);
			if (depth > 8) light[bottom - columns] = surface;
		}

		const colors = this.lightTheme ? lightPalette : darkPalette;
		return (row: number, start: number) => {
			let text = "";
			let shade = -1;
			for (let i = row * columns + start; i < (row + 1) * columns; i++) {
				if (fill[i] === 8) {
					let end = i + 1;
					while (end < (row + 1) * columns && fill[end] === 8 && light[end] === light[i]) end++;
					text += "\x1b[48;5;" + colors[light[i]] + "m" + " ".repeat(end - i) + "\x1b[49m";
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
					text += "\x1b[38;5;" + colors[shade] + "m";
				}
				text += fill[i] ? " ▁▂▃▄▅▆▇"[fill[i]] : String.fromCharCode(0x2800 + pixels[i]);
			}
			return text.trimEnd() + (shade < 0 ? "" : "\x1b[39m");
		};
	}
}
