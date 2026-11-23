// 되돌리기·다시 하기. EDL이 불변 객체라 스냅샷을 그대로 쌓는다(최대 100개)
export class History {
  constructor(initial, limit = 100) { this.past = []; this.future = []; this.present = initial; this.limit = limit; }
  push(next) { if (next === this.present) return this.present; this.past.push(this.present); if (this.past.length > this.limit) this.past.shift(); this.present = next; this.future = []; return next; }
  undo() { if (this.past.length) { this.future.push(this.present); this.present = this.past.pop(); } return this.present; }
  redo() { if (this.future.length) { this.past.push(this.present); this.present = this.future.pop(); } return this.present; }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
}
