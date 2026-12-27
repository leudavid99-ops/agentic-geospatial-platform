/**
 * Spaces out long work so the page stays usable while a result grows on the map.
 * On a slow computer drawing takes longer, so it works longer between pauses and redraws less often.
 */
export class Pace {
  private slice = performance.now();
  private shown = performance.now();
  private pause = 0;
  private cost = 0;

  /** Lets the browser draw, if it has been kept waiting long enough. */
  async breathe(): Promise<void> {
    if (performance.now() - this.slice < Math.min(150, Math.max(20, this.pause))) return;
    const start = performance.now();
    await new Promise((r) => setTimeout(r));
    this.slice = performance.now();
    this.pause = this.slice - start;
    this.cost = Math.max(this.cost, this.pause);
  }

  /** Runs `draw`, unless the last one was too recent. */
  redraw(draw: () => void): void {
    const start = performance.now();
    if (start - this.shown < Math.max(300, this.cost * 5)) return;
    draw();
    this.shown = performance.now();
    this.cost = this.shown - start;
  }
}
