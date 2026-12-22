/**
 * 2D Live Cross-Section & Pin Placement Canvas (Bambu Studio / SlicePin 3D style).
 * Displays orange cut contour, local disc circle, and cyan pin circles.
 * Left-click inside cross-section to place manual pin; right-click to remove last pin.
 */
export class SectionCanvas2D {
  constructor(canvas, onManualUVChange) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onManualUVChange = onManualUVChange;
    this.section = null;
    this.discRadius = 25;
    this.localOnly = true;
    this.pinDiameter = 3.0;
    this.manualUV = [];
    this._viewScale = 1;
    this._cx = canvas.width * 0.5;
    this._cy = canvas.height * 0.5;

    canvas.addEventListener('click', (e) => {
      if (!this.onManualUVChange || !this.section?.valid) return;
      const rect = canvas.getBoundingClientRect();
      const sx = ((e.clientX - rect.left) / rect.width) * canvas.width;
      const sy = ((e.clientY - rect.top) / rect.height) * canvas.height;
      const u = (sx - this._cx) / this._viewScale;
      const v = -(sy - this._cy) / this._viewScale;
      this.manualUV.push([u, v]);
      this.render();
      this.onManualUVChange?.(this.manualUV.slice());
    });

    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (!this.onManualUVChange || !this.manualUV.length) return;
      this.manualUV.pop();
      this.render();
      this.onManualUVChange?.(this.manualUV.slice());
    });
  }

  clearManual() {
    this.manualUV = [];
    this.render();
    this.onManualUVChange?.([]);
  }

  update({ section, discRadius, localOnly, pinDiameter, targetIndex = 0, centroid2D = null }) {
    this.section = section;
    this.targetIndex = targetIndex;
    this.centroid2D = centroid2D;
    if (discRadius != null) this.discRadius = discRadius;
    if (localOnly != null) this.localOnly = localOnly;
    if (pinDiameter != null) this.pinDiameter = pinDiameter;
    this.render();
  }

  render() {
    const { ctx, canvas } = this;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Background grid
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    for (let x = 20; x < w; x += 20) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (let y = 20; y < h; y += 20) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }

    if (!this.section || !this.section.loops?.length) {
      ctx.fillStyle = isLight ? '#64748b' : '#6e7681';
      ctx.font = '12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('点击模型放置切面后显示截面', w * 0.5, h * 0.5);
      return;
    }

    // Compute bounds to fit nicely in canvas
    let maxR = this.localOnly ? this.discRadius : 10;
    for (const loop of this.section.loops) {
      for (const [u, v] of loop) {
        maxR = Math.max(maxR, Math.hypot(u, v) * 1.15);
      }
    }
    this._viewScale = (Math.min(w, h) * 0.44) / Math.max(2, maxR);
    this._cx = w * 0.5;
    this._cy = h * 0.5;

    const toXY = (u, v) => [this._cx + u * this._viewScale, this._cy - v * this._viewScale];

    // Draw local disc boundary
    if (this.localOnly) {
      ctx.beginPath();
      ctx.arc(this._cx, this._cy, this.discRadius * this._viewScale, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 166, 87, 0.35)';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Draw cut cross-section loops (locked target bright orange; avoided neighbors faded dashed gray)
    const targetIdx = typeof this.targetIndex === 'number' ? this.targetIndex : 0;
    for (let li = 0; li < this.section.loops.length; li++) {
      const loop = this.section.loops[li];
      const isTarget = li === targetIdx;
      ctx.beginPath();
      loop.forEach(([u, v], idx) => {
        const [x, y] = toXY(u, v);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.closePath();
      if (isTarget) {
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(249, 115, 22, 0.34)';
        ctx.fill();
        ctx.strokeStyle = '#f97316';
        ctx.lineWidth = 2.0;
        ctx.stroke();
      } else {
        ctx.setLineDash([3, 3]);
        ctx.fillStyle = 'rgba(148, 163, 184, 0.08)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
        ctx.lineWidth = 1.0;
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Draw pins (manual if any, else target contour centroid indicator)
    const pinR = Math.max(3.5, (this.pinDiameter * 0.5) * this._viewScale);
    const pts = this.manualUV.length
      ? this.manualUV
      : (this.centroid2D ? [this.centroid2D] : (this.section.centroid2D ? [this.section.centroid2D] : []));

    for (const [u, v] of pts) {
      const [x, y] = toXY(u, v);
      ctx.beginPath();
      ctx.arc(x, y, pinR, 0, Math.PI * 2);
      ctx.fillStyle = this.manualUV.length ? 'rgba(57, 208, 216, 0.45)' : 'rgba(0, 174, 66, 0.35)';
      ctx.fill();
      ctx.strokeStyle = this.manualUV.length ? '#39d0d8' : '#2ee673';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }
}
