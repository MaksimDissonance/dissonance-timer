'use strict';

const path = require('node:path');
const schedule = require('./schedule.js');

class StateStore {
  constructor({ filePath, now = () => new Date(), fsImpl = require('node:fs') }) {
    this.filePath = filePath;
    this.now = now;
    this.fs = fsImpl;
    this.state = null;
  }

  // Reads and normalizes the file, then persists the normalized state.
  // Any read or parse error falls back to an empty state; write errors on
  // load are swallowed so a broken disk never stops the timer.
  load() {
    let raw = null;
    try {
      raw = JSON.parse(this.fs.readFileSync(this.filePath, 'utf8'));
    } catch (error) {
      raw = null;
    }

    const normalized = schedule.normalizeState(raw, this.now());
    this.state = normalized;

    try {
      this._write(normalized);
    } catch (error) {
      // Best-effort persistence on load; keep running from memory.
    }

    return this.state;
  }

  // Returns the state valid for now. When the week or the day rolls over
  // while the store is open, the normalized state is adopted in memory
  // unconditionally and persisted best-effort: a failed rollover write must
  // never freeze the timer or suppress the 21:00 shutdown. addTime still
  // writes before committing, so a later successful add heals the disk.
  getState(now = this.now()) {
    if (!this.state) {
      this.load();
    }

    const normalized = schedule.normalizeState(this.state, now);
    if (normalized !== this.state) {
      this.state = normalized;
      try {
        this._write(normalized);
      } catch (error) {
        // Best-effort persistence on rollover; keep running from memory.
      }
    }

    return this.state;
  }

  // Applies an addition only when the schedule accepts it and the write
  // succeeds; on write failure memory and disk stay unchanged.
  addTime(minutes, now = this.now()) {
    const current = this.getState(now);
    const result = schedule.addTime(current, now, minutes);
    if (!result.ok) {
      return result;
    }

    this._write(result.state);
    this.state = result.state;
    return result;
  }

  _write(state) {
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    try {
      this.fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      this.fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
      this.fs.renameSync(tmpPath, this.filePath);
    } catch (error) {
      try {
        this.fs.unlinkSync(tmpPath);
      } catch (cleanupError) {
        // Ignore cleanup failures; rethrow the original write error.
      }
      throw error;
    }
  }
}

module.exports = { StateStore };
