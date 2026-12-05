// Liveness rules: blink and turn the head (random order), then look straight. No camera code here, so it can be tested.
// Each call to update() gets what the face tracker saw in one frame.
export class Liveness {
  constructor(needed, random = Math.random) {
    this.needed = needed;
    this.order = random() < 0.5 ? ['BLINK', 'TURN'] : ['TURN', 'BLINK'];
    this.reset();
  }
  reset() { this.step = 0; this.phase = 0; this.last = null; this.lostAt = null; this.taken = 0; this.lastTake = 0; }
  get current() { return this.step < 2 ? this.order[this.step] : 'CAPTURE'; }

  // frame: { faces, blink, yaw, roll, x, y, size } - angles in degrees; x, y, size relative to the picture width
  // returns { message, capture } - capture is true when this frame should be used as a face sample
  update(frame, now) {
    const say = (message, capture = false) => ({ message, capture });
    if (frame.faces === 0) {
      this.lostAt ??= now;
      if (now - this.lostAt > 700) this.reset();
      return say('Place your face inside the oval');
    }
    this.lostAt = null;
    if (frame.faces > 1) { this.reset(); return say('Only ONE face should be visible'); }
    // The same face must stay in view: a sudden jump means it may have been swapped
    const l = this.last;
    if (l && now - l.at < 700 && Math.hypot(frame.x - l.x, frame.y - l.y) > l.size * 0.6) { this.reset(); return say('Keep still. Starting again.'); }
    this.last = { x: frame.x, y: frame.y, size: frame.size, at: now };
    if (frame.size < 0.28) return say('Move the phone a little closer');

    if (this.current === 'BLINK') {
      if (Math.abs(frame.yaw) > 20) return say('Look at the camera');
      if (this.phase === 0 && frame.blink < 0.3) this.phase = 1;
      else if (this.phase === 1 && frame.blink > 0.5) this.phase = 2;
      else if (this.phase === 2 && frame.blink < 0.3) return this.next(say);
      return say('Blink your eyes slowly');
    }
    if (this.current === 'TURN') {
      if (this.phase === 0 && Math.abs(frame.yaw) > 25) this.phase = 1;
      else if (this.phase === 1 && Math.abs(frame.yaw) < 10) return this.next(say);
      return say(this.phase === 0 ? 'Turn your head slowly to the LEFT or RIGHT' : 'Now look straight at the camera');
    }
    if (Math.abs(frame.yaw) > 12 || Math.abs(frame.roll) > 12 || frame.blink > 0.4) return say('Look straight at the camera with eyes open');
    if (now - this.lastTake < 350) return say('Hold still...');
    this.lastTake = now;
    this.taken++;
    return say('Hold still...', true);
  }
  next(say) { this.step++; this.phase = 0; return say('Good!'); }
  get done() { return this.taken >= this.needed; }
}
